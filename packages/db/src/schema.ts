import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Telegram ids are bigint read as JS numbers: Telegram guarantees they fit in 52 bits.
const tgId = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const groups = pgTable(
  "groups",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tgChatId: tgId("tg_chat_id").notNull().unique(),
    previousTgChatId: tgId("previous_tg_chat_id"),
    title: text("title").notNull(),
    type: text("type", { enum: ["group", "supergroup"] }).notNull(),
    isForum: boolean("is_forum").notNull().default(false),
    addedByTgUserId: tgId("added_by_tg_user_id").notNull(),
    status: text("status", { enum: ["active", "removed"] }).notNull(),
    joinedAt: at("joined_at").notNull(),
    removedAt: at("removed_at"),
    welcomedAt: at("welcomed_at"),
    lastMessageAt: at("last_message_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("groups_type_check", sql`${t.type} in ('group', 'supergroup')`),
    check("groups_status_check", sql`${t.status} in ('active', 'removed')`),
    check("groups_removed_at_check", sql`(${t.status} = 'removed') = (${t.removedAt} is not null)`),
    index("groups_removed_at_idx").on(t.removedAt).where(sql`${t.status} = 'removed'`),
  ],
);

export const members = pgTable(
  "members",
  {
    groupId: bigint("group_id", { mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    tgUserId: tgId("tg_user_id").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    username: text("username"),
    isBot: boolean("is_bot").notNull(),
    lastSeenAt: at("last_seen_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.tgUserId] })],
);

export const messages = pgTable(
  "messages",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: bigint("group_id", { mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    // The chat id at the time of the message: a supergroup migration starts a new chat whose
    // message ids start over.
    tgChatId: tgId("tg_chat_id").notNull(),
    msgId: tgId("msg_id").notNull(),
    // Exactly one author: a person, or a chat (anonymous admin, channel forward).
    tgUserId: tgId("tg_user_id"),
    senderChatId: tgId("sender_chat_id"),
    senderChatTitle: text("sender_chat_title"),
    sentAt: at("sent_at").notNull(),
    editedAt: at("edited_at"),
    text: text("text").notNull(),
    replyToMsgId: tgId("reply_to_msg_id"),
    threadId: bigint("thread_id", { mode: "number" }),
    isTopicMessage: boolean("is_topic_message").notNull().default(false),
    isAutomaticForward: boolean("is_automatic_forward").notNull().default(false),
    tsv: tsvector("tsv").notNull().generatedAlwaysAs(sql`to_tsvector('russian', text)`),
  },
  (t) => [
    uniqueIndex("messages_group_chat_msg_key").on(t.groupId, t.tgChatId, t.msgId),
    index("messages_group_sent_at_idx").on(t.groupId, t.sentAt),
    index("messages_tsv_idx").using("gin", t.tsv),
    check("messages_author_check", sql`(${t.tgUserId} is null) <> (${t.senderChatId} is null)`),
  ],
);
