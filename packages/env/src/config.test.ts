import { describe, expect, it } from "vitest";
import { loadConfig, loadDatabaseUrl } from "./config.ts";

const secret = "a".repeat(32);
const env = {
  TELEGRAM_BOT_TOKEN: "123:abc",
  DATABASE_URL: "postgresql://u:p@db:5432/ai_chat",
  ANALYTICS_DATABASE_URL: "postgresql://a:p@db:5432/ai_chat",
  OPENROUTER_API_KEY: "key",
  LABELING_MODEL: "anthropic/claude-haiku-5.5",
  ANSWER_MODEL: "deepseek/deepseek-v4.1-flash-1214",
};

describe("loadConfig", () => {
  it("names the missing and bad variables without their values", () => {
    expect(() =>
      loadConfig({ ...env, TELEGRAM_BOT_TOKEN: undefined, LABELING_MODEL: "bad" }),
    ).toThrow(/^Invalid environment variables: TELEGRAM_BOT_TOKEN, LABELING_MODEL$/);
    expect(() => loadConfig({ ...env, TELEGRAM_WEBHOOK_SECRET: "short+/=" })).toThrow(
      /^Invalid environment variables: TELEGRAM_WEBHOOK_SECRET$/,
    );
  });

  it("takes updates by webhook in production, where the secret is required, and polls otherwise (D41)", () => {
    expect(() => loadConfig({ ...env, NODE_ENV: "production" })).toThrow(
      "Invalid environment variables: TELEGRAM_WEBHOOK_SECRET",
    );
    const production = loadConfig({
      ...env,
      NODE_ENV: "production",
      TELEGRAM_WEBHOOK_SECRET: secret,
    });
    expect(production.telegram.updates).toEqual({ kind: "webhook", secret });
    const development = loadConfig({ ...env, TELEGRAM_WEBHOOK_SECRET: secret });
    expect(development.telegram.updates).toEqual({ kind: "polling" });
  });

  it("lets a script that needs only the database ask for it alone", () => {
    expect(loadDatabaseUrl({ DATABASE_URL: env.DATABASE_URL })).toBe(env.DATABASE_URL);
  });
});
