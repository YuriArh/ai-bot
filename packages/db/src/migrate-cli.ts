// `pnpm db:migrate`: applies migrations to DATABASE_URL from .env.local.
import { loadDatabaseUrl } from "@ai-chat/env";
import { runMigrations } from "./migrate.ts";
import { ensureLocalAnalyticsLogin } from "./testing.ts";

const DATABASE_URL = loadDatabaseUrl();
await runMigrations(DATABASE_URL);
// The local container's analytics role gets its known local password, so ANALYTICS_DATABASE_URL
// in .env.local can log in; any other server sets the role's password itself.
if (["127.0.0.1", "localhost"].includes(new URL(DATABASE_URL).hostname)) {
  await ensureLocalAnalyticsLogin(DATABASE_URL);
}
console.log("migrations applied");
