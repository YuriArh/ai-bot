import { Hono } from "hono";

/** HTTP routes. Built without side effects so tests can call app.request(). */
export function createApp() {
  return new Hono().get("/health", (c) => c.json({ status: "ok" }));
}

export type AppType = ReturnType<typeof createApp>;

/** Default export for Hono CLI: `pnpm exec hono request <path> apps/server/src/app.ts`. */
export default createApp();
