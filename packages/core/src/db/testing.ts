// Test database helpers (vitest project "db"). Never used by the app.
import postgres from "postgres";
import { createDb, type Database } from "./index.ts";
import { runMigrations } from "./migrate.ts";

/** A database in the local container; anything not local and not *_test is refused. */
export function testDatabaseUrl(name = "ai_chat_test"): string {
  const url = `postgresql://postgres:postgres@127.0.0.1:54322/${name}`;
  const u = new URL(url);
  if (!["127.0.0.1", "localhost"].includes(u.hostname) || !u.pathname.endsWith("_test")) {
    throw new Error("a test database must be local and named *_test");
  }
  return url;
}

/** vitest globalSetup of this package. Each package uses its own database. */
export default function setup(): Promise<void> {
  return setupTestDatabase("ai_chat_test");
}

/** Recreates a test database and applies every migration. */
export async function setupTestDatabase(name: string): Promise<void> {
  const url = testDatabaseUrl(name);
  const admin = postgres(url.replace(/\/[^/?]+(\?|$)/, "/postgres$1"), {
    max: 1,
    onnotice: () => {},
  });
  try {
    // Fixed identifier, not a value: sql.unsafe is allowed here (db/AGENTS.md).
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    await admin.unsafe(`create database "${name}"`);
  } catch (cause) {
    throw new Error("Cannot reach the local Postgres for tests: run `pnpm db:start`", { cause });
  } finally {
    await admin.end();
  }
  await runMigrations(url);
}

/** A connection to the test database plus a way to empty it between tests. */
export function openTestDb(
  name = "ai_chat_test",
): Database & { sql: postgres.Sql; reset(): Promise<void> } {
  const url = testDatabaseUrl(name);
  const db = createDb(url);
  const raw = postgres(url, { max: 1, onnotice: () => {} });
  return {
    ...db,
    sql: raw,
    async reset() {
      await raw`truncate groups, members, messages restart identity cascade`;
    },
    async close() {
      await Promise.all([db.close(), raw.end()]);
    },
  };
}
