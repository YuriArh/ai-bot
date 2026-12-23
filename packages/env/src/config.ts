import { z } from "zod";

// Telegram accepts 1-256 characters of A-Z, a-z, 0-9, _ and - as a webhook secret; we ask for
// at least 32 so it cannot be guessed.
const webhookSecret = z.string().regex(/^[A-Za-z0-9_-]{32,256}$/);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
    TELEGRAM_WEBHOOK_SECRET: webhookSecret.optional(),
    DATABASE_URL: z.url().optional(),
    // The answering agent's `sql` tool logs in as its own read-only role (ADR-0015).
    ANALYTICS_DATABASE_URL: z.url().optional(),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    // OpenRouter model id for labeling ("vendor/model"); the owner picks it with label:compare.
    LABELING_MODEL: z
      .string()
      .regex(/^[\w.-]+\/[\w.:-]+$/)
      .optional(),
    // Reasoning effort for LABELING_MODEL: the lowest the model accepts (label:compare prints it).
    // Unset, the model's default applies, and a reasoning model may spend its output limit on it.
    LABELING_REASONING: z.enum(["none", "minimal", "low", "medium", "high"]).optional(),
    // OpenRouter model id of the answering agent (D51); unset, the bot does not answer questions.
    ANSWER_MODEL: z
      .string()
      .regex(/^[\w.-]+\/[\w.:-]+$/)
      .optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "DATABASE_URL"] as const) {
      if (!env[key])
        ctx.addIssue({ code: "custom", path: [key], message: "required in production" });
    }
  });

export type Config = z.infer<typeof schema>;

/** Reads settings from the environment; fails fast with the names of bad variables, never their values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment variables: ${names}`);
  }
  return parsed.data;
}
