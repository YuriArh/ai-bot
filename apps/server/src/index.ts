// Composition root: reads config, connects, wires adapters to use cases and serves.
// Updates come by webhook in production and by long polling in development (D41).
import { createDb } from "@ai-chat/db";
import { loadConfig } from "@ai-chat/env";
import { embedder, labelingModel } from "@ai-chat/llm";
import { serve } from "@hono/node-server";
import { Api } from "grammy";
import { type AppDeps, createApp } from "./app.ts";
import { Background, createBot } from "./bot/bot.ts";
import { startPolling } from "./bot/polling.ts";
import { startLabeling, startPurge } from "./jobs.ts";
import { log } from "./log.ts";

const config = loadConfig();
const now = () => new Date();
const background = new Background(log);
const stops: (() => Promise<void> | void)[] = [];
const deps: AppDeps = { log };

const { TELEGRAM_BOT_TOKEN: token, DATABASE_URL: dbUrl } = config;
if (token && dbUrl) {
  const db = createDb(dbUrl);
  const botInfo = await new Api(token).getMe();
  const bot = createBot({ token, botInfo, db, now, log, background });
  stops.push(startPurge({ db, now, log, background }));
  const {
    OPENROUTER_API_KEY: apiKey,
    LABELING_MODEL: model,
    LABELING_REASONING: reasoning,
  } = config;
  if (apiKey && model) {
    const llm = labelingModel({ apiKey, model, ...(reasoning && { reasoning }) });
    stops.push(
      startLabeling({ db, model: llm, embedder: embedder({ apiKey }), now, log, background }),
    );
  } else {
    log("labeling.disabled", { reason: "OPENROUTER_API_KEY or LABELING_MODEL missing" });
  }

  if (config.NODE_ENV === "production") {
    // loadConfig requires the secret in production.
    if (!config.TELEGRAM_WEBHOOK_SECRET) throw new Error("TELEGRAM_WEBHOOK_SECRET is not set");
    deps.webhook = { bot, secret: config.TELEGRAM_WEBHOOK_SECRET };
  } else {
    const polling = startPolling(bot, log);
    polling.done.catch((error: unknown) => {
      // The failed update stays unconfirmed, so Telegram sends it again on the next start, unless
      // it failed during stop(): bot.stop() has already confirmed it (grammY has no other way to stop).
      log("bot.polling.failed", { error });
      process.exit(1);
    });
    stops.push(() => polling.stop());
  }
  stops.push(
    () => background.drain(),
    () => db.close(),
  );
} else {
  // Development without a bot: only /health. Production cannot get here (loadConfig).
  log("bot.disabled", { reason: "TELEGRAM_BOT_TOKEN or DATABASE_URL missing" });
}

const server = serve({ fetch: createApp(deps).fetch, port: config.PORT }, (info) => {
  log("server.listening", { port: info.port });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(async () => {
      for (const stop of stops) await stop();
      process.exit(0);
    });
  });
}
