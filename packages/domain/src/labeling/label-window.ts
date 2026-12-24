import type { GroupId } from "../ingest/ids.ts";
import { type CheckResult, checkAnswer, type LabelingPlan } from "./check.ts";
import { describeWindow, LABELING_INSTRUCTIONS, LABELING_PROMPT_VERSION } from "./prompt.ts";
import { LabelingAnswer } from "./schema.ts";
import { retryAt, type Window } from "./window.ts";

/** What one model call cost; written to `usage` even when the answer is rejected. */
export type ModelUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number | null;
};

/**
 * One model call's outcome: an answer that should match `LabelingAnswer`, or a call stopped at its
 * output limit before a full answer (asking the same again would be cut again). Both are paid.
 */
export type ModelAnswer =
  { kind: "answer"; output: unknown; usage: ModelUsage } | { kind: "cut"; usage: ModelUsage };

/**
 * The labeling model: one call, the instructions and the window in, its answer out.
 * `@ai-chat/llm` implements it over OpenRouter; tests pass a fake.
 */
export interface LabelingModel {
  ask(input: { instructions: string; prompt: string }): Promise<ModelAnswer>;
}

/** Storage the labeling use case needs; the database adapter implements it. */
export interface LabelingStore {
  /** Claims the next window of a group that is ready (D47), with a lease; none if nothing is due. */
  claimNextWindow(now: Date): Promise<Window | undefined>;
  /** Writes the plan in one transaction if the lease still holds; false if it was lost. */
  saveLabeling(
    w: Window,
    plan: LabelingPlan,
    meta: { model: string; promptVersion: string },
    now: Date,
  ): Promise<boolean>;
  /** Releases the window as failed; it is retried at `retryAt`, or never when null. */
  failWindow(w: Window, error: string, retryAt: Date | null): Promise<void>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
  /**
   * For `/health` (D31, Р5), over groups that are labeled (D47) and under the month's limit: the
   * earliest moment from which a group's work has waited with no progress. Per group, the later of
   * its oldest waiting message (untaken, or in a window not done) and its last progress (a saved
   * window, the question that woke it, the 1st after last month's limit). None if nothing waits.
   */
  oldestWaiting(now: Date): Promise<Date | undefined>;
}

export type LabelingResult =
  | { kind: "idle" }
  | { kind: "labeled"; groupId: GroupId; topics: number; cards: number; dropped: string[] }
  | { kind: "failed"; groupId: GroupId; error: string; willRetry: boolean }
  | { kind: "lease-lost"; groupId: GroupId };

/**
 * Labels one window: claim it, ask the model once, check the answer, save. A rejected or cut
 * answer, or a failed call, releases the window to be retried later (`retryAt`).
 */
export async function labelNextWindow(
  store: LabelingStore,
  model: LabelingModel,
  now: () => Date,
): Promise<LabelingResult> {
  const w = await store.claimNextWindow(now());
  if (!w) return { kind: "idle" };

  // One call per claim: a rejected or cut answer fails the window, and the schedule (`retryAt`)
  // tries it later. Asking again at once with the error cost a second call and rarely helped.
  let checked: CheckResult | undefined;
  let lastModel = "";
  let error = "";
  try {
    const answer = await model.ask({
      instructions: LABELING_INSTRUCTIONS,
      prompt: describeWindow(w),
    });
    await store.recordUsage(w.groupId, answer.usage, now());
    lastModel = answer.usage.model;
    if (answer.kind === "cut") {
      error = "the answer was cut at the output limit";
    } else {
      const parsed = LabelingAnswer.safeParse(answer.output);
      checked = parsed.success
        ? checkAnswer(w, parsed.data)
        : { ok: false, error: parsed.error.message };
      if (!checked.ok) error = checked.error;
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    checked = undefined;
  }

  if (!checked?.ok) {
    const next = retryAt(w.attempts + 1, now());
    await store.failWindow(w, error, next);
    return { kind: "failed", groupId: w.groupId, error, willRetry: next !== null };
  }
  const { plan } = checked;
  let saved: boolean;
  try {
    saved = await store.saveLabeling(
      w,
      plan,
      { model: lastModel, promptVersion: LABELING_PROMPT_VERSION },
      now(),
    );
  } catch (cause) {
    // A refused write (a value the database rejects) fails the window like a bad answer;
    // left running, it would be claimed and paid for again every time its lease ran out.
    const message = cause instanceof Error ? cause.message : String(cause);
    const next = retryAt(w.attempts + 1, now());
    await store.failWindow(w, message, next);
    return { kind: "failed", groupId: w.groupId, error: message, willRetry: next !== null };
  }
  if (!saved) return { kind: "lease-lost", groupId: w.groupId };
  return {
    kind: "labeled",
    groupId: w.groupId,
    topics: plan.topics.length,
    cards: plan.cards.length,
    dropped: plan.dropped,
  };
}
