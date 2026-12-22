import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// A Telegram Desktop JSON export of one chat (`result.json`). Only what labeling needs is read;
// everything else in the file is ignored.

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

/** The chat id the Bot API uses for this chat: supergroups are -100…, basic groups negative. */
export function botApiChatId(e: ChatExport): number {
  return e.type === "private_group" ? -e.id : -(1_000_000_000_000 + e.id);
}

export function plainText(text: ExportMessage["text"]): string {
  if (text === undefined) return "";
  if (typeof text === "string") return text;
  return text.map((part) => (typeof part === "string" ? part : part.text)).join("");
}

export const sentAt = (m: ExportMessage) => new Date(Number(m.date_unixtime) * 1000);

/** Ordinary messages, oldest first; service messages (joins, pins) are not part of the talk. */
export function talk(e: ChatExport): ExportMessage[] {
  return e.messages.filter((m) => m.type === "message").sort((a, b) => a.id - b.id);
}

/** The last `days` days of the talk, counted back from its last message. */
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

/**
 * Bot API updates that replay the chat into a group: the bot added by the first person who spoke,
 * at `addedAt`, then every message with its text as it stands now. They go through the same
 * ingestion code as live updates. `chatId` lets one export fill several groups (one per model).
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
  const people = messages.flatMap((m) => (m.from_id?.startsWith("user") ? [m] : []));
  const adder = people[0];
  if (!adder) return [];
  let updateId = 1;
  const user = (m: ExportMessage) => ({
    id: Number(m.from_id?.slice("user".length)),
    is_bot: false,
    first_name: m.from ?? "Удалённый аккаунт",
  });
  const updates: unknown[] = [
    {
      update_id: updateId++,
      my_chat_member: {
        chat,
        from: user(adder),
        date: unix(addedAt),
        old_chat_member: { status: "left", user: { id: 1, is_bot: true, first_name: "label-lab" } },
        new_chat_member: {
          status: "member",
          user: { id: 1, is_bot: true, first_name: "label-lab" },
        },
      },
    },
  ];
  for (const m of messages) {
    const text = plainText(m.text);
    if (text === "" || !m.from_id) continue;
    const isUser = m.from_id.startsWith("user");
    const message = {
      message_id: m.id,
      date: Number(m.date_unixtime),
      chat,
      // A chat speaking for itself (an anonymous admin, a linked channel) is the sender chat.
      from: isUser ? user(m) : { id: 1087968824, is_bot: true, first_name: "Group" },
      ...(isUser
        ? {}
        : {
            sender_chat: {
              id: -(1_000_000_000_000 + Number(m.from_id.replace(/^\D+/, ""))),
              type: "channel",
              title: m.from ?? "",
            },
          }),
      text,
      ...(m.reply_to_message_id !== undefined && {
        reply_to_message: { message_id: m.reply_to_message_id, date: 0, chat },
      }),
    };
    updates.push({ update_id: updateId++, message });
  }
  return updates;
}

/** Reads `result.json` from an export folder, or says what the folder holds instead. */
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
