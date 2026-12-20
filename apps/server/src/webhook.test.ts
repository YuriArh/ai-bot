// Tests 4 and 8: the webhook route, with a real database and a fake Telegram API (no network).
import { createDb, type Database } from "@ai-chat/core";
import { openTestDb } from "@ai-chat/core/testing";
import { botMembership, textMessage } from "@ai-chat/core/testing/updates";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { Background, createBot } from "./bot/bot.ts";
import { NOTICE } from "./bot/notice.ts";
import { formatLog, type Log } from "./log.ts";
import { TEST_DATABASE } from "./test-setup.ts";

const db = openTestDb(TEST_DATABASE);
afterAll(() => db.close());

const secret = "s".repeat(40);
const now = new Date("2026-12-20T10:00:00Z");
const group = { id: -4001 };
const ann = { id: 11, first_name: "Аня" };
const botUser = { id: 99 };
const botInfo = {
  id: 99,
  is_bot: true as const,
  first_name: "Dev bot",
  username: "dev_bot",
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

type Call = { method: string; payload: unknown };

function setup(opts: { database?: Database; failSend?: boolean } = {}) {
  const calls: Call[] = [];
  const logs: ReturnType<typeof formatLog>[] = [];
  const log: Log = (event, fields) => logs.push(formatLog(event, fields));
  const background = new Background(log);
  const bot = createBot({
    token: "123:fake",
    botInfo,
    db: opts.database ?? db,
    now: () => now,
    log,
    background,
  });
  // Fake Telegram: record every API call instead of sending it.
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    if (opts.failSend) throw new Error("Forbidden: bot is not a member of the group chat");
    return { ok: true, result: true } as never;
  });
  const app = createApp({ webhook: { bot, secret }, log });
  const post = (update: unknown, token: string | null = secret) =>
    app.request("/telegram/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === null ? {} : { "x-telegram-bot-api-secret-token": token }),
      },
      body: JSON.stringify(update),
    });
  return { post, calls, logs, background };
}

const added = () =>
  botMembership({ chat: group, by: ann, bot: botUser, from: "left", to: "member", at: now });
const said = (msgId: number) =>
  textMessage({ chat: group, from: ann, msgId, text: "привет", at: now });

async function count(table: "groups" | "messages") {
  const [row] = await db.sql`select count(*)::int as n from ${db.sql(table)}`;
  return row?.n;
}

beforeEach(() => db.reset());

describe("POST /telegram/webhook", () => {
  it("test 4: rejects a missing or wrong secret and stores nothing", async () => {
    const { post } = setup();
    expect((await post(added(), null)).status).toBe(401);
    expect((await post(added(), "x".repeat(40))).status).toBe(401);
    expect(await count("groups")).toBe(0);
  });

  it("is not mounted without a secret", async () => {
    expect((await createApp().request("/telegram/webhook", { method: "POST" })).status).toBe(404);
  });

  it("test 8: answers without calling Telegram, sends the notice after the answer, once", async () => {
    const { post, calls, background } = setup();
    const started = Date.now();
    const res = await post(added());
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(calls).toEqual([]);

    await background.drain();
    expect(calls).toEqual([{ method: "sendMessage", payload: { chat_id: -4001, text: NOTICE } }]);

    // Telegram delivers the same update again: no second notice.
    expect((await post(added())).status).toBe(200);
    await background.drain();
    expect(calls).toHaveLength(1);
  });

  it("stores group messages", async () => {
    const { post } = setup();
    await post(added());
    expect((await post(said(1))).status).toBe(200);
    expect(await count("messages")).toBe(1);
  });

  it("answers 200 when the notice cannot be sent, and logs it without text", async () => {
    const { post, calls, logs, background } = setup({ failSend: true });
    expect((await post(added())).status).toBe(200);
    await background.drain();
    expect(calls).toHaveLength(1);
    expect(logs).toContainEqual({ event: "notice.failed", error: "Error" });
    expect(JSON.stringify(logs)).not.toContain("Forbidden");

    // The retry does not repeat the notice: it was claimed before the send.
    await post(added());
    await background.drain();
    expect(calls).toHaveLength(1);
  });

  it("answers 200 to an update it cannot parse, and logs the skip", async () => {
    const { post, logs } = setup();
    expect((await post({ update_id: 7, message: { chat: "oops" } })).status).toBe(200);
    expect(logs).toContainEqual({
      event: "update.skipped",
      updateId: 7,
      chatId: null,
      reason: "unparsable",
    });
  });

  it("answers 500 while the database is down, so Telegram retries", async () => {
    const down = createDb("postgresql://postgres:postgres@127.0.0.1:1/none?connect_timeout=1");
    const { post } = setup({ database: down });
    const res = await post(added());
    await down.close();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ title: "Internal Server Error", status: 500 });
  });
});
