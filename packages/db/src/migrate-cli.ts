// `pnpm db:migrate`: applies migrations to DATABASE_URL from .env.local.
import { loadConfig } from "@ai-chat/env";
import { runMigrations } from "./migrate.ts";

const { DATABASE_URL } = loadConfig();
if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
await runMigrations(DATABASE_URL);
console.log("migrations applied");
