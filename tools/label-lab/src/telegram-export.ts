import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// Only what labeling needs is read from `result.json`.

const Text = z.union([
  z.string(),
  z.array(z.union([z.string(), z.object({ text: z.string() }).loose()])),
]);

const ExportMessage = z
  .object({
    id: z.number().int(),
    type: z.string(),
    date_unixtime: z.string().regex(/^\d+$/),
    edited_unixtime: z.string().regex(/^\d+$/).optional(),
    from: z.string().nullable().optional(),
    from_id: z.string().optional(),
    text: Text.optional(),
    reply_to_message_id: z.number().int().optional(),
    media_type: z.string().optional(),
  })
  .loose();
export type ExportMessage = z.infer<typeof ExportMessage>;

export const ChatExport = z
  .object({
    name: z.string(),
    type: z.enum(["private_group", "private_supergroup", "public_supergroup"]),
    id: z.number().int().positive(),
    messages: z.array(ExportMessage),
  })
  .loose();
export type ChatExport = z.infer<typeof ChatExport>;

/** Supergroups are -100…, basic groups negative. */
export function botApiChatId(e: ChatExport): number {
  return e.type === "private_group" ? -e.id : -(1_000_000_000_000 + e.id);
}

export function plainText(text: ExportMessage["text"]): string {
  if (text === undefined) return "";
  if (typeof text === "string") return text;
  return text.map((part) => (typeof part === "string" ? part : part.text)).join("");
}

export const sentAt = (m: ExportMessage) => new Date(Number(m.date_unixtime) * 1000);

/** Service messages (joins, pins) are not part of the talk. */
export function talk(e: ChatExport): ExportMessage[] {
  return e.messages.filter((m) => m.type === "message").sort((a, b) => a.id - b.id);
}

/** Counted back from the last message. */
export function lastDays(messages: ExportMessage[], days: number): ExportMessage[] {
  const last = messages.at(-1);
  if (!last) return [];
  const from = sentAt(last).getTime() - days * 24 * 60 * 60 * 1000;
  return messages.filter((m) => sentAt(m).getTime() > from);
}

/** Share of voice and video notes: labeling sees no text in them (D54, `compare.html`). */
export function voiceShare(messages: ExportMessage[]): number {
  if (messages.length === 0) return 0;
  const voice = messages.filter(
    (m) => m.media_type === "voice_message" || m.media_type === "video_message",
  );
  return voice.length / messages.length;
}

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

type BotApiChat = { id: number; type: string; title: string };

const LAB_BOT = { id: 1, is_bot: true, first_name: "label-lab" };
// Telegram's GroupAnonymousBot, which sends what a chat says for itself.
const ANONYMOUS_SENDER = { id: 1087968824, is_bot: true, first_name: "Group" };

/**
 * The bot is added by the first person who spoke, at `addedAt`, then every message comes with its
 * text as it stands now, through the same ingestion code as live updates. `chatId` lets one export
 * fill several groups (one per model).
 */
export function toUpdates(
  e: ChatExport,
  messages: ExportMessage[],
  addedAt: Date,
  chatId = botApiChatId(e),
): unknown[] {
  const chat = {
    id: chatId,
    type: e.type === "private_group" ? "group" : "supergroup",
    title: e.name,
  };
  const adder = messages.find((m) => m.from_id?.startsWith("user"));
  if (!adder) return [];
  const said = messages.flatMap((m) => {
    const message = botApiMessage(m, chat);
    return message ? [message] : [];
  });
  return [botAdded(chat, adder, addedAt), ...said].map((u, i) => ({ update_id: i + 1, ...u }));
}

function exportUser(m: ExportMessage) {
  return {
    id: Number(m.from_id?.slice("user".length)),
    is_bot: false,
    first_name: m.from ?? "Удалённый аккаунт",
  };
}

function botAdded(chat: BotApiChat, adder: ExportMessage, addedAt: Date) {
  return {
    my_chat_member: {
      chat,
      from: exportUser(adder),
      date: unix(addedAt),
      old_chat_member: { status: "left", user: LAB_BOT },
      new_chat_member: { status: "member", user: LAB_BOT },
    },
  };
}

function botApiMessage(m: ExportMessage, chat: BotApiChat) {
  const text = plainText(m.text);
  if (text === "" || !m.from_id) return undefined;
  const isUser = m.from_id.startsWith("user");
  const senderChat = {
    id: -(1_000_000_000_000 + Number(m.from_id.replace(/^\D+/, ""))),
    type: "channel",
    title: m.from ?? "",
  };
  return {
    message: {
      message_id: m.id,
      date: Number(m.date_unixtime),
      chat,
      from: isUser ? exportUser(m) : ANONYMOUS_SENDER,
      ...(!isUser && { sender_chat: senderChat }),
      text,
      ...(m.reply_to_message_id !== undefined && {
        reply_to_message: { message_id: m.reply_to_message_id, date: 0, chat },
      }),
    },
  };
}

export function readExport(folder: string): ChatExport {
  const file = join(folder, "result.json");
  if (!existsSync(folder)) throw new Error(`No folder ${folder}.`);
  if (!existsSync(file)) {
    const html = existsSync(join(folder, "messages.html"));
    throw new Error(
      html
        ? `${folder} is an HTML export: export the chat again with "Format: Machine-readable JSON".`
        : `No result.json in ${folder}: give the folder Telegram Desktop wrote, with "Format: Machine-readable JSON".`,
    );
  }
  return ChatExport.parse(JSON.parse(readFileSync(file, "utf8")));
}
