import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";

describe("GET /health", () => {
  it("answers ok", async () => {
    const res = await createApp().request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 503 bad while the check fails", async () => {
    const res = await createApp({ healthy: async () => false }).request("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "bad", reason: "labeling is behind" });
  });
});
