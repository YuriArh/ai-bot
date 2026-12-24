import { Hono } from "hono";

// Staygreen checks the body (D31, Р5): "bad" while labeling is behind by more than an hour.
export function healthRoutes(healthy: () => Promise<boolean>) {
  return new Hono().get("/", async (c) =>
    (await healthy())
      ? c.json({ status: "ok" as const })
      : c.json({ status: "bad" as const, reason: "labeling is behind" }, 503),
  );
}
