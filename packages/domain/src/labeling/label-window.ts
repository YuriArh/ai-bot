import type { GroupId } from "../ingest/ids.ts";
import { checkAnswer, type LabelingPlan } from "./check.ts";
import { describeWindow, LABELING_INSTRUCTIONS, LABELING_PROMPT_VERSION } from "./prompt.ts";
import { LabelingAnswer } from "./schema.ts";
import { retryAt, type Window } from "./window.ts";

export type ModelUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number | null;
};

// `cut`: stopped at the output limit; asking the same again would be cut again.
type ModelAnswer =
  { kind: "answer"; output: unknown; usage: ModelUsage } | { kind: "cut"; usage: ModelUsage };

export interface LabelingModel {
  ask(input: { instructions: string; prompt: string }): Promise<ModelAnswer>;
}

export interface LabelingStore {
  /** D47; the window is claimed with a lease. */
  claimNextWindow(now: Date): Promise<Window | undefined>;
  /** False if the lease was lost. */
  saveLabeling(
    w: Window,
    plan: LabelingPlan,
    meta: { model: string; promptVersion: string },
    now: Date,
  ): Promise<boolean>;
  /** A null `retryAt` gives the window up. */
  failWindow(w: Window, error: string, retryAt: Date | null): Promise<void>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
  /**
   * For `/health` (D59): per labeled group, the later of its oldest waiting message and its last
   * progress (a saved window, the question that woke it, the 1st after last month's limit).
   */
  oldestWaiting(now: Date): Promise<Date | undefined>;
}

export type LabelingResult =
  | { kind: "idle" }
  | { kind: "labeled"; groupId: GroupId; topics: number; cards: number; dropped: string[] }
  | { kind: "failed"; groupId: GroupId; error: string; willRetry: boolean }
  | { kind: "lease-lost"; groupId: GroupId };

type Checked = { ok: true; plan: LabelingPlan; model: string } | { ok: false; error: string };

// One call per claim: asking again at once with the error cost a second call and rarely helped;
// the retry schedule tries the window later.
export async function labelNextWindow(
  store: LabelingStore,
  model: LabelingModel,
  now: () => Date,
): Promise<LabelingResult> {
  const w = await store.claimNextWindow(now());
  if (!w) return { kind: "idle" };
  const checked = await askAndCheck(store, model, w, now);
  if (!checked.ok) return fail(store, w, checked.error, now);
  const { plan } = checked;
  try {
    const meta = { model: checked.model, promptVersion: LABELING_PROMPT_VERSION };
    if (!(await store.saveLabeling(w, plan, meta, now()))) {
      return { kind: "lease-lost", groupId: w.groupId };
    }
  } catch (cause) {
    // Left running, a window the database refuses would be claimed and paid for again and again.
    return fail(store, w, messageOf(cause), now);
  }
  return {
    kind: "labeled",
    groupId: w.groupId,
    topics: plan.topics.length,
    cards: plan.cards.length,
    dropped: plan.dropped,
  };
}

async function askAndCheck(
  store: LabelingStore,
  model: LabelingModel,
  w: Window,
  now: () => Date,
): Promise<Checked> {
  try {
    const answer = await model.ask({
      instructions: LABELING_INSTRUCTIONS,
      prompt: describeWindow(w),
    });
    await store.recordUsage(w.groupId, answer.usage, now());
    if (answer.kind === "cut")
      return { ok: false, error: "the answer was cut at the output limit" };
    const parsed = LabelingAnswer.safeParse(answer.output);
    if (!parsed.success) return { ok: false, error: parsed.error.message };
    const checked = checkAnswer(w, parsed.data);
    return checked.ok ? { ...checked, model: answer.usage.model } : checked;
  } catch (cause) {
    return { ok: false, error: messageOf(cause) };
  }
}

async function fail(
  store: LabelingStore,
  w: Window,
  error: string,
  now: () => Date,
): Promise<LabelingResult> {
  const next = retryAt(w.attempts + 1, now());
  await store.failWindow(w, error, next);
  return { kind: "failed", groupId: w.groupId, error, willRetry: next !== null };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
