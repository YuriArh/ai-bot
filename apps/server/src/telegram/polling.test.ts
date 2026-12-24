import { textMessage } from "@ai-chat/domain/testing";
import { Bot } from "grammy";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { botInfo } from "../testing/bot-info.ts";
import { startPolling } from "./polling.ts";
import { receiveUpdates } from "./updates.ts";

const update = textMessage({
  chat: { id: -4001 },
  from: { id: 11 },
  msgId: 1,
  text: "Привет",
  at: new Date("2026-12-20T10:00:00Z"),
});

function setup(handle: () => Promise<void>) {
  const offsets: unknown[] = [];
  const bot = new Bot("123:fake", { botInfo });
  bot.on("message", handle);
  let served = false;
  bot.api.config.use(async (_prev, method, payload, signal) => {
    if (method !== "getUpdates") return { ok: true, result: true } as never;
    offsets.push((payload as { offset?: number }).offset);
    if (!served) {
      served = true;
      return { ok: true, result: [update] } as never;
    }
    // Long poll: answer when polling is aborted, or at once for stop()'s confirming call.
    if (signal) await new Promise((resolve) => signal.addEventListener("abort", resolve));
    return { ok: true, result: [] } as never;
  });
  return { bot, offsets };
}

const silent = () => {};

describe("long polling", () => {
  it("does not confirm an update whose handling failed, so Telegram sends it again", async () => {
    const { bot, offsets } = setup(async () => {
      throw new Error("database is down");
    });

    const polling = startPolling(bot, silent);

    await expect(polling.done).rejects.toThrow("database is down");
    // Telegram treats an update as confirmed once getUpdates asks for an offset above its id.
    expect(offsets.filter((offset) => Number(offset) > update.update_id)).toEqual([]);
  });

  it("stop waits for the update in hand to finish", async () => {
    let release = () => {};
    let finished = false;
    let started = () => {};
    const handling = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { bot } = setup(async () => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      finished = true;
    });
    const polling = startPolling(bot, silent);
    await handling;

    let stopReturned = false;
    const stopped = polling.stop().then(() => {
      stopReturned = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopReturned).toBe(false);

    release();
    await stopped;
    expect(finished).toBe(true);
  });

  it("mounts no webhook route while polling (D41)", async () => {
    const { bot } = setup(async () => {});
    const updates = receiveUpdates({ kind: "polling" }, bot, silent, silent);
    const res = await new Hono().route("/telegram", updates.routes).request("/telegram/webhook", {
      method: "POST",
    });
    await updates.stop();
    expect(res.status).toBe(404);
  });
});
