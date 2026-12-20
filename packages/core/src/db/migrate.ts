import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const migrationsFolder = fileURLToPath(new URL("../../../../db/migrations", import.meta.url));

/**
 * Applies pending migrations from db/migrations in one transaction. The timeouts live on the
 * connection, so a migration waiting on a lock fails fast instead of blocking the bot (D38).
 */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const client = postgres(databaseUrl, {
    max: 1,
    onnotice: () => {},
    connection: { lock_timeout: 5_000, statement_timeout: 60_000 }, // milliseconds
  });
  try {
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.end();
  }
}
