import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` needs only the schema; `pnpm db:studio` also needs DATABASE_URL (from
// .env.local). Migrations are applied by src/db/migrate.ts, not by drizzle-kit.
const url = process.env.DATABASE_URL;

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "../../db/migrations",
  ...(url ? { dbCredentials: { url } } : {}),
});
