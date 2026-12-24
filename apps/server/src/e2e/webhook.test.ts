import { createDb } from "@ai-chat/db";
import { botMembership } from "@ai-chat/domain/testing";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { Background } from "../background.ts";
import { realClock } from "../clock.ts";
import { createBot } from "../telegram/bot.ts";
import { receiveUpdates } from "../telegram/updates.ts";
import { botInfo } from "../testing/bot-info.ts";

const secret = "s".repeat(40);
const now = new Date("2026-12-20T10:00:00Z");

describe("POST /telegram/webhook", () => {
  it("answers 500 while the database is down, so Telegram retries", async () => {
    const db = createDb("postgresql://postgres:postgres@127.0.0.1:1/none?connect_timeout=1");
    const log = () => {};
    const bot = createBot({
      token: "123:fake",
      botInfo,
      db,
      clock: { ...realClock, now: () => now },
      log,
      background: new Background(log),
      takeQuestion: async () => {},
    });
    const updates = receiveUpdates({ kind: "webhook", secret }, bot, log, () => {});
    const app = createApp({ log, healthy: async () => true, telegram: updates.routes });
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
