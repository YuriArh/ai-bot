// Composition root: reads config, connects, wires adapters to use cases and serves.
// Updates come by webhook in production and by long polling in development (D41).
import { createDb } from "@ai-chat/db";
import { loadConfig } from "@ai-chat/env";
import { serve } from "@hono/node-server";
import { Api } from "grammy";
import { type AppDeps, createApp } from "./app.ts";
import { ALLOWED_UPDATES, Background, createBot } from "./bot/bot.ts";
import { startPurge } from "./jobs.ts";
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

  if (config.NODE_ENV === "production") {
    // loadConfig requires the secret in production.
    if (!config.TELEGRAM_WEBHOOK_SECRET) throw new Error("TELEGRAM_WEBHOOK_SECRET is not set");
    deps.webhook = { bot, secret: config.TELEGRAM_WEBHOOK_SECRET };
  } else {
    // bot.start deletes the webhook, then asks Telegram for updates and handles them one at a
    // time. If handling throws (the database is down), polling stops before the update is
    // confirmed, so Telegram delivers it again on the next start.
    bot
      .start({
        allowed_updates: ALLOWED_UPDATES,
        onStart: () => log("bot.polling"),
      })
      .catch((error: unknown) => {
        log("bot.polling.failed", { error });
        process.exit(1);
      });
    stops.push(() => bot.stop());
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
