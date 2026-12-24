import { openTestDb } from "@ai-chat/db/testing";
import {
  EMBEDDING_DIMENSIONS,
  type Embedder,
  ingestUpdate,
  type LabelingModel,
} from "@ai-chat/domain";
import { botMembership, textMessage } from "@ai-chat/domain/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { Background } from "./bot/bot.ts";
import {
  LABEL_EVERY_MS,
  labelingHealth,
  PURGE_EVERY_MS,
  startLabeling,
  startPurge,
  startRetention,
} from "./jobs.ts";
import { formatLog, type Log } from "./log.ts";
import { TEST_DATABASE } from "./test-setup.ts";

const db = openTestDb(TEST_DATABASE);
afterAll(() => db.close());
beforeEach(() => db.reset());
afterEach(() => vi.useRealTimers());

const removedAt = new Date("2026-12-01T10:00:00Z");
const day = 24 * 60 * 60 * 1000;

describe("hourly purge", () => {
  it("deletes a removed group on the first tick after 7 days", async () => {
    const chat = { id: -4001 };
    const people = { by: { id: 11 }, bot: { id: 99 } };
    await ingestUpdate(
      db.system,
      botMembership({
        chat,
        ...people,
        from: "left",
        to: "member",
        at: new Date(removedAt.getTime() - day),
      }),
      removedAt,
    );
    await ingestUpdate(
      db.system,
      botMembership({ chat, ...people, from: "member", to: "left", at: removedAt }),
      removedAt,
    );

    let clock = new Date(removedAt.getTime() + 7 * day - PURGE_EVERY_MS / 2);
    const logs: ReturnType<typeof formatLog>[] = [];
    const log: Log = (event, fields) => logs.push(formatLog(event, fields));
    const background = new Background(log);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = startPurge({ db, now: () => clock, log, background });

    await background.drain();
    const [before] = await db.sql`select count(*)::int as n from groups`;
    expect(before?.n).toBe(1);

    clock = new Date(clock.getTime() + PURGE_EVERY_MS);
    vi.advanceTimersByTime(PURGE_EVERY_MS);
    await background.drain();
    stop();
    const [after] = await db.sql`select count(*)::int as n from groups`;
    expect(after?.n).toBe(0);
    expect(logs).toEqual([{ event: "groups.purged", count: 1 }]);
  });
});

describe("labeling timer", () => {
  it("labels a group once its conversation is quiet, and not before, then embeds the topic", async () => {
    const t0 = new Date("2026-12-01T10:00:00Z");
    const chat = { id: -4002 };
    const ann = { id: 11, first_name: "Аня" };
    await ingestUpdate(
      db.system,
      botMembership({ chat, by: ann, bot: { id: 99 }, from: "left", to: "member", at: t0 }),
      t0,
    );
    await ingestUpdate(
      db.system,
      textMessage({ chat, from: ann, msgId: 1, text: "берём у Сидорова", at: t0 }),
      t0,
    );

    let asked = 0;
    const model: LabelingModel = {
      async ask() {
        asked++;
        return {
          kind: "answer",
          output: {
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
          },
          usage: { model: "fake", inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 0 },
        };
      },
    };
    const embedded: string[][] = [];
    const embedder: Embedder = {
      model: "fake-embedder",
      async embed(texts) {
        embedded.push(texts);
        return {
          vectors: texts.map(() => new Array<number>(EMBEDDING_DIMENSIONS).fill(0.5)),
          usage: {
            model: "fake-embedder",
            inputTokens: 1,
            outputTokens: 0,
            cachedTokens: 0,
            costUsd: 0,
          },
        };
      },
    };
    let clock = new Date(t0.getTime() + 5 * 60_000);
    const logs: ReturnType<typeof formatLog>[] = [];
    const log: Log = (event, fields) => logs.push(formatLog(event, fields));
    const background = new Background(log);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = startLabeling({ db, model, embedder, now: () => clock, log, background });
    await background.drain();
    expect(asked).toBe(0);

    clock = new Date(t0.getTime() + 11 * 60_000);
    vi.advanceTimersByTime(LABEL_EVERY_MS);
    await background.drain();
    stop();
    expect(asked).toBe(1);
    const [topics] = await db.sql`select count(*)::int as n from topics`;
    expect(topics?.n).toBe(1);
    expect(embedded).toEqual([["Поставка\nрешили\n"]]);
    const [vectors] = await db.sql`select count(*)::int as n from topics
      where embedding_model = 'fake-embedder'`;
    expect(vectors?.n).toBe(1);
    expect(logs).toMatchObject([
      { event: "labeling.labeled", topics: 1, cards: 0 },
      { event: "embedding.saved", asked: 1, saved: 1 },
    ]);
  });
});

describe("/health over the database (test 21)", () => {
  it("is ok without groups, bad once a message waits over an hour, ok again when labeled", async () => {
    let clock = new Date("2026-12-20T10:00:00Z");
    const app = createApp({ healthy: labelingHealth(db, () => clock) });
    const health = async () => {
      const res = await app.request("/health");
      return [res.status, ((await res.json()) as { status: string }).status];
    };
    expect(await health()).toEqual([200, "ok"]);

    const chat = { id: -4002 };
    await ingestUpdate(
      db.system,
      botMembership({
        chat,
        by: { id: 11 },
        bot: { id: 99 },
        from: "left",
        to: "member",
        at: clock,
      }),
      clock,
    );
    await ingestUpdate(
      db.system,
      textMessage({
        chat,
        from: { id: 11, first_name: "Аня" },
        msgId: 1,
        text: "привет",
        at: clock,
      }),
      clock,
    );
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect(await health()).toEqual([503, "bad"]);
    await db.sql`update groups set status = 'removed', removed_at = ${clock}`;
    expect(await health()).toEqual([200, "ok"]);
  });
});

describe("daily retention", () => {
  it("deletes messages older than 12 months on the first tick", async () => {
    const chat = { id: -4003 };
    const old = new Date("2025-11-01T10:00:00Z");
    await ingestUpdate(
      db.system,
      botMembership({ chat, by: { id: 11 }, bot: { id: 99 }, from: "left", to: "member", at: old }),
      old,
    );
    await ingestUpdate(
      db.system,
      textMessage({ chat, from: { id: 11, first_name: "Аня" }, msgId: 1, text: "давно", at: old }),
      old,
    );
    const logs: ReturnType<typeof formatLog>[] = [];
    const log: Log = (event, fields) => logs.push(formatLog(event, fields));
    const background = new Background(log);
    const stop = startRetention({
      db,
      now: () => new Date("2026-12-20T10:00:00Z"),
      log,
      background,
    });
    await background.drain();
    stop();
    const [left] = await db.sql`select count(*)::int as n from messages`;
    expect(left?.n).toBe(0);
    expect(logs).toContainEqual({
      event: "retention.deleted",
      messages: 1,
      topics: 0,
      questions: 0,
    });
  });
});
