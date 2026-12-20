import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` needs only the schema; `pnpm db:studio` also needs DATABASE_URL (from
// .env.local). Migrations are applied by src/migrate.ts, not by drizzle-kit.
const url = process.env.DATABASE_URL;

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  ...(url ? { dbCredentials: { url } } : {}),
});
