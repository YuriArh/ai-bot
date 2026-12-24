import type {
  AnsweringStore,
  EmbeddingStore,
  GroupChat,
  GroupStore,
  IncomingMessage,
  IngestStore,
  LabelingStore,
  Person,
  QuestionStore,
  StoredGroup,
} from "@ai-chat/domain";
import { GroupId, type TgChatId } from "@ai-chat/domain";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export { createAnalytics } from "./analytics.ts";

import { answeringStore } from "./answering.ts";
import { embeddingStore } from "./embedding.ts";
import { labelingStore } from "./labeling.ts";
import { questionStore } from "./questions.ts";
import * as schema from "./schema.ts";
import { groups, members, messages } from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface SystemStore extends IngestStore {
  /** True only for the first caller, so the notice is sent once. */
  claimWelcome(id: GroupId, now: Date): Promise<boolean>;
  purgeRemovedBefore(cutoff: Date): Promise<number>;
  /**
   * D59: keeps messages a card cites or a running window holds; then deletes the topics and
   * windows left with no message and no card.
   */
  deleteExpiredMessages(
    cutoff: Date,
  ): Promise<{ messages: number; topics: number; questions: number }>;
}

export type Database = {
  forGroup(groupId: GroupId): GroupStore & AnsweringStore;
  system: SystemStore;
  labeling: LabelingStore;
  embedding: EmbeddingStore;
  questions: QuestionStore;
  close(): Promise<void>;
};

export function createDb(databaseUrl: string): Database {
  const client = postgres(databaseUrl, { max: 10, onnotice: () => {} });
  const db = drizzle({ client, schema });
  const forGroup = (groupId: GroupId) => ({
    ...groupStore(db, groupId),
    ...answeringStore(db, groupId),
  });
  return {
    forGroup,
    system: systemStore(db, forGroup),
    labeling: labelingStore(db),
    embedding: embeddingStore(db),
    questions: questionStore(db),
    close: () => client.end(),
  };
}

function groupStore(db: Db, groupId: GroupId): GroupStore {
  return {
    rename: (title) => rename(db, groupId, title),
    upsertMember: (p, seenAt) => upsertMember(db, groupId, p, seenAt),
    saveMessage: (m) => saveMessage(db, groupId, m),
    applyEdit: (m, opts) => applyEdit(db, groupId, m, opts),
  };
}

async function rename(db: Db, groupId: GroupId, title: string): Promise<void> {
  await db.update(groups).set({ title }).where(eq(groups.id, groupId));
}

async function upsertMember(db: Db, groupId: GroupId, p: Person, seenAt: Date): Promise<void> {
  await db
    .insert(members)
    .values({ groupId, ...memberFields(p), lastSeenAt: seenAt })
    .onConflictDoUpdate({
      target: [members.groupId, members.tgUserId],
      set: {
        ...memberFields(p),
        lastSeenAt: sql`greatest(${members.lastSeenAt}, ${seenAt.toISOString()}::timestamptz)`,
      },
    });
}

async function saveMessage(db: Db, groupId: GroupId, m: IncomingMessage): Promise<boolean> {
  return db.transaction(async (tx) => {
    const made = await tx
      .insert(messages)
      .values(messageRow(groupId, m))
      .onConflictDoNothing()
      .returning({ id: messages.id });
    await touch(tx, groupId, m.sentAt);
    return made.length > 0;
  });
}

async function applyEdit(
  db: Db,
  groupId: GroupId,
  m: IncomingMessage,
  { insertIfMissing }: { insertIfMissing: boolean },
): Promise<boolean> {
  const set = { text: m.text, editedAt: m.editedAt, editVersion: sql`${messages.editVersion} + 1` };
  if (insertIfMissing) {
    await db
      .insert(messages)
      .values(messageRow(groupId, m))
      .onConflictDoUpdate({ target: [messages.groupId, messages.tgChatId, messages.msgId], set });
    return true;
  }
  const rows = await db
    .update(messages)
    .set(set)
    .where(
      and(
        eq(messages.groupId, groupId),
        eq(messages.tgChatId, m.chatId),
        eq(messages.msgId, m.msgId),
      ),
    )
    .returning({ id: messages.id });
  return rows.length > 0;
}

function systemStore(db: Db, forGroup: (id: GroupId) => GroupStore): SystemStore {
  return {
    group: forGroup,
    findGroup: (chatId) => findGroup(db, chatId),
    createGroup: (chat, addedBy, at) => createGroup(db, chat, addedBy, at),
    restoreGroup: (id, chat, at) => restoreGroup(db, id, chat, at),
    replaceExpiredGroup: (id, chat, addedBy, at) => replaceExpiredGroup(db, id, chat, addedBy, at),
    markRemoved: (id, at) => markRemoved(db, id, at),
    migrateChat: (from, to) => migrateChat(db, from, to),
    claimWelcome: (id, now) => claimWelcome(db, id, now),
    purgeRemovedBefore: (cutoff) => purgeRemovedBefore(db, cutoff),
    deleteExpiredMessages: (cutoff) => deleteExpiredMessages(db, cutoff),
  };
}

async function findGroup(db: Db, chatId: TgChatId): Promise<StoredGroup | undefined> {
  const [row] = await db
    .select({
      id: groups.id,
      status: groups.status,
      removedAt: groups.removedAt,
      joinedAt: groups.joinedAt,
    })
    .from(groups)
    .where(eq(groups.tgChatId, chatId));
  return row ? toStoredGroup(row) : undefined;
}

async function createGroup(db: Db, chat: GroupChat, addedBy: Person, at: Date): Promise<GroupId> {
  const [row] = await db
    .insert(groups)
    .values(newGroup(chat, addedBy, at))
    .onConflictDoNothing({ target: groups.tgChatId })
    .returning({ id: groups.id });
  if (row) return GroupId.parse(row.id);
  // Another delivery of the same update created it a moment ago.
  const existing = await findGroup(db, chat.chatId);
  if (!existing) throw new Error("group insert conflicted but the group is missing");
  return existing.id;
}

async function restoreGroup(db: Db, id: GroupId, chat: GroupChat, at: Date): Promise<void> {
  await db
    .update(groups)
    .set({ ...chatFields(chat), status: "active", removedAt: null, welcomedAt: null, joinedAt: at })
    .where(eq(groups.id, id));
}

async function replaceExpiredGroup(
  db: Db,
  id: GroupId,
  chat: GroupChat,
  addedBy: Person,
  at: Date,
): Promise<GroupId> {
  return db.transaction(async (tx) => {
    await tx.delete(groups).where(eq(groups.id, id));
    const [row] = await tx
      .insert(groups)
      .values(newGroup(chat, addedBy, at))
      .returning({ id: groups.id });
    if (!row) throw new Error("insert returned no row");
    return GroupId.parse(row.id);
  });
}

async function markRemoved(db: Db, id: GroupId, at: Date): Promise<void> {
  await db
    .update(groups)
    .set({ status: "removed", removedAt: at })
    .where(and(eq(groups.id, id), eq(groups.status, "active")));
}

async function migrateChat(db: Db, fromChatId: TgChatId, toChatId: TgChatId): Promise<void> {
  await db.transaction(async (tx) => {
    const old = await lockGroup(tx, fromChatId);
    if (!old) return;
    const made = await lockGroup(tx, toChatId);
    // The old chat may have been left before the migration reached us while the bot is active in
    // the new one: the merged group follows the new chat.
    const reactivate =
      made?.status === "active" ? { status: "active" as const, removedAt: null } : {};
    // Telegram can report the bot added to the supergroup before the migration, so that row may
    // already have had its notice.
    const welcomed = made?.welcomedAt && !old.welcomedAt ? { welcomedAt: made.welcomedAt } : {};
    if (made) await foldInto(tx, old.id, made);
    await tx
      .update(groups)
      .set({
        tgChatId: toChatId,
        previousTgChatId: fromChatId,
        type: "supergroup",
        ...reactivate,
        ...welcomed,
      })
      .where(eq(groups.id, old.id));
  });
}

async function foldInto(tx: Tx, groupId: GroupId, made: LockedGroup): Promise<void> {
  await tx.update(messages).set({ groupId }).where(eq(messages.groupId, made.id));
  await tx.execute(sql`
    insert into members (group_id, tg_user_id, first_name, last_name, username, is_bot, last_seen_at)
    select ${groupId}, tg_user_id, first_name, last_name, username, is_bot, last_seen_at
    from members where group_id = ${made.id}
    on conflict (group_id, tg_user_id) do update
      set last_seen_at = greatest(members.last_seen_at, excluded.last_seen_at)`);
  await tx.delete(groups).where(eq(groups.id, made.id));
  // Labeling waits for quiet by the group's last activity, and the moved messages are part of it.
  if (made.lastMessageAt) await touch(tx, groupId, made.lastMessageAt);
}

async function claimWelcome(db: Db, id: GroupId, now: Date): Promise<boolean> {
  const rows = await db
    .update(groups)
    .set({ welcomedAt: now })
    .where(and(eq(groups.id, id), eq(groups.status, "active"), isNull(groups.welcomedAt)))
    .returning({ id: groups.id });
  return rows.length === 1;
}

async function purgeRemovedBefore(db: Db, cutoff: Date): Promise<number> {
  const rows = await db
    .delete(groups)
    .where(and(eq(groups.status, "removed"), lte(groups.removedAt, cutoff)))
    .returning({ id: groups.id });
  return rows.length;
}

async function deleteExpiredMessages(db: Db, cutoff: Date) {
  const at = cutoff.toISOString();
  return db.transaction(async (tx) => {
    const gone = await tx.execute(sql`
      delete from messages m where m.sent_at < ${at}::timestamptz
        and not exists (select 1 from cards c
          where c.group_id = m.group_id and m.id = any(c.msg_ids))
        and not exists (select 1 from message_topics mt join chunks k on k.id = mt.chunk_id
          where mt.message_id = m.id and k.status = 'running')`);
    // A card may cite only messages that sit in other topics, so a topic with cards stays.
    const empty = await tx.execute(sql`
      delete from topics t
      where not exists (select 1 from message_topics mt where mt.topic_id = t.id)
        and not exists (select 1 from cards c where c.topic_id = t.id)`);
    // A window with no messages would be claimed again and fail on every tick.
    await tx.execute(sql`
      delete from chunks c where c.status <> 'running'
        and not exists (select 1 from message_topics mt where mt.chunk_id = c.id)
        and not exists (select 1 from cards k where k.chunk_id = c.id)`);
    const asked = await tx.execute(
      sql`delete from questions where created_at < ${at}::timestamptz`,
    );
    return { messages: gone.count, topics: empty.count, questions: asked.count };
  });
}

type LockedGroup = {
  id: GroupId;
  status: "active" | "removed";
  welcomedAt: Date | null;
  lastMessageAt: Date | null;
};

async function lockGroup(tx: Tx, chatId: TgChatId): Promise<LockedGroup | undefined> {
  const [row] = await tx
    .select({
      id: groups.id,
      status: groups.status,
      welcomedAt: groups.welcomedAt,
      lastMessageAt: groups.lastMessageAt,
    })
    .from(groups)
    .where(eq(groups.tgChatId, chatId))
    .for("update");
  return row ? { ...row, id: GroupId.parse(row.id) } : undefined;
}

async function touch(tx: Tx, groupId: GroupId, at: Date) {
  await tx
    .update(groups)
    .set({
      lastMessageAt: sql`greatest(${groups.lastMessageAt}, ${at.toISOString()}::timestamptz)`,
    })
    .where(eq(groups.id, groupId));
}

function toStoredGroup(row: {
  id: number;
  status: "active" | "removed";
  removedAt: Date | null;
  joinedAt: Date;
}): StoredGroup {
  const state =
    row.status === "removed" && row.removedAt
      ? { status: "removed" as const, removedAt: row.removedAt }
      : { status: "active" as const };
  return { id: GroupId.parse(row.id), state, joinedAt: row.joinedAt };
}

function chatFields(chat: GroupChat) {
  return { title: chat.title, type: chat.type, isForum: chat.isForum };
}

function newGroup(chat: GroupChat, addedBy: Person, at: Date) {
  return {
    ...chatFields(chat),
    tgChatId: chat.chatId,
    addedByTgUserId: addedBy.tgUserId,
    status: "active" as const,
    joinedAt: at,
  };
}

function memberFields(p: Person) {
  return {
    tgUserId: p.tgUserId,
    firstName: p.firstName,
    lastName: p.lastName,
    username: p.username,
    isBot: p.isBot,
  };
}

function messageRow(groupId: GroupId, m: IncomingMessage) {
  const author =
    m.author.kind === "user"
      ? { tgUserId: m.author.user.tgUserId, senderChatId: null, senderChatTitle: null }
      : { tgUserId: null, senderChatId: m.author.senderChatId, senderChatTitle: m.author.title };
  return {
    groupId,
    tgChatId: m.chatId,
    msgId: m.msgId,
    ...author,
    sentAt: m.sentAt,
    editedAt: m.editedAt,
    text: m.text,
    replyToMsgId: m.replyToMsgId,
    threadId: m.threadId,
    isTopicMessage: m.isTopicMessage,
    isAutomaticForward: m.isAutomaticForward,
  };
}
