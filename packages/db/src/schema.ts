import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

// Telegram ids are bigint read as JS numbers: Telegram guarantees they fit in 52 bits.
const tgId = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// A vector is computed after the row is written, so both are null until then; the model is kept
// with every vector so that vectors of two models are never compared (D31).
const embedding = () => vector("embedding", { dimensions: 1024 });
const embeddingModel = () => text("embedding_model");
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
    // How many edits were stored: labeling relabels a window that read an older version. A
    // counter, not a time: an edit can be stored after a window read the message, yet carry an
    // older time by any clock.
    editVersion: bigint("edit_version", { mode: "number" }).notNull().default(0),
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

const groupRef = () =>
  bigint("group_id", { mode: "number" })
    .notNull()
    .references(() => groups.id, { onDelete: "cascade" });

// Labeling (ADR-0014). A window (chunk) is up to 50 new messages labeled by one model call. A
// message gets its `message_topics` row when a window takes it, and its topic when the window is
// saved; a message without a row has not been taken yet.

export const chunks = pgTable(
  "chunks",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: groupRef(),
    status: text("status", { enum: ["running", "done", "failed"] }).notNull(),
    // Proof of the claim: the save checks it, so a window claimed again after its lease ran out
    // is never written by the first claimer.
    lease: text("lease"),
    leaseUntil: at("lease_until"),
    // When the messages were read for the current run; an edit after it sends the window back.
    claimedAt: at("claimed_at").notNull(),
    labeledAt: at("labeled_at"),
    attempts: bigint("attempts", { mode: "number" }).notNull().default(0),
    // A later window closed or replaced cards that an earlier window's relabel remade: it is
    // labeled again to decide on the new cards.
    stale: boolean("stale").notNull().default(false),
    retryAt: at("retry_at"),
    error: text("error"),
  },
  (t) => [
    check("chunks_status_check", sql`${t.status} in ('running', 'done', 'failed')`),
    check(
      "chunks_running_check",
      sql`(${t.status} = 'running') = (${t.lease} is not null and ${t.leaseUntil} is not null)`,
    ),
    // Windows of a group are labeled one at a time: each one sees the topics the previous made.
    uniqueIndex("chunks_one_running_per_group").on(t.groupId).where(sql`${t.status} = 'running'`),
    index("chunks_group_status_idx").on(t.groupId, t.status),
  ],
);

export const sections = pgTable(
  "sections",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: groupRef(),
    name: text("name").notNull(),
  },
  (t) => [uniqueIndex("sections_group_name_key").on(t.groupId, t.name)],
);

export const topics = pgTable(
  "topics",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: groupRef(),
    sectionId: bigint("section_id", { mode: "number" })
      .notNull()
      .references(() => sections.id),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    entities: text("entities").array().notNull(),
    lastMessageAt: at("last_message_at").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    // Written with the row: a generated column cannot join the array (array_to_string is stable).
    tsv: tsvector("tsv").notNull(),
    embedding: embedding(),
    embeddingModel: embeddingModel(),
  },
  (t) => [
    check("topics_embedding_check", sql`(${t.embedding} is null) = (${t.embeddingModel} is null)`),
    index("topics_group_last_message_idx").on(t.groupId, t.lastMessageAt),
    index("topics_tsv_idx").using("gin", t.tsv),
  ],
);

export const messageTopics = pgTable(
  "message_topics",
  {
    messageId: bigint("message_id", { mode: "number" })
      .primaryKey()
      .references(() => messages.id, { onDelete: "cascade" }),
    groupId: groupRef(),
    chunkId: bigint("chunk_id", { mode: "number" })
      .notNull()
      .references(() => chunks.id, { onDelete: "cascade" }),
    // The message's edit_version when the window read it.
    readVersion: bigint("read_version", { mode: "number" }).notNull().default(0),
    // Null until the window is saved; a deleted topic sends its messages back to be labeled.
    topicId: bigint("topic_id", { mode: "number" }).references(() => topics.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [
    index("message_topics_group_chunk_idx").on(t.groupId, t.chunkId),
    index("message_topics_topic_idx").on(t.topicId),
  ],
);

export const cards = pgTable(
  "cards",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: groupRef(),
    topicId: bigint("topic_id", { mode: "number" })
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
    // The window that made it: labeling the window again replaces exactly its cards.
    chunkId: bigint("chunk_id", { mode: "number" })
      .notNull()
      .references(() => chunks.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: ["decision", "task", "dispute", "fact", "open_question"],
    }).notNull(),
    summary: text("summary").notNull(),
    // Telegram user ids of the people it names (for a task: who does it).
    people: bigint("people", { mode: "number" }).array().notNull(),
    // Our message ids (`messages.id`): a Telegram message id is unique only inside one chat.
    msgIds: bigint("msg_ids", { mode: "number" }).array().notNull(),
    due: date("due", { mode: "string" }),
    taskStatus: text("task_status", { enum: ["open", "done"] }),
    closedByChunkId: bigint("closed_by_chunk_id", { mode: "number" }).references(() => chunks.id, {
      onDelete: "set null",
    }),
    sharpness: bigint("sharpness", { mode: "number" }),
    // The decision that replaced this one; when that card goes (its window is labeled again),
    // this one is current again.
    replacedBy: bigint("replaced_by", { mode: "number" }).references((): AnyPgColumn => cards.id, {
      onDelete: "set null",
    }),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    createdAt: at("created_at").notNull(),
    tsv: tsvector("tsv").notNull().generatedAlwaysAs(sql`to_tsvector('russian', summary)`),
    embedding: embedding(),
    embeddingModel: embeddingModel(),
  },
  (t) => [
    check("cards_embedding_check", sql`(${t.embedding} is null) = (${t.embeddingModel} is null)`),
    check(
      "cards_type_check",
      sql`${t.type} in ('decision', 'task', 'dispute', 'fact', 'open_question')`,
    ),
    check("cards_task_check", sql`(${t.type} = 'task') = (${t.taskStatus} is not null)`),
    check("cards_due_check", sql`${t.due} is null or ${t.type} = 'task'`),
    check(
      "cards_sharpness_check",
      sql`${t.sharpness} is null or (${t.type} = 'dispute' and ${t.sharpness} between 1 and 3)`,
    ),
    check("cards_msg_ids_check", sql`cardinality(${t.msgIds}) > 0`),
    index("cards_group_type_idx").on(t.groupId, t.type, t.createdAt),
    index("cards_topic_idx").on(t.topicId),
    index("cards_chunk_idx").on(t.chunkId),
    index("cards_tsv_idx").using("gin", t.tsv),
  ],
);

/** Model spending and work done, per group and UTC day. */
export const usage = pgTable(
  "usage",
  {
    groupId: groupRef(),
    day: date("day", { mode: "string" }).notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    cachedTokens: bigint("cached_tokens", { mode: "number" }).notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    calls: bigint("calls", { mode: "number" }).notNull().default(0),
    labeledMessages: bigint("labeled_messages", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.day] })],
);

/**
 * A question to the bot (D53): written before it is answered, so a restart finishes it. `sending`
 * is written before the reply goes out; a question found in `sending` after a restart is not sent
 * again (better no answer than two).
 */
export const questions = pgTable(
  "questions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: groupRef(),
    tgUserId: tgId("tg_user_id").notNull(),
    // Where the question was asked, to reply to it: the chat id at that time and the message.
    tgChatId: tgId("tg_chat_id").notNull(),
    msgId: tgId("msg_id").notNull(),
    text: text("text").notNull(),
    status: text("status", { enum: ["waiting", "running", "sending", "done", "failed"] }).notNull(),
    answer: text("answer"),
    error: text("error"),
    createdAt: at("created_at").notNull(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    check(
      "questions_status_check",
      sql`${t.status} in ('waiting', 'running', 'sending', 'done', 'failed')`,
    ),
    uniqueIndex("questions_group_chat_msg_key").on(t.groupId, t.tgChatId, t.msgId),
    index("questions_group_created_idx").on(t.groupId, t.createdAt),
    index("questions_unfinished_idx")
      .on(t.status)
      .where(sql`${t.status} in ('waiting', 'running', 'sending')`),
  ],
);
