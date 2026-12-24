import { Hono } from "hono";
import { internalError } from "./http/errors.ts";
import { healthRoutes } from "./http/health.ts";
import type { Log } from "./log.ts";

export type AppDeps = {
  log: Log;
  healthy: () => Promise<boolean>;
  /** The webhook route, or no route while polling. */
  telegram: Hono;
};

export function createApp(deps: AppDeps) {
  const app = new Hono()
    .route("/health", healthRoutes(deps.healthy))
    .route("/telegram", deps.telegram);
  app.onError(internalError(deps.log));
  return app;
}

export type AppType = ReturnType<typeof createApp>;

/** For Hono CLI: `pnpm exec hono request /health apps/server/src/app.ts`. */
export default createApp({ log: () => {}, healthy: async () => true, telegram: new Hono() });
