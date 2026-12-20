// Composition root: reads config, connects, wires adapters to use cases and serves.
import { createDb, loadConfig } from "@ai-chat/core";
import { serve } from "@hono/node-server";
import { Api } from "grammy";
import { type AppDeps, createApp } from "./app.ts";
import { Background, createBot } from "./bot/bot.ts";
import { startPurge } from "./jobs.ts";
import { log } from "./log.ts";

const config = loadConfig();
const now = () => new Date();
const background = new Background(log);
const stops: (() => Promise<void> | void)[] = [];
const deps: AppDeps = { log };

const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, DATABASE_URL: dbUrl } = config;
if (token && secret && dbUrl) {
  const db = createDb(dbUrl);
  const botInfo = await new Api(token).getMe();
  const bot = createBot({ token, botInfo, db, now, log, background });
  deps.webhook = { bot, secret };
  stops.push(
    startPurge({ db, now, log, background }),
    () => background.drain(),
    () => db.close(),
  );
} else {
  // Development without a bot: only /health. Production cannot get here (loadConfig).
  log("bot.disabled", {
    reason: "TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET or DATABASE_URL missing",
  });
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
