import { z } from "zod";

// Telegram accepts 1-256 characters of A-Z, a-z, 0-9, _ and - as a webhook secret; we ask for
// at least 32 so it cannot be guessed.
const WebhookSecret = z.string().regex(/^[A-Za-z0-9_-]{32,256}$/);
const ModelId = z.string().regex(/^[\w.-]+\/[\w.:-]+$/);
const Reasoning = z.enum(["none", "minimal", "low", "medium", "high"]);

const ServerEnv = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    TELEGRAM_BOT_TOKEN: z.string().min(1),
    TELEGRAM_WEBHOOK_SECRET: WebhookSecret.optional(),
    DATABASE_URL: z.url(),
    // ADR-0015.
    ANALYTICS_DATABASE_URL: z.url(),
    OPENROUTER_API_KEY: z.string().min(1),
    // The owner picks it with label:compare.
    LABELING_MODEL: ModelId,
    // The lowest effort the model accepts (label:compare prints it). Unset, the model's default
    // applies, and a reasoning model may spend its output limit on it.
    LABELING_REASONING: Reasoning.optional(),
    // D51, D56.
    ANSWER_MODEL: ModelId,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.TELEGRAM_WEBHOOK_SECRET) {
      ctx.addIssue({ code: "custom", path: ["TELEGRAM_WEBHOOK_SECRET"], message: "required" });
    }
  });

/** D41: Telegram sends updates to the webhook in production; development polls for them. */
export type Updates = { kind: "webhook"; secret: string } | { kind: "polling" };

export type Config = {
  port: number;
  telegram: { token: string; updates: Updates };
  databaseUrl: string;
  analyticsUrl: string;
  openRouter: {
    apiKey: string;
    labelingModel: string;
    reasoning: z.infer<typeof Reasoning> | undefined;
    answerModel: string;
  };
};

/** The server's configuration: every variable is required. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = parse(ServerEnv, env);
  return {
    port: e.PORT,
    telegram: { token: e.TELEGRAM_BOT_TOKEN, updates: updatesOf(e) },
    databaseUrl: e.DATABASE_URL,
    analyticsUrl: e.ANALYTICS_DATABASE_URL,
    openRouter: {
      apiKey: e.OPENROUTER_API_KEY,
      labelingModel: e.LABELING_MODEL,
      reasoning: e.LABELING_REASONING,
      answerModel: e.ANSWER_MODEL,
    },
  };
}

function updatesOf(e: z.infer<typeof ServerEnv>): Updates {
  const secret = e.TELEGRAM_WEBHOOK_SECRET;
  return e.NODE_ENV === "production" && secret ? { kind: "webhook", secret } : { kind: "polling" };
}

/** For the scripts that only need the database (migrations, the export import). */
export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return parse(z.object({ DATABASE_URL: z.url() }), env).DATABASE_URL;
}

/** For label:compare, which calls OpenRouter outside the server. */
export function loadOpenRouterKey(env: NodeJS.ProcessEnv = process.env): string {
  return parse(z.object({ OPENROUTER_API_KEY: z.string().min(1) }), env).OPENROUTER_API_KEY;
}

/** Errors name the bad variables, never their values. */
function parse<T>(schema: z.ZodType<T>, env: NodeJS.ProcessEnv): T {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment variables: ${names}`);
  }
  return parsed.data;
}
