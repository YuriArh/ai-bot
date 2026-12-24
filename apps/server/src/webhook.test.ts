import { createDb } from "@ai-chat/db";
import { botMembership } from "@ai-chat/domain/testing";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { Background, createBot } from "./bot/bot.ts";
import { botInfo } from "./test-bot.ts";

const secret = "s".repeat(40);
const now = new Date("2026-12-20T10:00:00Z");

describe("POST /telegram/webhook", () => {
  it("is not mounted without a secret", async () => {
    expect((await createApp().request("/telegram/webhook", { method: "POST" })).status).toBe(404);
  });

  it("answers 500 while the database is down, so Telegram retries", async () => {
    const db = createDb("postgresql://postgres:postgres@127.0.0.1:1/none?connect_timeout=1");
    const log = () => {};
    const bot = createBot({
      token: "123:fake",
      botInfo,
      db,
      now: () => now,
      log,
      background: new Background(log),
    });
    const app = createApp({ webhook: { bot, secret }, log });
    const update = botMembership({
      chat: { id: -4001 },
      by: { id: 11 },
      bot: { id: botInfo.id },
      from: "left",
      to: "member",
      at: now,
    });
    const res = await app.request("/telegram/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
      body: JSON.stringify(update),
    });
    await db.close();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ title: "Internal Server Error", status: 500 });
  });
});
