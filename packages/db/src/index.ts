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

/** Jobs that work across groups on purpose: the group lifecycle and retention. */
export interface SystemStore extends IngestStore {
  /** Marks the notice as sent; true only for the first caller, so it is sent once. */
  claimWelcome(id: GroupId, now: Date): Promise<boolean>;
  /** Deletes removed groups (with their members and messages) removed at or before `cutoff`. */
  purgeRemovedBefore(cutoff: Date): Promise<number>;
  /**
   * Retention (D8, D31 Р2): deletes messages sent before `cutoff` that no card of their group
   * cites and no window is labeling right now, then the topics and windows left with no message and no card, and questions asked
   * before `cutoff`.
   */
  deleteExpiredMessages(
    cutoff: Date,
  ): Promise<{ messages: number; topics: number; questions: number }>;
}

export type Database = {
  /** The only way to reach one group's records. */
  forGroup(groupId: GroupId): GroupStore & AnsweringStore;
  system: SystemStore;
  /** The labeling job: claims windows across groups, then works inside the claimed group. */
  labeling: LabelingStore;
  /** Vectors of topics and cards: picks the next group with rows to embed, then works inside it. */
  embedding: EmbeddingStore;
  /** Questions to the bot: written per group, recovered across groups after a restart. */
  questions: QuestionStore;
  close(): Promise<void>;
};

/** Connects to Postgres. The driver and the query builder never leave this module. */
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
    async rename(title) {
      await db.update(groups).set({ title }).where(eq(groups.id, groupId));
    },

    async upsertMember(p, seenAt) {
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
    },

    async saveMessage(m) {
      return db.transaction(async (tx) => {
        const made = await tx
          .insert(messages)
          .values(messageRow(groupId, m))
          .onConflictDoNothing()
          .returning({ id: messages.id });
        await touch(tx, groupId, m.sentAt);
        return made.length > 0;
      });
    },

    async applyEdit(m, { insertIfMissing }) {
      const set = {
        text: m.text,
        editedAt: m.editedAt,
        editVersion: sql`${messages.editVersion} + 1`,
      };
      if (insertIfMissing) {
        await db
          .insert(messages)
          .values(messageRow(groupId, m))
          .onConflictDoUpdate({
            target: [messages.groupId, messages.tgChatId, messages.msgId],
            set,
          });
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
    },
  };
}

function systemStore(db: Db, forGroup: (id: GroupId) => GroupStore): SystemStore {
  async function findGroup(chatId: TgChatId): Promise<StoredGroup | undefined> {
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

  return {
    group: forGroup,

    findGroup,

    async createGroup(chat, addedBy, at) {
      const [row] = await db
        .insert(groups)
        .values(newGroup(chat, addedBy, at))
        .onConflictDoNothing({ target: groups.tgChatId })
        .returning({ id: groups.id });
      if (row) return GroupId.parse(row.id);
      // Another delivery of the same update created it a moment ago.
      const existing = await findGroup(chat.chatId);
      if (!existing) throw new Error("group insert conflicted but the group is missing");
      return existing.id;
    },

    async restoreGroup(id, chat, at) {
      await db
        .update(groups)
        .set({
          ...chatFields(chat),
          status: "active",
          removedAt: null,
          welcomedAt: null,
          joinedAt: at,
        })
        .where(eq(groups.id, id));
    },

    async replaceExpiredGroup(id, chat, addedBy, at) {
      return db.transaction(async (tx) => {
        await tx.delete(groups).where(eq(groups.id, id));
        const [row] = await tx
          .insert(groups)
          .values(newGroup(chat, addedBy, at))
          .returning({ id: groups.id });
        if (!row) throw new Error("insert returned no row");
        return GroupId.parse(row.id);
      });
    },

    async markRemoved(id, at) {
      await db
        .update(groups)
        .set({ status: "removed", removedAt: at })
        .where(and(eq(groups.id, id), eq(groups.status, "active")));
    },

    async migrateChat(fromChatId, toChatId) {
      await db.transaction(async (tx) => {
        const old = await lockGroup(tx, fromChatId);
        if (!old) return; // Already migrated, or the bot never had this group.
        const made = await lockGroup(tx, toChatId);
        // The old chat may have been left before the migration reached us, while the bot is
        // active in the new one: the merged group follows the new chat.
        const reactivate =
          made?.status === "active" ? { status: "active" as const, removedAt: null } : {};
        // Telegram can report the bot added to the supergroup before the migration, so that row
        // may already have had its notice: the merged group keeps the mark.
        const welcomed = made?.welcomedAt && !old.welcomedAt ? { welcomedAt: made.welcomedAt } : {};
        if (made) {
          // A row was already made for the new chat: fold it into the old group.
          await tx.update(messages).set({ groupId: old.id }).where(eq(messages.groupId, made.id));
          await tx.execute(sql`
            insert into members (group_id, tg_user_id, first_name, last_name, username, is_bot, last_seen_at)
            select ${old.id}, tg_user_id, first_name, last_name, username, is_bot, last_seen_at
            from members where group_id = ${made.id}
            on conflict (group_id, tg_user_id) do update
              set last_seen_at = greatest(members.last_seen_at, excluded.last_seen_at)`);
          await tx.delete(groups).where(eq(groups.id, made.id));
          // The moved messages count as the group's last activity: labeling waits for quiet by it.
          if (made.lastMessageAt) await touch(tx, old.id, made.lastMessageAt);
        }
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
    },

    async claimWelcome(id, now) {
      const rows = await db
        .update(groups)
        .set({ welcomedAt: now })
        .where(and(eq(groups.id, id), eq(groups.status, "active"), isNull(groups.welcomedAt)))
        .returning({ id: groups.id });
      return rows.length === 1;
    },

    async purgeRemovedBefore(cutoff) {
      const rows = await db
        .delete(groups)
        .where(and(eq(groups.status, "removed"), lte(groups.removedAt, cutoff)))
        .returning({ id: groups.id });
      return rows.length;
    },

    async deleteExpiredMessages(cutoff) {
      const at = cutoff.toISOString();
      return db.transaction(async (tx) => {
        const gone = await tx.execute(sql`
          delete from messages m where m.sent_at < ${at}::timestamptz
            and not exists (select 1 from cards c
              where c.group_id = m.group_id and m.id = any(c.msg_ids))
            and not exists (select 1 from message_topics mt join chunks k on k.id = mt.chunk_id
              where mt.message_id = m.id and k.status = 'running')`);
        // A topic keeps its cards: a card may cite only messages that sit in other topics.
        const empty = await tx.execute(sql`
          delete from topics t
          where not exists (select 1 from message_topics mt where mt.topic_id = t.id)
            and not exists (select 1 from cards c where c.topic_id = t.id)`);
        // A window left without messages would be claimed again and fail on every tick; one
        // with a card keeps a message (a card cites a new message of its window), so it stays.
        await tx.execute(sql`
          delete from chunks c where c.status <> 'running'
            and not exists (select 1 from message_topics mt where mt.chunk_id = c.id)
            and not exists (select 1 from cards k where k.chunk_id = c.id)`);
        const asked = await tx.execute(
          sql`delete from questions where created_at < ${at}::timestamptz`,
        );
        return { messages: gone.count, topics: empty.count, questions: asked.count };
      });
    },
  };
}

async function lockGroup(
  tx: Tx,
  chatId: TgChatId,
): Promise<
  | {
      id: GroupId;
      status: "active" | "removed";
      welcomedAt: Date | null;
      lastMessageAt: Date | null;
    }
  | undefined
> {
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
