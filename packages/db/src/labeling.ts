import { randomUUID } from "node:crypto";
import {
  ACTIVE_MS,
  GroupId,
  LABELED_PER_GROUP,
  type LabelingStore,
  LEASE_MS,
  QUIET_MS,
  WAIT_MS,
  WINDOW_NEW,
  type Window,
} from "@ai-chat/domain";
import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type Claimed, readWindow } from "./labeling-read.ts";
import { saveLabeling } from "./labeling-save.ts";
import type * as schema from "./schema.ts";
import { chunks, messages, messageTopics } from "./schema.ts";
import { recordModelUsage } from "./usage.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const ms = (d: Date, delta: number) => new Date(d.getTime() + delta).toISOString();

// A `system` job: it picks the next group that is due, and every statement after the claim is
// scoped by the claimed window's group.
export function labelingStore(db: Db): LabelingStore {
  return {
    claimNextWindow: (now) => claimNextWindow(db, now),
    saveLabeling: (w, plan, meta, now) => saveLabeling(db, w, plan, meta, now),
    failWindow: (w, error, retryAt) => failWindow(db, w, error, retryAt),
    recordUsage: (groupId, u, now) => recordModelUsage(db, groupId, u, now),
    oldestWaiting: (now) => oldestWaiting(db, now),
  };
}

async function claimNextWindow(db: Db, now: Date): Promise<Window | undefined> {
  return db.transaction(async (tx) => {
    const claimed = (await takeOver(tx, now)) ?? (await openNew(tx, now));
    return claimed ? readWindow(tx, claimed) : undefined;
  });
}

async function failWindow(db: Db, w: Window, error: string, retryAt: Date | null): Promise<void> {
  await db
    .update(chunks)
    .set({
      status: "failed",
      lease: null,
      leaseUntil: null,
      attempts: sql`${chunks.attempts} + 1`,
      retryAt,
      error: error.slice(0, 2000),
    })
    .where(and(eq(chunks.id, w.chunkId), eq(chunks.status, "running"), eq(chunks.lease, w.lease)));
}

// D59: labeling is behind when it stands still, not while a backlog is worked through. A window
// given up after its last retry waits from its first message whatever else the group does: only
// the owner can unstick it.
async function oldestWaiting(db: Db, now: Date): Promise<Date | undefined> {
  const month = `${now.toISOString().slice(0, 7)}-01`;
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const [row] = await db.execute<{ at: string | null }>(sql`
    select min(least(
      greatest(w.first_at,
        (select max(c.labeled_at) from chunks c where c.group_id = g.id),
        (select min(q.created_at) from questions q where q.group_id = g.id
          and q.created_at > ${ms(now, -ACTIVE_MS)}::timestamptz),
        case when ${labeledInMonth(sql`g.id`, lastMonth)} >= ${LABELED_PER_GROUP}
          then ${month}::timestamptz end),
      w.given_up_at)) as at
    from groups g
    cross join lateral (
      select
        min(m.sent_at) filter (where c.retry_at is not null or c.status is distinct from 'failed')
          as first_at,
        min(m.sent_at) filter (where c.status = 'failed' and c.retry_at is null) as given_up_at
      from messages m
      left join message_topics mt on mt.message_id = m.id
      left join chunks c on c.id = mt.chunk_id
      where m.group_id = g.id and (mt.message_id is null or c.status <> 'done')) w
    where ${activeGroup(now)} and coalesce(w.first_at, w.given_up_at) is not null`);
  return row?.at ? new Date(row.at) : undefined;
}

// D7.
export const labeledInMonth = (groupId: SQL | GroupId, now: Date) =>
  sql`(select coalesce(sum(u.labeled_messages), 0) from usage u
    where u.group_id = ${groupId} and u.day >= ${`${now.toISOString().slice(0, 7)}-01`}::date
      and u.day < ${`${now.toISOString().slice(0, 7)}-01`}::date + interval '1 month')`;

// D47: a sleeping group catches up after its first question. Over the month's limit (D7) a group
// waits for the next month, its edits and retries too.
const activeGroup = (now: Date) =>
  sql`g.status = 'active' and (g.joined_at > ${ms(now, -ACTIVE_MS)}::timestamptz
    or exists (select 1 from questions q where q.group_id = g.id
      and q.created_at > ${ms(now, -ACTIVE_MS)}::timestamptz))
    and ${labeledInMonth(sql`g.id`, now)} < ${LABELED_PER_GROUP}`;

async function takeOver(tx: Tx, now: Date): Promise<Claimed | undefined> {
  const at = now.toISOString();
  const rows = await tx.execute<{ id: string; group_id: string; attempts: string }>(sql`
    select c.id, c.group_id, c.attempts from chunks c join groups g on g.id = c.group_id
    where ${activeGroup(now)} and (
      (c.status = 'running' and c.lease_until < ${at}::timestamptz)
      or (c.status = 'failed' and c.retry_at <= ${at}::timestamptz)
      or (c.status = 'done' and c.stale)
      or (c.status = 'done' and exists (
        select 1 from message_topics mt join messages m on m.id = mt.message_id
        where mt.chunk_id = c.id and m.edit_version > mt.read_version)))
    and not exists (
      select 1 from chunks r where r.group_id = c.group_id and r.status = 'running' and r.id <> c.id)
    order by c.id
    limit 1
    for update of c skip locked`);
  const row = rows[0];
  if (!row) return undefined;
  const lease = randomUUID();
  await tx
    .update(chunks)
    .set({
      status: "running",
      lease,
      leaseUntil: new Date(ms(now, LEASE_MS)),
      claimedAt: now,
      stale: false,
    })
    .where(eq(chunks.id, Number(row.id)));
  return {
    chunkId: Number(row.id),
    groupId: GroupId.parse(Number(row.group_id)),
    lease,
    attempts: Number(row.attempts),
  };
}

async function openNew(tx: Tx, now: Date): Promise<Claimed | undefined> {
  const due = await tx.execute<{ id: string }>(sql`
    select g.id from groups g
    cross join lateral (
      select count(*) as n, min(m.sent_at) as first_at from messages m
      where m.group_id = g.id
        and not exists (select 1 from message_topics mt where mt.message_id = m.id)) u
    where ${activeGroup(now)} and u.n > 0
      and not exists (select 1 from chunks c where c.group_id = g.id and c.status = 'running')
      and (g.last_message_at <= ${ms(now, -QUIET_MS)}::timestamptz
        or u.n >= ${WINDOW_NEW}
        or u.first_at <= ${ms(now, -WAIT_MS)}::timestamptz)
    order by u.first_at`);
  for (const row of due) {
    const groupId = GroupId.parse(Number(row.id));
    // Every message updates the group row, so it is never locked: the unique index on running
    // windows refuses a second claim of the same group instead.
    const [chunk] = await tx
      .insert(chunks)
      .values({
        groupId,
        status: "running",
        lease: randomUUID(),
        leaseUntil: new Date(ms(now, LEASE_MS)),
        claimedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: chunks.id, lease: chunks.lease });
    if (!chunk?.lease) continue;
    const picked = await tx
      .select({ id: messages.id })
      .from(messages)
      .leftJoin(messageTopics, eq(messageTopics.messageId, messages.id))
      .where(and(eq(messages.groupId, groupId), isNull(messageTopics.messageId)))
      .orderBy(asc(messages.sentAt), asc(messages.id))
      .limit(WINDOW_NEW);
    await tx
      .insert(messageTopics)
      .values(picked.map((m) => ({ messageId: m.id, groupId, chunkId: chunk.id })));
    return { chunkId: chunk.id, groupId, lease: chunk.lease, attempts: 0 };
  }
  return undefined;
}
