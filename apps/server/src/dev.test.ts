import { describe, expect, it } from "vitest";
import { tunnelUrlFrom } from "./dev.ts";

describe("tunnelUrlFrom", () => {
  it("finds the quick tunnel address in cloudflared's log", () => {
    const log = `2026-12-20T10:00:00Z INF |  Your quick Tunnel has been created! Visit it at:
2026-12-20T10:00:00Z INF |  https://quiet-river-1234.trycloudflare.com                                 |`;
    expect(tunnelUrlFrom(log)).toBe("https://quiet-river-1234.trycloudflare.com");
    expect(tunnelUrlFrom("INF Requesting new quick Tunnel on trycloudflare.com...")).toBeNull();
  });
});
