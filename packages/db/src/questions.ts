import {
  GroupId,
  QUESTIONS_PER_GROUP,
  QUESTIONS_PER_PERSON,
  type Question,
  type QuestionStore,
} from "@ai-chat/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import { questions } from "./schema.ts";
import { recordModelUsage } from "./usage.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const toQuestion = (r: typeof questions.$inferSelect): Question => ({
  id: r.id,
  groupId: GroupId.parse(r.groupId),
  tgUserId: r.tgUserId,
  tgChatId: r.tgChatId,
  msgId: r.msgId,
  text: r.text,
});

type NewQuestion = Parameters<QuestionStore["enqueue"]>[0];

// A `system` job like labeling: questions are written for the group of the verified update and
// recovered across groups after a restart.
export function questionStore(db: Db): QuestionStore {
  return {
    enqueue: (q, now) => db.transaction((tx) => enqueue(tx, q, now)),
    start: (id) => start(db, id),
    sending: (id, reply) => sending(db, id, reply),
    done: (id, now) => done(db, id, now),
    fail: (id, error, now) => fail(db, id, error, now),
    recover: (now) => recover(db, now),
    recordUsage: (groupId, u, now) => recordModelUsage(db, groupId, u, now),
  };
}

async function enqueue(tx: Tx, q: NewQuestion, now: Date) {
  // One group's questions are counted one at a time, so two at once cannot both pass.
  await tx.execute(sql`select pg_advisory_xact_lock(${q.groupId})`);
  // A repeat of the same message is a duplicate even past the limit: no second notice.
  if (await isRepeat(tx, q)) return { kind: "duplicate" as const };
  if (await isOverLimit(tx, q, now)) return { kind: "over-limit" as const };
  const [row] = await tx
    .insert(questions)
    .values({ ...q, status: "waiting", createdAt: now })
    .onConflictDoNothing()
    .returning();
  return row
    ? { kind: "queued" as const, question: toQuestion(row) }
    : { kind: "duplicate" as const };
}

async function isRepeat(tx: Tx, q: NewQuestion): Promise<boolean> {
  const [same] = await tx
    .select({ id: questions.id })
    .from(questions)
    .where(
      and(
        eq(questions.groupId, q.groupId),
        eq(questions.tgChatId, q.tgChatId),
        eq(questions.msgId, q.msgId),
      ),
    );
  return same !== undefined;
}

async function isOverLimit(tx: Tx, q: NewQuestion, now: Date): Promise<boolean> {
  const month = sql`date_trunc('month', ${now.toISOString()}::timestamptz at time zone 'UTC')
    at time zone 'UTC'`;
  const [count] = await tx.execute<{ group_n: number; person_n: number }>(sql`
    select count(*)::int as group_n,
      count(*) filter (where tg_user_id = ${q.tgUserId})::int as person_n
    from questions where group_id = ${q.groupId} and created_at >= ${month}`);
  return (
    Number(count?.group_n) >= QUESTIONS_PER_GROUP || Number(count?.person_n) >= QUESTIONS_PER_PERSON
  );
}

async function start(db: Db, id: number): Promise<boolean> {
  const rows = await db
    .update(questions)
    .set({ status: "running" })
    .where(and(eq(questions.id, id), inArray(questions.status, ["waiting", "running"])))
    .returning({ id: questions.id });
  return rows.length > 0;
}

async function sending(db: Db, id: number, reply: string): Promise<void> {
  await db
    .update(questions)
    .set({ status: "sending", answer: reply })
    .where(and(eq(questions.id, id), eq(questions.status, "running")));
}

async function done(db: Db, id: number, now: Date): Promise<void> {
  await db
    .update(questions)
    .set({ status: "done", finishedAt: now })
    .where(and(eq(questions.id, id), eq(questions.status, "sending")));
}

async function fail(db: Db, id: number, error: string, now: Date): Promise<void> {
  await db
    .update(questions)
    .set({ status: "failed", error: error.slice(0, 2000), finishedAt: now })
    .where(and(eq(questions.id, id), inArray(questions.status, ["running", "sending"])));
}

async function recover(db: Db, now: Date): Promise<Question[]> {
  await db
    .update(questions)
    .set({ status: "failed", error: "restarted while sending", finishedAt: now })
    .where(eq(questions.status, "sending"));
  const rows = await db
    .select()
    .from(questions)
    .where(inArray(questions.status, ["waiting", "running"]))
    .orderBy(questions.createdAt, questions.id);
  return rows.map(toQuestion);
}
