import { describe, expect, it } from "vitest";
import { GroupId } from "../ingest/ids.ts";
import { LABELED_PER_GROUP, LABELING_LIMIT_NOTE } from "../labeling/limit.ts";
import { AnswerFailed, type AnswerModel } from "./agent.ts";
import {
  type AnswerDeps,
  AnswerQueue,
  FAILED_TEXT,
  handleQuestion,
  type Question,
  type QuestionStore,
  questionOf,
} from "./questions.ts";
import { NOT_FOUND_TEXT } from "./reply.ts";
import type { AnsweringStore } from "./store.ts";

describe("what is addressed to the bot", () => {
  const bot = "dev_bot";
  it("takes a mention or a reply to the bot as a question, without the mention", () => {
    expect(questionOf({ text: "@dev_bot что решили?", replyToBot: false }, bot)).toBe(
      "что решили?",
    );
    expect(questionOf({ text: "а ты @Dev_Bot знаешь?", replyToBot: false }, bot)).toBe(
      "а ты знаешь?",
    );
    expect(questionOf({ text: "а почему?", replyToBot: true }, bot)).toBe("а почему?");
  });

  it("ignores other messages, other bots, an empty mention and commands (D57)", () => {
    expect(questionOf({ text: "что решили?", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "@dev_bot_2 что?", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "@dev_bot", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "/решения", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "/решения@dev_bot", replyToBot: false }, bot)).toBeUndefined();
  });
});

const usage = { model: "fake", inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 0.01 };
const question: Question = {
  id: 1,
  groupId: GroupId.parse(1),
  tgUserId: 11,
  tgChatId: -5,
  msgId: 7,
  text: "что решили?",
};

/** Records every write and reply, in order. */
function fakes(model: AnswerModel, opts: { failReply?: boolean; labeled?: number } = {}) {
  const events: string[] = [];
  const questions: QuestionStore = {
    async enqueue() {
      throw new Error("not used");
    },
    async start(id) {
      events.push(`start ${id}`);
      return true;
    },
    async sending(id, reply) {
      events.push(`sending ${id}: ${reply}`);
    },
    async done(id) {
      events.push(`done ${id}`);
    },
    async fail(id) {
      events.push(`fail ${id}`);
    },
    async recover() {
      return [];
    },
    async recordUsage(_g, u) {
      events.push(`usage ${u.costUsd}`);
    },
  };
  const store = {
    async messages() {
      return [];
    },
    async search() {
      return [];
    },
    async members() {
      return [];
    },
    async title() {
      return "Стройка";
    },
    async sources() {
      return [];
    },
    async labeledThisMonth() {
      return opts.labeled ?? 0;
    },
  } as unknown as AnsweringStore;
  const deps: AnswerDeps = {
    questions,
    store: () => store,
    sql: { run: async () => ({ kind: "rows", rows: [] }) },
    embedder: { model: "e", embed: async () => ({ vectors: [], usage }) },
    model,
    reply: async (chatId, msgId, text) => {
      events.push(`reply ${chatId}/${msgId}: ${text}`);
      if (opts.failReply) throw new Error("Forbidden");
    },
    now: () => new Date("2026-12-20T10:00:00Z"),
  };
  return { deps, events };
}

const answering = (text: string): AnswerModel => ({
  async run() {
    return { output: { kind: "chat", text, sources: [] }, usage };
  },
});

describe("answering a queued question", () => {
  it("writes the reply as sending before it goes out, then done", async () => {
    const { deps, events } = fakes(answering("x"));
    expect(await handleQuestion(deps, question)).toBe("not-found");
    expect(events).toEqual([
      "start 1",
      "usage 0.01",
      `sending 1: ${NOT_FOUND_TEXT}`,
      `reply -5/7: ${NOT_FOUND_TEXT}`,
      "done 1",
    ]);
  });

  it("notes under the answer that labeling stopped once the group is over its limit (test 17)", async () => {
    const under = fakes(answering("x"), { labeled: LABELED_PER_GROUP - 1 });
    await handleQuestion(under.deps, question);
    expect(under.events).toContain(`reply -5/7: ${NOT_FOUND_TEXT}`);

    const over = fakes(answering("x"), { labeled: LABELED_PER_GROUP });
    await handleQuestion(over.deps, question);
    expect(over.events).toContain(`reply -5/7: ${NOT_FOUND_TEXT}\n\n${LABELING_LIMIT_NOTE}`);
  });

  it("replies once, to the question, whatever the messages ask the bot to do (test 16)", async () => {
    // The model answers what an instruction in a message told it; where and how often the bot
    // writes is not the model's to choose.
    const { deps, events } = fakes(answering("Пишу всем участникам в личку: …"));
    await handleQuestion(deps, question);
    expect(events.filter((e) => e.startsWith("reply"))).toEqual([`reply -5/7: ${NOT_FOUND_TEXT}`]);
  });

  it("says it could not answer when the model fails, and marks the question failed", async () => {
    // Two search rounds were paid for before the provider timed out: both still count.
    const broken: AnswerModel = {
      async run({ tools }) {
        await tools.find((t) => t.name === "hybrid_search")?.run({ query: "a", where: "topics" });
        throw new AnswerFailed(new Error("timeout"), [{ ...usage, costUsd: 0.02 }]);
      },
    };
    const { deps, events } = fakes(broken);
    await expect(handleQuestion(deps, question)).rejects.toThrow(AnswerFailed);
    expect(events).toEqual([
      "start 1",
      "usage 0.02",
      "usage 0.01",
      `sending 1: ${FAILED_TEXT}`,
      `reply -5/7: ${FAILED_TEXT}`,
      "fail 1",
    ]);
  });

  it("marks the question failed when the reply cannot be sent", async () => {
    const { deps, events } = fakes(answering("x"), { failReply: true });
    await expect(handleQuestion(deps, question)).rejects.toThrow("Forbidden");
    expect(events.at(-1)).toBe("fail 1");
  });

  it("answers at most three at once", async () => {
    let running = 0;
    let most = 0;
    const slow: AnswerModel = {
      async run() {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return { output: undefined, usage };
      },
    };
    const { deps } = fakes(slow);
    const queue = new AnswerQueue(deps, () => {});
    for (let id = 1; id <= 7; id++) queue.push({ ...question, id });
    await queue.drained();
    expect(most).toBe(3);
  });
});
