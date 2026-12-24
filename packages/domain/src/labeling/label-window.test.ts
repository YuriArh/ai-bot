import { describe, expect, it } from "vitest";
import { MessageId } from "../ingest/ids.ts";
import type { LabelingPlan } from "./check.ts";
import {
  type LabelingModel,
  type LabelingStore,
  labelNextWindow,
  type ModelUsage,
} from "./label-window.ts";
import type { LabelingAnswer } from "./schema.ts";
import type { Window } from "./window.ts";

const now = new Date("2026-12-21T10:00:00Z");
const window: Window = {
  groupId: 1 as Window["groupId"],
  chunkId: 5,
  lease: "lease",
  attempts: 0,
  messages: [
    {
      id: MessageId.parse(101),
      isContext: false,
      sentAt: now,
      authorId: 11,
      authorName: "Аня",
      text: "берём у Сидорова",
      replyTo: null,
      threadId: null,
    },
  ],
  memory: [],
  sections: [],
};
const good: LabelingAnswer = {
  topics: [
    {
      key: "new1",
      title: "Поставка",
      summary: "решили",
      entities: [],
      section: "Поставки",
      messages: [1],
    },
  ],
  cards: [],
  updates: [],
};
const usage: ModelUsage = {
  model: "m",
  inputTokens: 10,
  outputTokens: 5,
  cachedTokens: 0,
  costUsd: 0.001,
};

/** The model stopped at its output limit before a full answer. */
const CUT = Symbol("cut");

function fakes(
  outputs: unknown[],
  opts: { w?: Window | undefined; saved?: boolean; saveError?: Error } = {},
) {
  const calls: string[] = [];
  const log: string[] = [];
  const model: LabelingModel = {
    async ask({ prompt }) {
      calls.push(prompt);
      const output = outputs.shift();
      if (output instanceof Error) throw output;
      if (output === CUT) return { kind: "cut", usage };
      return { kind: "answer", output, usage };
    },
  };
  const store: LabelingStore = {
    claimNextWindow: async () => ("w" in opts ? opts.w : window),
    saveLabeling: async (_w, plan: LabelingPlan) => {
      log.push(`save ${plan.topics.length}`);
      if (opts.saveError) throw opts.saveError;
      return opts.saved ?? true;
    },
    failWindow: async (_w, error, retryAt) =>
      void log.push(`fail ${retryAt?.toISOString() ?? "never"} ${error}`),
    recordUsage: async () => void log.push("usage"),
    oldestWaiting: async () => undefined,
  };
  return { model, store, calls, log };
}

describe("labeling one window", () => {
  it("fails the window when the save is refused, so it is not claimed again in a loop", async () => {
    const f = fakes([good], { saveError: new Error("date/time field value out of range") });
    const r = await labelNextWindow(f.store, f.model, () => now);
    expect(r).toMatchObject({ kind: "failed", willRetry: true });
    expect(f.log.at(-1)).toBe("fail 2026-12-21T10:10:00.000Z date/time field value out of range");
  });

  it("reports a lost lease instead of a success", async () => {
    const f = fakes([good], { saved: false });
    expect((await labelNextWindow(f.store, f.model, () => now)).kind).toBe("lease-lost");
  });
});
