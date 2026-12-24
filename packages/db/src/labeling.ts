import { randomUUID } from "node:crypto";
import {
  ACTIVE_MS,
  type CardType,
  GroupId,
  LABELED_PER_GROUP,
  type LabelingStore,
  LEASE_MS,
  MEMORY_CARDS_PER_TOPIC,
  MEMORY_TOPICS,
  type MemoryTopic,
  MessageId,
  QUIET_MS,
  TOPIC_OPEN_MS,
  WAIT_MS,
  WINDOW_CONTEXT,
  WINDOW_NEW,
  type Window,
  type WindowMessage,
} from "@ai-chat/domain";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import {
  cards,
  chunks,
  members,
  messages,
  messageTopics,
  sections,
  topics,
  usage,
} from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const ms = (d: Date, delta: number) => new Date(d.getTime() + delta).toISOString();

// Labeling works across groups on purpose (it picks the next group that is due), so it is a
// `system` job; every statement after the claim is scoped by the claimed window's group.
export function labelingStore(db: Db): LabelingStore {
  return {
    async claimNextWindow(now) {
      return db.transaction(async (tx) => {
        const claimed = (await takeOver(tx, now)) ?? (await openNew(tx, now));
        return claimed ? readWindow(tx, claimed) : undefined;
      });
    },

    async saveLabeling(w, plan, meta, now) {
      return db.transaction(async (tx) => {
        const [chunk] = await tx
          .select({ labeledAt: chunks.labeledAt })
          .from(chunks)
          .where(
            and(
              eq(chunks.id, w.chunkId),
              eq(chunks.groupId, w.groupId),
              eq(chunks.status, "running"),
              eq(chunks.lease, w.lease),
            ),
          )
          .for("update");
        if (!chunk) return false;

        // Labeling the window again replaces what it made before, and only that. A later window
        // that closed or replaced one of those cards loses its target, so it is labeled again
        // and decides on the new cards (a card cannot be matched to its remade self reliably).
        await tx.execute(sql`
          update chunks set stale = true
          where group_id = ${w.groupId} and id in (
            select k.closed_by_chunk_id from cards k
            where k.chunk_id = ${w.chunkId} and k.closed_by_chunk_id > ${w.chunkId}
            union
            select r.chunk_id from cards k join cards r on r.id = k.replaced_by
            where k.chunk_id = ${w.chunkId} and r.chunk_id > ${w.chunkId})`);
        await tx.delete(cards).where(eq(cards.chunkId, w.chunkId));
        await tx
          .update(cards)
          .set({ taskStatus: "open", closedByChunkId: null })
          .where(and(eq(cards.groupId, w.groupId), eq(cards.closedByChunkId, w.chunkId)));
        await tx
          .update(messageTopics)
          .set({ topicId: null })
          .where(eq(messageTopics.chunkId, w.chunkId));

        const sectionIds = await upsertSections(tx, w.groupId, [
          ...new Set(plan.topics.map((t) => t.section)),
        ]);
        const sentAt = new Map(w.messages.map((m) => [m.id, m.sentAt]));
        const topicIds: number[] = [];
        for (const t of plan.topics) {
          const last = t.messageIds.reduce<Date | null>((acc, id) => {
            const at = sentAt.get(id) ?? null;
            return acc && at && acc > at ? acc : (at ?? acc);
          }, null);
          const fields = {
            embedding: null,
            embeddingModel: null,
            sectionId: sectionIds.get(t.section) as number,
            title: t.title,
            summary: t.summary,
            entities: t.entities,
            model: meta.model,
            promptVersion: meta.promptVersion,
            tsv: sql`setweight(to_tsvector('russian', ${t.title}), 'A')
              || setweight(to_tsvector('russian', ${t.summary}), 'B')
              || to_tsvector('russian', ${t.entities.join(" ")})`,
          };
          let id: number | undefined;
          if (t.existingId !== null) {
            const [row] = await tx
              .update(topics)
              .set({
                ...fields,
                ...(last && {
                  lastMessageAt: sql`greatest(${topics.lastMessageAt}, ${last.toISOString()}::timestamptz)`,
                }),
              })
              .where(and(eq(topics.id, t.existingId), eq(topics.groupId, w.groupId)))
              .returning({ id: topics.id });
            id = row?.id;
            // The topic's text changed: its vector, and its cards' (which carry its title), are
            // computed again by the embedding job.
            if (id !== undefined) {
              await tx
                .update(cards)
                .set({ embedding: null, embeddingModel: null })
                .where(and(eq(cards.topicId, id), eq(cards.groupId, w.groupId)));
            }
          }
          if (id === undefined) {
            const [row] = await tx
              .insert(topics)
              .values({ groupId: w.groupId, ...fields, lastMessageAt: last ?? now })
              .returning({ id: topics.id });
            id = row?.id as number;
          }
          topicIds.push(id);
          if (t.messageIds.length > 0) {
            await tx
              .update(messageTopics)
              .set({ topicId: id })
              .where(
                and(
                  eq(messageTopics.chunkId, w.chunkId),
                  inArray(messageTopics.messageId, t.messageIds),
                ),
              );
          }
        }

        const cardIds: number[] = [];
        for (const c of plan.cards) {
          const [row] = await tx
            .insert(cards)
            .values({
              groupId: w.groupId,
              topicId: topicIds[c.topic] as number,
              chunkId: w.chunkId,
              type: c.type,
              summary: c.summary,
              people: c.people,
              msgIds: c.messageIds,
              due: c.due,
              taskStatus: c.type === "task" ? "open" : null,
              sharpness: c.sharpness,
              model: meta.model,
              promptVersion: meta.promptVersion,
              createdAt: now,
            })
            .returning({ id: cards.id });
          cardIds.push(row?.id as number);
        }
        if (plan.closeCards.length > 0) {
          await tx
            .update(cards)
            .set({ taskStatus: "done", closedByChunkId: w.chunkId })
            .where(
              and(
                eq(cards.groupId, w.groupId),
                inArray(cards.id, plan.closeCards),
                eq(cards.taskStatus, "open"),
              ),
            );
        }
        for (const r of plan.replaceCards) {
          await tx
            .update(cards)
            .set({ replacedBy: cardIds[r.by] as number })
            // Only a card nobody replaced yet: when an earlier window is labeled again, a later
            // window's replacement of the same card stands (as a later close does above).
            .where(
              and(eq(cards.groupId, w.groupId), eq(cards.id, r.cardId), isNull(cards.replacedBy)),
            );
        }

        // A topic whose every message moved to another topic is gone, with its cards.
        await tx.execute(sql`
          delete from topics t where t.group_id = ${w.groupId}
            and not exists (select 1 from message_topics mt where mt.topic_id = t.id)`);

        await tx
          .update(chunks)
          .set({
            status: "done",
            lease: null,
            leaseUntil: null,
            labeledAt: now,
            attempts: 0,
            retryAt: null,
            error: null,
          })
          .where(eq(chunks.id, w.chunkId));
        if (chunk.labeledAt === null) {
          const labeled = w.messages.filter((m) => !m.isContext).length;
          await addUsage(tx, w.groupId, now, { labeledMessages: labeled });
        }
        return true;
      });
    },

    async failWindow(w, error, retryAt) {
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
        .where(
          and(eq(chunks.id, w.chunkId), eq(chunks.status, "running"), eq(chunks.lease, w.lease)),
        );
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

    async oldestWaiting(now) {
      // Labeling is behind when it stands still, not when a backlog is being worked through: per
      // group, work waits from the later of its oldest waiting message (untaken, or in a window
      // not done) and the group's last progress: a saved window, the question that woke it
      // (D47), or the 1st after last month's limit (D7). A window given up after its last retry
      // waits from its first message whatever else the group does: only the owner can unstick it.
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
    },
  };
}

type Claimed = { chunkId: number; groupId: GroupId; lease: string; attempts: number };

/** Messages labeled in the group in the calendar month (UTC) of `now`, from `usage` (D7). */
export const labeledInMonth = (groupId: SQL | GroupId, now: Date) =>
  sql`(select coalesce(sum(u.labeled_messages), 0) from usage u
    where u.group_id = ${groupId} and u.day >= ${`${now.toISOString().slice(0, 7)}-01`}::date
      and u.day < ${`${now.toISOString().slice(0, 7)}-01`}::date + interval '1 month')`;

// D47: a group is labeled while the bot joined less than 14 days ago or someone asked it a
// question in the last 14 days; a sleeping group catches up after its first question. A group over
// the month's labeling limit (D7) waits for the next month, its edits and retries too.
const activeGroup = (now: Date) =>
  sql`g.status = 'active' and (g.joined_at > ${ms(now, -ACTIVE_MS)}::timestamptz
    or exists (select 1 from questions q where q.group_id = g.id
      and q.created_at > ${ms(now, -ACTIVE_MS)}::timestamptz))
    and ${labeledInMonth(sql`g.id`, now)} < ${LABELED_PER_GROUP}`;

/**
 * An earlier window to run again, first found wins: its lease ran out (the process stopped
 * mid-call), it failed and its retry time came, or a message in it was edited after it was read.
 */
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

/**
 * A new window of the oldest messages no window has taken yet, in a group that is due (D47): its
 * conversation is quiet, or 50 messages wait, or the first of them waited 30 minutes.
 */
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
    // The group row is never locked (every message updates it); the unique index on running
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

async function readWindow(tx: Tx, c: Claimed): Promise<Window> {
  const author = sql<string>`coalesce(
    nullif(trim(${members.firstName} || ' ' || coalesce(${members.lastName}, '')), ''),
    ${messages.senderChatTitle}, '?')`;
  const fields = {
    id: messages.id,
    tgChatId: messages.tgChatId,
    msgId: messages.msgId,
    sentAt: messages.sentAt,
    authorId: messages.tgUserId,
    authorName: author,
    text: messages.text,
    replyToMsgId: messages.replyToMsgId,
    threadId: messages.threadId,
    editVersion: messages.editVersion,
  };
  const byAuthor = and(
    eq(members.groupId, messages.groupId),
    eq(members.tgUserId, messages.tgUserId),
  );
  const own = await tx
    .select(fields)
    .from(messageTopics)
    .innerJoin(messages, eq(messages.id, messageTopics.messageId))
    .leftJoin(members, byAuthor)
    .where(and(eq(messageTopics.chunkId, c.chunkId), eq(messageTopics.groupId, c.groupId)))
    .orderBy(asc(messages.sentAt), asc(messages.id));
  const first = own[0];
  if (!first) throw new Error(`window ${c.chunkId} has no messages`);
  // The versions come from the same read as the texts: an edit stored after it raises the
  // message's version above what is recorded here, and the window is labeled again.
  for (const m of own) {
    await tx
      .update(messageTopics)
      .set({ readVersion: m.editVersion })
      .where(and(eq(messageTopics.messageId, m.id), eq(messageTopics.chunkId, c.chunkId)));
  }
  const context = (
    await tx
      .select(fields)
      .from(messages)
      .leftJoin(members, byAuthor)
      .where(
        and(
          eq(messages.groupId, c.groupId),
          sql`(${messages.sentAt}, ${messages.id}) < (${first.sentAt.toISOString()}::timestamptz, ${first.id})`,
        ),
      )
      .orderBy(desc(messages.sentAt), desc(messages.id))
      .limit(WINDOW_CONTEXT)
  ).reverse();

  const rows = [
    ...context.map((m) => ({ m, isContext: true })),
    ...own.map((m) => ({ m, isContext: false })),
  ];
  const idByTg = new Map(rows.map(({ m }) => [`${m.tgChatId}:${m.msgId}`, m.id]));
  const windowMessages: WindowMessage[] = rows.map(({ m, isContext }) => ({
    id: MessageId.parse(m.id),
    isContext,
    sentAt: m.sentAt,
    authorId: m.authorId,
    authorName: m.authorName,
    text: m.text,
    replyTo:
      m.replyToMsgId === null
        ? null
        : ((idByTg.get(`${m.tgChatId}:${m.replyToMsgId}`) as MessageId | undefined) ?? null),
    threadId: m.threadId,
  }));

  // The memory is what was open when the window's last message was written (D48), counted
  // without the window's own messages: labeling a window again sees what its first run saw, not
  // topics that began after it.
  const last = own.at(-1) ?? first;
  const open = await tx.execute<{
    id: string;
    title: string;
    summary: string;
    section: string;
    last_at: Date;
  }>(sql`
    select t.id, t.title, t.summary, s.name as section, x.last_at
    from topics t
    join sections s on s.id = t.section_id
    cross join lateral (
      select max(m.sent_at) as last_at
      from message_topics mt join messages m on m.id = mt.message_id
      where mt.topic_id = t.id and mt.chunk_id <> ${c.chunkId}
        and (m.sent_at, m.id) <= (${last.sentAt.toISOString()}::timestamptz, ${last.id})) x
    where t.group_id = ${c.groupId}
      and x.last_at >= ${ms(first.sentAt, -TOPIC_OPEN_MS)}::timestamptz
    order by x.last_at desc
    limit ${MEMORY_TOPICS}`);
  const memory: MemoryTopic[] = [];
  for (const row of open) {
    const t = {
      id: Number(row.id),
      title: row.title,
      summary: row.summary,
      section: row.section,
      lastMessageAt: new Date(row.last_at),
    };
    // The cards as they stood before this window: made by earlier windows, and not yet closed
    // or replaced by this window or a later one. Its own first run did those; it decides again.
    const before = await tx.execute<{
      id: string;
      type: CardType;
      summary: string;
      status: "open" | "done" | null;
    }>(sql`
      select k.id, k.type, k.summary,
        case when k.closed_by_chunk_id >= ${c.chunkId} then 'open' else k.task_status end as status
      from cards k
      left join cards r on r.id = k.replaced_by
      where k.topic_id = ${t.id} and k.group_id = ${c.groupId} and k.chunk_id < ${c.chunkId}
        and (r.id is null or r.chunk_id >= ${c.chunkId})
      order by k.created_at desc, k.id desc
      limit ${MEMORY_CARDS_PER_TOPIC}`);
    memory.push({
      ...t,
      cards: [...before].map((x) => ({ ...x, id: Number(x.id) })),
    });
  }

  const names = await tx
    .select({ name: sections.name })
    .from(sections)
    .where(eq(sections.groupId, c.groupId))
    .orderBy(asc(sections.name))
    .limit(50);
  return {
    groupId: c.groupId,
    chunkId: c.chunkId,
    lease: c.lease,
    attempts: c.attempts,
    messages: windowMessages,
    memory,
    sections: names.map((s) => s.name),
  };
}

async function upsertSections(tx: Tx, groupId: GroupId, names: string[]) {
  if (names.length > 0) {
    await tx
      .insert(sections)
      .values(names.map((name) => ({ groupId, name })))
      .onConflictDoNothing();
  }
  const rows = await tx
    .select({ id: sections.id, name: sections.name })
    .from(sections)
    .where(and(eq(sections.groupId, groupId), inArray(sections.name, names)));
  return new Map(rows.map((r) => [r.name, r.id]));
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
