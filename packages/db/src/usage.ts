import type { GroupId, ModelUsage } from "@ai-chat/domain";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import { usage } from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function recordModelUsage(
  db: Db,
  groupId: GroupId,
  u: ModelUsage,
  now: Date,
): Promise<void> {
  await addUsage(db, groupId, now, {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cachedTokens: u.cachedTokens,
    costUsd: u.costUsd ?? 0,
    calls: 1,
  });
}

export async function addUsage(
  db: Db | Tx,
  groupId: GroupId,
  now: Date,
  add: Partial<
    Record<
      "inputTokens" | "outputTokens" | "cachedTokens" | "costUsd" | "calls" | "labeledMessages",
      number
    >
  >,
) {
  const day = now.toISOString().slice(0, 10);
  const set = Object.fromEntries(
    Object.entries(add).map(([k, v]) => {
      const col = usage[k as keyof typeof add];
      return [k, sql`${col} + ${v}`];
    }),
  );
  await db
    .insert(usage)
    .values({ groupId, day, ...add })
    .onConflictDoUpdate({ target: [usage.groupId, usage.day], set });
}
