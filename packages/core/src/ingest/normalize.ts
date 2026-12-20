import type { TgChatId, TgMessageId, TgUserId } from "./ids.ts";
import { type TgChat, type TgChatMember, type TgMessage, type TgUser, Update } from "./telegram.ts";

/** A message as this bot keeps it: text or caption, never media or the raw update. */
export type IncomingMessage = {
  chatId: TgChatId;
  msgId: TgMessageId;
  sentAt: Date;
  editedAt: Date | null;
  text: string;
  author: Author;
  replyToMsgId: TgMessageId | null;
  threadId: number | null;
  isTopicMessage: boolean;
  isAutomaticForward: boolean;
};

/**
 * Who wrote it. An anonymous admin or a channel post forwarded into the group comes from a
 * service account (GroupAnonymousBot, Telegram); the real author is the sender chat.
 */
export type Author =
  { kind: "user"; user: Person } | { kind: "chat"; senderChatId: TgChatId; title: string };

export type Person = {
  tgUserId: TgUserId;
  firstName: string;
  lastName: string | null;
  username: string | null;
  isBot: boolean;
};

export type GroupChat = {
  chatId: TgChatId;
  type: "group" | "supergroup";
  title: string;
  isForum: boolean;
};

export type SkipReason =
  "unparsable" | "unsupported-update" | "not-a-group" | "no-text" | "membership-unchanged";

/** What one Telegram update means for the store. */
export type Decision =
  | { kind: "save"; message: IncomingMessage }
  | { kind: "edit"; message: IncomingMessage }
  | { kind: "migrate"; fromChatId: TgChatId; toChatId: TgChatId }
  | { kind: "retitle"; chatId: TgChatId; title: string }
  | { kind: "joined"; chat: GroupChat; addedBy: Person; at: Date }
  | { kind: "left"; chatId: TgChatId; at: Date }
  | { kind: "skip"; reason: SkipReason; updateId: number | null; chatId: TgChatId | null };

export function normalize(raw: unknown): Decision {
  const parsed = Update.safeParse(raw);
  if (!parsed.success) return skip("unparsable", updateIdOf(raw), null);
  const update = parsed.data;

  if (update.my_chat_member) {
    const m = update.my_chat_member;
    const chat = asGroup(m.chat);
    if (!chat) return skip("not-a-group", update.update_id, m.chat.id);
    const at = fromUnix(m.date);
    const before = isInChat(m.old_chat_member);
    const after = isInChat(m.new_chat_member);
    if (!before && after) return { kind: "joined", chat, addedBy: person(m.from), at };
    if (before && !after) return { kind: "left", chatId: chat.chatId, at };
    return skip("membership-unchanged", update.update_id, chat.chatId);
  }

  const edited = update.edited_message;
  const msg = edited ?? update.message;
  if (!msg) return skip("unsupported-update", update.update_id, null);
  if (!asGroup(msg.chat)) return skip("not-a-group", update.update_id, msg.chat.id);

  if (!edited) {
    if (msg.migrate_to_chat_id !== undefined) {
      return { kind: "migrate", fromChatId: msg.chat.id, toChatId: msg.migrate_to_chat_id };
    }
    if (msg.migrate_from_chat_id !== undefined) {
      return { kind: "migrate", fromChatId: msg.migrate_from_chat_id, toChatId: msg.chat.id };
    }
    if (msg.new_chat_title !== undefined) {
      return { kind: "retitle", chatId: msg.chat.id, title: msg.new_chat_title };
    }
  }

  const message = incoming(msg);
  if (!message) return skip("no-text", update.update_id, msg.chat.id);
  return edited ? { kind: "edit", message } : { kind: "save", message };
}

function incoming(msg: TgMessage): IncomingMessage | null {
  const text = msg.text ?? msg.caption;
  if (text === undefined || text.trim() === "") return null;
  const author = authorOf(msg);
  if (!author) return null;
  return {
    chatId: msg.chat.id,
    msgId: msg.message_id,
    sentAt: fromUnix(msg.date),
    editedAt: msg.edit_date === undefined ? null : fromUnix(msg.edit_date),
    text,
    author,
    replyToMsgId: msg.reply_to_message?.message_id ?? null,
    threadId: msg.message_thread_id ?? null,
    isTopicMessage: msg.is_topic_message ?? false,
    isAutomaticForward: msg.is_automatic_forward ?? false,
  };
}

function authorOf(msg: TgMessage): Author | null {
  if (msg.sender_chat) {
    return {
      kind: "chat",
      senderChatId: msg.sender_chat.id,
      title: msg.sender_chat.title ?? "",
    };
  }
  return msg.from ? { kind: "user", user: person(msg.from) } : null;
}

function asGroup(chat: TgChat): GroupChat | null {
  if (chat.type !== "group" && chat.type !== "supergroup") return null;
  return {
    chatId: chat.id,
    type: chat.type,
    title: chat.title ?? "",
    isForum: chat.is_forum ?? false,
  };
}

/** In the chat: any status that lets the bot receive messages there. */
function isInChat(m: TgChatMember): boolean {
  if (m.status === "restricted") return m.is_member === true;
  return m.status === "creator" || m.status === "administrator" || m.status === "member";
}

function person(u: TgUser): Person {
  return {
    tgUserId: u.id,
    firstName: u.first_name,
    lastName: u.last_name ?? null,
    username: u.username ?? null,
    isBot: u.is_bot,
  };
}

function fromUnix(seconds: number): Date {
  return new Date(seconds * 1000);
}

function skip(reason: SkipReason, updateId: number | null, chatId: TgChatId | null): Decision {
  return { kind: "skip", reason, updateId, chatId };
}

export function updateIdOf(raw: unknown): number | null {
  if (typeof raw !== "object" || raw === null || !("update_id" in raw)) return null;
  return typeof raw.update_id === "number" ? raw.update_id : null;
}
