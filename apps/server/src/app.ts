import { type Bot, webhookCallback } from "grammy";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Log } from "./log.ts";

export type AppDeps = {
  /** True while the service is healthy; `/health` answers 503 otherwise. Without it, always ok. */
  healthy?: () => Promise<boolean>;
  /** The Telegram webhook is mounted only with a bot and its secret: no secret, no route. */
  webhook?: { bot: Bot; secret: string };
  log?: Log;
};

/** HTTP routes. Built without side effects so tests can call app.request(). */
export function createApp(deps: AppDeps = {}) {
  // Staygreen checks the body (D31, Р5): "bad" while labeling is behind by more than an hour.
  const health = new Hono().get("/health", async (c) =>
    !deps.healthy || (await deps.healthy())
      ? c.json({ status: "ok" as const })
      : c.json({ status: "bad" as const, reason: "labeling is behind" }, 503),
  );
  const app = new Hono().route("/", health);

  if (deps.webhook) {
    const { bot, secret } = deps.webhook;
    // grammY compares the secret header in constant time and answers 401 when it is wrong.
    app.post("/telegram/webhook", webhookCallback(bot, "hono", { secretToken: secret }));
  }

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    deps.log?.("http.error", { error: err });
    // Telegram retries the update; that is what we want while the database is down.
    return c.json({ title: "Internal Server Error", status: 500 }, 500);
  });

  return app;
}

export type AppType = ReturnType<typeof createApp>;

/** Default export for Hono CLI: `pnpm exec hono request <path> apps/server/src/app.ts`. */
export default createApp();
