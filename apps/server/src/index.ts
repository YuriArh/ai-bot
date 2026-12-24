// D41: webhook in production, long polling in development.
import { loadConfig } from "@ai-chat/env";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { startPolling } from "./bot/polling.ts";
import { realTimers } from "./jobs.ts";
import { log } from "./log.ts";
import { type Server, startServer } from "./server.ts";

const config = loadConfig();
const production = config.NODE_ENV === "production";

async function start(): Promise<{ app: ReturnType<typeof createApp>; stop(): Promise<void> }> {
  const { TELEGRAM_BOT_TOKEN: token, DATABASE_URL: databaseUrl } = config;
  if (!token || !databaseUrl) {
    // loadConfig requires both in production.
    log("bot.disabled", { reason: "TELEGRAM_BOT_TOKEN or DATABASE_URL missing" });
    return { app: createApp({ log }), stop: async () => {} };
  }
  const server = await startServer({
    telegram: { token, webhookSecret: production ? config.TELEGRAM_WEBHOOK_SECRET : undefined },
    databaseUrl,
    analyticsUrl: config.ANALYTICS_DATABASE_URL,
    openRouter: config.OPENROUTER_API_KEY
      ? {
          apiKey: config.OPENROUTER_API_KEY,
          labelingModel: config.LABELING_MODEL,
          reasoning: config.LABELING_REASONING,
          answerModel: config.ANSWER_MODEL,
        }
      : undefined,
    now: () => new Date(),
    every: realTimers,
    log,
  });
  return production ? server : withPolling(server);
}

function withPolling(server: Server): Server {
  const polling = startPolling(server.bot, log);
  polling.done.catch((error: unknown) => {
    // The failed update stays unconfirmed, so Telegram sends it again on the next start, unless
    // it failed during stop(): bot.stop() has already confirmed it (grammY has no other way to stop).
    log("bot.polling.failed", { error });
    process.exit(1);
  });
  return {
    ...server,
    async stop() {
      await polling.stop();
      await server.stop();
    },
  };
}

const running = await start();
const http = serve({ fetch: running.app.fetch, port: config.PORT }, (info) => {
  log("server.listening", { port: info.port });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    http.close(async () => {
      await running.stop();
      process.exit(0);
    });
  });
}
