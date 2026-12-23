// Test database helpers (vitest project "db"). Never used by the app.
import postgres from "postgres";
import { ANALYTICS_ROLE, LOCAL_ANALYTICS_PASSWORD } from "./analytics.ts";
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

/** The `sql` tool's login to a database in the local container (password set by the setup). */
export function localAnalyticsUrl(name: string): string {
  const url = new URL(localDatabaseUrl(name));
  url.username = ANALYTICS_ROLE;
  url.password = LOCAL_ANALYTICS_PASSWORD;
  return url.toString();
}

/**
 * Makes the analytics role log in with its local password. The role belongs to the whole
 * container, so every local database shares it, and the packages' test setups run at once: the
 * password is written only when the login fails, and a setup that loses the race to write it
 * checks that the winner's write works. A production role gets its password from the hosting.
 */
export async function ensureLocalAnalyticsLogin(adminUrl: string): Promise<void> {
  const name = new URL(adminUrl).pathname.slice(1);
  if (await canLogIn(localAnalyticsUrl(name))) return;
  try {
    await withAdmin(adminUrl, async (admin) => {
      // Fixed identifier and a fixed local password, not values: sql.unsafe is allowed here.
      await admin.unsafe(`alter role ${ANALYTICS_ROLE} password '${LOCAL_ANALYTICS_PASSWORD}'`);
    });
  } catch (error) {
    if (!(await canLogIn(localAnalyticsUrl(name)))) throw error;
  }
}

async function canLogIn(url: string): Promise<boolean> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await client`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await client.end();
  }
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
  await ensureLocalAnalyticsLogin(url);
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
  await ensureLocalAnalyticsLogin(url);
}

async function withAdmin(url: string, f: (admin: postgres.Sql) => Promise<void>): Promise<void> {
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await f(admin);
  } finally {
    await admin.end();
  }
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
