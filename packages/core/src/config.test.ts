import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const secret = "a".repeat(32);

describe("loadConfig", () => {
  it("names bad variables without their values", () => {
    expect(() => loadConfig({ TELEGRAM_WEBHOOK_SECRET: "short+/=" })).toThrow(
      /^Invalid environment variables: TELEGRAM_WEBHOOK_SECRET$/,
    );
  });

  it("requires the token, webhook secret and database in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(
      "Invalid environment variables: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, DATABASE_URL",
    );
    const ok = loadConfig({
      NODE_ENV: "production",
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_WEBHOOK_SECRET: secret,
      DATABASE_URL: "postgresql://u:p@db:5432/ai_chat",
    });
    expect(ok.TELEGRAM_WEBHOOK_SECRET).toBe(secret);
  });
});
