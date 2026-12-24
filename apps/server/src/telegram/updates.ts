import type { Updates as UpdatesConfig } from "@ai-chat/env";
import { type Bot, webhookCallback } from "grammy";
import { Hono } from "hono";
import type { Log } from "../log.ts";
import { startPolling } from "./polling.ts";

export type Updates = { routes: Hono; stop: () => Promise<void> };

/** D41: the webhook in production, long polling in development. */
export function receiveUpdates(
  config: UpdatesConfig,
  bot: Bot,
  log: Log,
  onCrash: (error: unknown) => void,
): Updates {
  return config.kind === "webhook" ? webhook(bot, config.secret) : polling(bot, log, onCrash);
}

function webhook(bot: Bot, secret: string): Updates {
  // grammY compares the secret header in constant time and answers 401 when it is wrong.
  const routes = new Hono().post("/webhook", webhookCallback(bot, "hono", { secretToken: secret }));
  return { routes, stop: async () => {} };
}

function polling(bot: Bot, log: Log, onCrash: (error: unknown) => void): Updates {
  const running = startPolling(bot, log);
  running.done.catch((error: unknown) => {
    // The failed update stays unconfirmed, so Telegram sends it again on the next start, unless
    // it failed during stop(): bot.stop() has already confirmed it (grammY has no other way to stop).
    log("bot.polling.failed", { error });
    onCrash(error);
  });
  return { routes: new Hono(), stop: running.stop };
}
