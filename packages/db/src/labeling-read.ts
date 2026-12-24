import {
  type CardType,
  type GroupId,
  MEMORY_CARDS_PER_TOPIC,
  MEMORY_TOPICS,
  type MemoryTopic,
  MessageId,
  TOPIC_OPEN_MS,
  WINDOW_CONTEXT,
  type Window,
  type WindowMessage,
} from "@ai-chat/domain";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import { members, messages, messageTopics, sections } from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type Claimed = { chunkId: number; groupId: GroupId; lease: string; attempts: number };

const ms = (d: Date, delta: number) => new Date(d.getTime() + delta).toISOString();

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

type Row = Awaited<ReturnType<typeof ownMessages>>[number];

export async function readWindow(tx: Tx, c: Claimed): Promise<Window> {
  const own = await ownMessages(tx, c);
  const first = own[0];
  const last = own.at(-1);
  if (!first || !last) throw new Error(`window ${c.chunkId} has no messages`);
  const context = await contextBefore(tx, c.groupId, first);
  return {
    groupId: c.groupId,
    chunkId: c.chunkId,
    lease: c.lease,
    attempts: c.attempts,
    messages: windowMessages(context, own),
    memory: await openTopics(tx, c, first, last),
    sections: await sectionNames(tx, c.groupId),
  };
}

// The versions come from the same read as the texts: an edit stored after it raises the message's
// version above the recorded one, and the window is labeled again.
async function ownMessages(tx: Tx, c: Claimed) {
  const own = await tx
    .select(fields)
    .from(messageTopics)
    .innerJoin(messages, eq(messages.id, messageTopics.messageId))
    .leftJoin(members, byAuthor)
    .where(and(eq(messageTopics.chunkId, c.chunkId), eq(messageTopics.groupId, c.groupId)))
    .orderBy(asc(messages.sentAt), asc(messages.id));
  for (const m of own) {
    await tx
      .update(messageTopics)
      .set({ readVersion: m.editVersion })
      .where(and(eq(messageTopics.messageId, m.id), eq(messageTopics.chunkId, c.chunkId)));
  }
  return own;
}

async function contextBefore(tx: Tx, groupId: GroupId, first: Row): Promise<Row[]> {
  const rows = await tx
    .select(fields)
    .from(messages)
    .leftJoin(members, byAuthor)
    .where(
      and(
        eq(messages.groupId, groupId),
        sql`(${messages.sentAt}, ${messages.id}) < (${first.sentAt.toISOString()}::timestamptz, ${first.id})`,
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(WINDOW_CONTEXT);
  return rows.reverse();
}

function windowMessages(context: Row[], own: Row[]): WindowMessage[] {
  const rows = [
    ...context.map((m) => ({ m, isContext: true })),
    ...own.map((m) => ({ m, isContext: false })),
  ];
  const idByTg = new Map(rows.map(({ m }) => [`${m.tgChatId}:${m.msgId}`, m.id]));
  return rows.map(({ m, isContext }) => ({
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
}

// D48: what was open when the window's last message was written, without the window's own
// messages, so labeling a window again sees what its first run saw.
async function openTopics(tx: Tx, c: Claimed, first: Row, last: Row): Promise<MemoryTopic[]> {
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
    const id = Number(row.id);
    memory.push({
      id,
      title: row.title,
      summary: row.summary,
      section: row.section,
      lastMessageAt: new Date(row.last_at),
      cards: await cardsBefore(tx, c, id),
    });
  }
  return memory;
}

// As they stood before this window: made by earlier windows, and not yet closed or replaced by
// this window or a later one. Its own first run did those; it decides again.
async function cardsBefore(tx: Tx, c: Claimed, topicId: number) {
  const rows = await tx.execute<{
    id: string;
    type: CardType;
    summary: string;
    status: "open" | "done" | null;
  }>(sql`
    select k.id, k.type, k.summary,
      case when k.closed_by_chunk_id >= ${c.chunkId} then 'open' else k.task_status end as status
    from cards k
    left join cards r on r.id = k.replaced_by
    where k.topic_id = ${topicId} and k.group_id = ${c.groupId} and k.chunk_id < ${c.chunkId}
      and (r.id is null or r.chunk_id >= ${c.chunkId})
    order by k.created_at desc, k.id desc
    limit ${MEMORY_CARDS_PER_TOPIC}`);
  return [...rows].map((x) => ({ ...x, id: Number(x.id) }));
}

async function sectionNames(tx: Tx, groupId: GroupId): Promise<string[]> {
  const names = await tx
    .select({ name: sections.name })
    .from(sections)
    .where(eq(sections.groupId, groupId))
    .orderBy(asc(sections.name))
    .limit(50);
  return names.map((s) => s.name);
}
