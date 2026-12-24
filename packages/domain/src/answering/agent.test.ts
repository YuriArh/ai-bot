import { describe, expect, it } from "vitest";
import { GroupId } from "../ingest/ids.ts";
import type { Embedder } from "../labeling/embed.ts";
import { type AgentTool, type AnswerModel, answerQuestion, MAX_TOOL_CALLS } from "./agent.ts";
import {
  KNOWLEDGE_NOTE,
  messageLink,
  NOT_FOUND_TEXT,
  renderAnswer,
  TELEGRAM_TEXT,
} from "./reply.ts";
import type { AnsweringStore, MessageRow, SourceRow } from "./store.ts";
import { type SqlRunner, TOOL_CHARS } from "./tools.ts";

const usage = { model: "fake", inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 0 };
const sentAt = new Date("2026-12-20T10:00:00Z");
const msg = (id: number, text: string): MessageRow => ({
  id,
  authorId: 11,
  authorName: "Аня",
  sentAt,
  text,
  topicId: null,
});
const source = (id: number, text: string): SourceRow => ({
  id,
  authorName: "Аня",
  sentAt,
  text,
  tgChatId: -5,
  msgId: id,
});

/** A group with messages 1 (recent) and 2 (found by search); 3 exists but no tool shows it. */
function fakeStore(reads: string[] = []): AnsweringStore {
  const texts: Record<number, string> = { 1: "привет", 2: "берём у Сидорова", 3: "скрытое" };
  return {
    async search(q) {
      reads.push(`search ${q.target}`);
      return [{ kind: "message", ...msg(2, texts[2] as string) }];
    },
    async cards() {
      reads.push("cards");
      return { total: 0, rows: [] };
    },
    async messages(q) {
      reads.push("around" in q ? "around" : "messages");
      return "around" in q ? [msg(2, texts[2] as string)] : [msg(1, texts[1] as string)];
    },
    async members() {
      return [
        { id: 11, name: "Аня", username: null, isBot: false },
        { id: 12, name: "Иван", username: "ivan", isBot: false },
      ];
    },
    async timeline() {
      return [];
    },
    async labeledThisMonth() {
      return 0;
    },
    async title() {
      return "Стройка";
    },
    async sources(ids) {
      return ids
        .filter((id) => texts[id] !== undefined)
        .map((id) => source(id, texts[id] as string));
    },
  };
}

const embedder: Embedder = {
  model: "fake-embedder",
  async embed(texts) {
    return { vectors: texts.map(() => [0.1]), usage };
  },
};
const noSql: SqlRunner = {
  async run() {
    return { kind: "rows", rows: [{ n: 3 }] };
  },
};

/** A model that calls the given tools in order, then answers. */
function scripted(
  calls: { tool: string; input: unknown }[],
  output: unknown,
  seen: string[] = [],
): AnswerModel {
  return {
    async run({ tools }) {
      const byName = new Map(tools.map((t: AgentTool) => [t.name, t]));
      for (const c of calls) seen.push(await (byName.get(c.tool) as AgentTool).run(c.input));
      return { output, usage };
    },
  };
}

const ask = (model: AnswerModel, store = fakeStore(), sql = noSql) =>
  answerQuestion(
    { store, sql, embedder, model, groupId: GroupId.parse(1), now: () => sentAt },
    { text: "что решили?", askerId: 11 },
  );

describe("answering a question", () => {
  it("cites a message a tool returned, as a quote", async () => {
    const model = scripted(
      [{ tool: "hybrid_search", input: { query: "Сидоров", where: "messages" } }],
      {
        kind: "chat",
        text: "Решили брать у Сидорова.",
        sources: [2],
      },
    );
    const r = await ask(model);
    expect(r).toMatchObject({ kind: "answer", text: "Решили брать у Сидорова." });
    expect(r.kind === "answer" && r.sources.map((s) => s.id)).toEqual([2]);
    // Message 2 was the first search hit: its place goes to the log.
    expect(r.trace).toEqual({ toolCalls: 1, searches: 1, ranks: [1] });
  });

  it("drops a source no tool returned, and answers not found without one (test 15)", async () => {
    const r = await ask(
      scripted([], { kind: "chat", text: "Решили брать у Сидорова.", sources: [3, 999] }),
    );
    expect(r.kind).toBe("not-found");
    expect(renderAnswer(r, sentAt)).toBe(NOT_FOUND_TEXT);
  });

  it("logs no search place for a source another tool showed", async () => {
    const r = await ask(scripted([], { kind: "chat", text: "Привет был.", sources: [1] }));
    expect(r.trace).toEqual({ toolCalls: 0, searches: 0, ranks: [null] });
  });

  it("cites the latest messages it was given", async () => {
    const r = await ask(scripted([], { kind: "chat", text: "Аня поздоровалась.", sources: [1] }));
    expect(r.kind === "answer" && r.sources.map((s) => s.id)).toEqual([1]);
  });

  it("shows the newest of the latest messages when they do not all fit, and only those count", async () => {
    // 50 long messages, ids 1..50 oldest first: more than the tool limit.
    const long = Array.from({ length: 50 }, (_, k) => msg(k + 1, "слово ".repeat(60)));
    const store: AnsweringStore = {
      ...fakeStore(),
      async messages() {
        return long;
      },
      async sources(ids) {
        return ids.map((id) => source(id, "слово"));
      },
    };
    let prompt = "";
    const model = (sources: number[]): AnswerModel => ({
      async run(input) {
        prompt = input.prompt;
        return { output: { kind: "chat", text: "Ответ.", sources }, usage };
      },
    });
    const newest = await ask(model([50]), store);
    expect(newest.kind === "answer" && newest.sources.map((s) => s.id)).toEqual([50]);
    expect(prompt).toContain('"id":50');
    expect(prompt).not.toContain('"id":1,');
    expect(prompt).toMatch(/earlier rows not shown/);
    // The oldest was cut, so the model never saw it: citing it is not accepted.
    expect((await ask(model([1]), store)).kind).toBe("not-found");
  });

  it("talks back without sources when there is no claim about the chat (D58)", async () => {
    const r = await ask(scripted([], { kind: "talk", text: "Привет, Аня! 👋", sources: [3] }));
    expect(r).toMatchObject({ kind: "talk", text: "Привет, Аня! 👋" });
    expect(renderAnswer(r, sentAt)).toBe("Привет, Аня! 👋");
  });

  it("holds a long talk to the rules of an answer about the chat (D58)", async () => {
    const long = `Вы решили брать у Сидорова, ${"и ещё много подробностей ".repeat(15)}`;
    expect((await ask(scripted([], { kind: "talk", text: long, sources: [] }))).kind).toBe(
      "not-found",
    );
    const backed = await ask(scripted([], { kind: "talk", text: long, sources: [1] }));
    expect(backed.kind).toBe("answer");
  });

  it("marks an answer from general knowledge as not from the chat (D58)", async () => {
    const r = await ask(
      scripted([], { kind: "knowledge", text: "До Казани около 800 км.", sources: [2] }),
    );
    expect(r).toMatchObject({ kind: "knowledge" });
    expect(renderAnswer(r, sentAt)).toBe(`До Казани около 800 км.\n\n${KNOWLEDGE_NOTE}`);
  });

  it("tells the model the asker's name and the chat's title (D58)", async () => {
    let prompt = "";
    await ask({
      async run(input) {
        prompt = input.prompt;
        return { output: { kind: "talk", text: "Привет!", sources: [] }, usage };
      },
    });
    expect(prompt).toContain('Chat: "Стройка". The asker: "Аня" (id 11).');
  });

  it("accepts an answer that rests only on a count from sql", async () => {
    const model = scripted(
      [{ tool: "sql", input: { query: "select count(*) from analytics.cards" } }],
      {
        kind: "chat",
        text: "Три задачи.",
        sources: [],
      },
    );
    expect(await ask(model)).toMatchObject({ kind: "answer", counted: true, sources: [] });
  });

  it("answers not found for an answer that misses the schema", async () => {
    expect((await ask(scripted([], { answer: "что-то" }))).kind).toBe("not-found");
  });

  it("refuses tool calls past the limit without reading (test 13)", async () => {
    const reads: string[] = [];
    const outputs: string[] = [];
    const calls = Array.from({ length: MAX_TOOL_CALLS + 2 }, () => ({
      tool: "cards_query",
      input: {},
    }));
    await ask(scripted(calls, { kind: "chat", text: "x", sources: [] }, outputs), fakeStore(reads));
    expect(reads.filter((r) => r === "cards")).toHaveLength(MAX_TOOL_CALLS);
    expect(outputs.slice(MAX_TOOL_CALLS)).toEqual([
      expect.stringMatching(/limit reached/),
      expect.stringMatching(/limit reached/),
    ]);
  });

  it("cuts every tool's output at the size limit (test 13)", async () => {
    const huge: SqlRunner = {
      async run() {
        return {
          kind: "rows",
          rows: Array.from({ length: 200 }, (_, i) => ({ i, t: "х".repeat(200) })),
        };
      },
    };
    const outputs: string[] = [];
    await ask(
      scripted(
        [{ tool: "sql", input: { query: "select 1" } }],
        { kind: "chat", text: "x", sources: [] },
        outputs,
      ),
      fakeStore(),
      huge,
    );
    expect(outputs[0]?.length).toBeLessThanOrEqual(TOOL_CHARS);
    expect(outputs[0]).toMatch(/later rows not shown/);
  });

  it("marks the asker as me among the members (test 14)", async () => {
    const outputs: string[] = [];
    await ask(
      scripted(
        [{ tool: "list_members", input: {} }],
        { kind: "chat", text: "x", sources: [] },
        outputs,
      ),
    );
    const rows = (outputs[0] as string).split("\n").map((l) => JSON.parse(l));
    expect(rows).toEqual([
      { id: 11, name: "Аня", username: null, me: true },
      { id: 12, name: "Иван", username: "ivan" },
    ]);
  });

  it("tells the model what was wrong with a tool's input", async () => {
    const outputs: string[] = [];
    await ask(
      scripted(
        [{ tool: "hybrid_search", input: { where: "everywhere" } }],
        { kind: "chat", text: "x", sources: [] },
        outputs,
      ),
    );
    expect(outputs[0]).toMatch(/Invalid input/);
  });
});

describe("the reply", () => {
  it("quotes with author and date and no link in a basic group (test 25)", () => {
    const text = renderAnswer(
      {
        kind: "answer",
        text: "Да.",
        sources: [source(2, "берём")],
        counted: false,
      },
      sentAt,
    );
    expect(text).toBe("Да.\n\n— Аня, 20 дек: «берём»");
  });

  it("adds the year to a source from another year, and cuts long quotes", () => {
    const old = { ...source(2, "б".repeat(100)), sentAt: new Date("2025-03-01T08:00:00Z") };
    const text = renderAnswer(
      { kind: "answer", text: "Да.", sources: [old], counted: false },
      sentAt,
    );
    expect(text).toBe(`Да.\n\n— Аня, 1 мар 2025: «${"б".repeat(60)}…»`);
  });

  it("links a message of a supergroup by its chat id without -100 (test 25)", () => {
    expect(messageLink({ tgChatId: -1005706589823, msgId: 42 })).toBe(
      "https://t.me/c/5706589823/42",
    );
    expect(messageLink({ tgChatId: -4001, msgId: 42 })).toBeNull();
  });

  it("fits Telegram's limit, keeping the sources", () => {
    const text = renderAnswer(
      {
        kind: "answer",
        text: "а".repeat(5000),
        sources: [source(2, "берём")],
        counted: false,
      },
      sentAt,
    );
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_TEXT);
    expect(text).toMatch(/«берём»$/);
  });

  it("keeps a note under the sources whole when the text is cut", () => {
    const text = renderAnswer(
      { kind: "answer", text: "а".repeat(5000), sources: [source(2, "берём")], counted: false },
      sentAt,
      "\n\nnote",
    );
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_TEXT);
    expect(text).toMatch(/«берём»\n\nnote$/);
  });
});
