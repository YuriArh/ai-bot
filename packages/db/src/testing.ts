// Test database helpers (vitest project "db"). Never used by the app.
import postgres from "postgres";
import { createDb, type Database } from "./index.ts";
import { runMigrations } from "./migrate.ts";

/** A database in the local container; anything not local and not *_test is refused. */
export function testDatabaseUrl(name = "ai_chat_test"): string {
  if (!name.endsWith("_test")) throw new Error("a test database must be named *_test");
  return localDatabaseUrl(name);
}

/** A database in the local container (`compose.yaml`), never a remote one. */
export function localDatabaseUrl(name: string): string {
  const url = `postgresql://postgres:postgres@127.0.0.1:54322/${name}`;
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
    throw new Error("only the local container may be recreated");
  }
  return url;
}

/** vitest globalSetup of this package. Each package uses its own database. */
export default function setup(): Promise<void> {
  return setupTestDatabase("ai_chat_test");
}

/** Recreates a test database and applies every migration. */
export function setupTestDatabase(name: string): Promise<void> {
  return recreateLocalDatabase(testDatabaseUrl(name));
}

/** Drops and creates a database in the local container, then applies every migration. */
export async function recreateLocalDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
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

/** Creates a local database if it is missing and brings it to the latest migration; keeps data. */
export async function ensureLocalDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  const admin = postgres(url.replace(/\/[^/?]+(\?|$)/, "/postgres$1"), {
    max: 1,
    onnotice: () => {},
  });
  try {
    const [found] = await admin`select 1 from pg_database where datname = ${name}`;
    // Fixed identifier, not a value: sql.unsafe is allowed here (db/AGENTS.md).
    if (!found) await admin.unsafe(`create database "${name}"`);
  } catch (cause) {
    throw new Error("Cannot reach the local Postgres: run `pnpm db:start`", { cause });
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
