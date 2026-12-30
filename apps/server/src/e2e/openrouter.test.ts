import { FAILED_TEXT, type LabelingAnswer, NOT_FOUND_TEXTS } from "@ai-chat/domain";
import { botMembership, textMessage } from "@ai-chat/domain/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { botInfo } from "../testing/bot-info.ts";
import { type ModelReply, startWorld, testDb, type World } from "../testing/world.ts";

const t0 = new Date("2026-12-20T10:00:00Z");
const group = { id: -4005 };
const ann = { id: 11, first_name: "Аня" };
const minute = 60_000;

let world: World;
let msgId = 1;
afterAll(() => testDb.close());
beforeEach(() => testDb.reset());
afterEach(() => world.stop());

const join = () =>
  botMembership({
    chat: group,
    by: ann,
    bot: { id: botInfo.id },
    from: "left",
    to: "member",
    at: t0,
  });
const say = (text: string) =>
  textMessage({ chat: group, from: ann, msgId: msgId++, text, at: world.now() });

const oneTopic: LabelingAnswer = {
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
const answer = (text: string): ModelReply => ({
  tool: "answer",
  args: { kind: "talk", text, sources: [] },
});
const search: ModelReply = { tool: "hybrid_search", args: { query: "поставка", where: "topics" } };

async function costUsd() {
  const [row] = await testDb.sql`select coalesce(sum(cost_usd), 0)::float as usd from usage`;
  return row?.usd;
}

async function chunk() {
  const [row] = await testDb.sql`select status, error from chunks`;
  return row;
}

const replyTexts = () => world.replies().map((c) => c.payload.text);

describe("requests to OpenRouter", () => {
  it("ask only providers that neither train on nor keep the data, for every kind of call", async () => {
    world = await startWorld({
      at: t0,
      models: { label: () => oneTopic, answer: (_r, step) => (step === 0 ? search : answer("ок")) },
    });
    await world.post(join());
    await world.post(say("берём у Сидорова"));
    await world.advance(11 * minute);
    await world.post(say("@dev_bot что решили?"));

    expect(new Set(world.wire.map((w) => w.path))).toEqual(
      new Set(["/api/v1/chat/completions", "/api/v1/embeddings"]),
    );
    for (const w of world.wire) {
      expect(w.body.provider).toEqual({
        data_collection: "deny",
        zdr: true,
        require_parameters: true,
      });
    }
  });

  it("label with a strict JSON schema and no reasoning effort unless one is set", async () => {
    world = await startWorld({ at: t0, models: { label: () => oneTopic } });
    await world.post(join());
    await world.post(say("берём у Сидорова"));
    await world.advance(11 * minute);
    const [request] = world.openRouter;
    expect(request).toMatchObject({
      response_format: { type: "json_schema", json_schema: { strict: true } },
    });
    expect(request).not.toHaveProperty("reasoning");
    await world.stop();

    world = await startWorld({
      at: world.now(),
      reasoning: "none",
      models: { label: () => oneTopic },
    });
    await world.post(say("и доставку берём у него"));
    await world.advance(11 * minute);
    expect(world.openRouter[0]).toMatchObject({ reasoning: { effort: "none", exclude: true } });
  });

  it("make the agent call a tool at every step, with no response format next to the tools (D60)", async () => {
    world = await startWorld({
      at: t0,
      models: { answer: (_r, step) => (step === 0 ? search : answer("ок")) },
    });
    await world.post(join());
    await world.post(say("@dev_bot что решили?"));
    expect(replyTexts()).toEqual(["ок"]);
    expect(world.openRouter.map((r) => r.tool_choice)).toEqual(["required", "required"]);
    expect(world.openRouter.some((r) => "response_format" in r)).toBe(false);
    const tools = (world.openRouter[0]?.tools ?? []) as { function: { name: string } }[];
    expect(tools.map((t) => t.function.name)).toContain("answer");
  });
});

describe("what the models answer", () => {
  it("sends an answer that misses its schema back to the agent, and pays for both steps", async () => {
    world = await startWorld({
      at: t0,
      models: {
        answer: (_r, step) =>
          step === 0
            ? { tool: "answer", args: { kind: "talk", text: "Привет!" } }
            : answer("Привет!"),
      },
    });
    await world.post(join());
    await world.post(say("@dev_bot привет"));
    expect(replyTexts()).toEqual(["Привет!"]);
    expect(world.openRouter).toHaveLength(2);
    expect(await costUsd()).toBeCloseTo(0.002, 6);
  });

  it("answers not found when the agent writes text instead of calling the answer, and still pays for it", async () => {
    world = await startWorld({ at: t0, models: { answer: () => ({ content: "Не знаю" }) } });
    await world.post(join());
    await world.post(say("@dev_bot что решили?"));
    expect(replyTexts()).toEqual([expect.toBeOneOf(NOT_FOUND_TEXTS)]);
    expect(await costUsd()).toBeCloseTo(0.001, 6);
  });

  it("keeps the cost of the agent's steps before the provider failed", async () => {
    world = await startWorld({
      at: t0,
      models: { answer: (_r, step) => (step === 0 ? search : { status: 502 }) },
    });
    await world.post(join());
    await world.post(say("@dev_bot что решили?"));
    expect(replyTexts()).toEqual([FAILED_TEXT]);
    expect(await costUsd()).toBeCloseTo(0.001, 6);
  });

  it("fails a window whose answer misses the schema, and pays for the call", async () => {
    world = await startWorld({
      at: t0,
      models: { label: () => ({ content: '{"topics": "oops"}' }) },
    });
    await world.post(join());
    await world.post(say("берём у Сидорова"));
    await world.advance(11 * minute);
    expect(await chunk()).toMatchObject({ status: "failed" });
    expect(await costUsd()).toBeCloseTo(0.001, 6);
  });

  it("pays for a labeling call cut off before any answer, and calls it cut", async () => {
    world = await startWorld({
      at: t0,
      models: { label: () => ({ content: "", finish: "length" }) },
    });
    await world.post(join());
    await world.post(say("берём у Сидорова"));
    await world.advance(11 * minute);
    expect(await chunk()).toEqual({
      status: "failed",
      error: "the answer was cut at the output limit",
    });
    expect(await costUsd()).toBeCloseTo(0.001, 6);
  });
});
