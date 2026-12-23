import {
  GroupId,
  QUESTIONS_PER_GROUP,
  QUESTIONS_PER_PERSON,
  type Question,
  type QuestionStore,
} from "@ai-chat/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { addUsage } from "./labeling.ts";
import type * as schema from "./schema.ts";
import { questions } from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;

const toQuestion = (r: typeof questions.$inferSelect): Question => ({
  id: r.id,
  groupId: GroupId.parse(r.groupId),
  tgUserId: r.tgUserId,
  tgChatId: r.tgChatId,
  msgId: r.msgId,
  text: r.text,
});

// Questions are written by the bot for the group of the verified update, and recovered across
// groups after a restart: a `system` job like labeling.
export function questionStore(db: Db): QuestionStore {
  return {
    async enqueue(q, now) {
      return db.transaction(async (tx) => {
        // One group's questions are counted one at a time, so two at once cannot both pass.
        await tx.execute(sql`select pg_advisory_xact_lock(${q.groupId})`);
        // A repeat of the same message is a duplicate even past the limit: no second notice.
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
        if (same) return { kind: "duplicate" as const };
        const month = sql`date_trunc('month', ${now.toISOString()}::timestamptz at time zone 'UTC')
          at time zone 'UTC'`;
        const [count] = await tx.execute<{ group_n: number; person_n: number }>(sql`
          select count(*)::int as group_n,
            count(*) filter (where tg_user_id = ${q.tgUserId})::int as person_n
          from questions where group_id = ${q.groupId} and created_at >= ${month}`);
        if (
          Number(count?.group_n) >= QUESTIONS_PER_GROUP ||
          Number(count?.person_n) >= QUESTIONS_PER_PERSON
        ) {
          return { kind: "over-limit" as const };
        }
        const [row] = await tx
          .insert(questions)
          .values({ ...q, status: "waiting", createdAt: now })
          .onConflictDoNothing()
          .returning();
        return row
          ? { kind: "queued" as const, question: toQuestion(row) }
          : { kind: "duplicate" as const };
      });
    },

    async start(id) {
      const rows = await db
        .update(questions)
        .set({ status: "running" })
        .where(and(eq(questions.id, id), inArray(questions.status, ["waiting", "running"])))
        .returning({ id: questions.id });
      return rows.length > 0;
    },

    async sending(id, reply) {
      await db
        .update(questions)
        .set({ status: "sending", answer: reply })
        .where(and(eq(questions.id, id), eq(questions.status, "running")));
    },

    async done(id, now) {
      await db
        .update(questions)
        .set({ status: "done", finishedAt: now })
        .where(and(eq(questions.id, id), eq(questions.status, "sending")));
    },

    async fail(id, error, now) {
      await db
        .update(questions)
        .set({ status: "failed", error: error.slice(0, 2000), finishedAt: now })
        .where(and(eq(questions.id, id), inArray(questions.status, ["running", "sending"])));
    },

    async recover(now) {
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
    },

    async recordUsage(groupId, u, now) {
      await addUsage(db, groupId, now, {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cachedTokens: u.cachedTokens,
        costUsd: u.costUsd ?? 0,
        calls: 1,
      });
    },
  };
}
