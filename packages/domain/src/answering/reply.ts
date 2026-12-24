import type { AnswerReply } from "./agent.ts";
import type { SourceRow } from "./store.ts";

/** Telegram's limit for one message. */
export const TELEGRAM_TEXT = 4_096;
/** Sent when an answer about the chat has no checked source (D51), or the answer is unusable. */
export const NOT_FOUND_TEXT = "Не нашёл этого в чате 🤔";
/** Added by code to every answer from the model's own knowledge (D58): never passed off as the chat. */
export const KNOWLEDGE_NOTE = "(это из общих знаний, не из переписки)";
const QUOTE_CHARS = 60;
const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/**
 * A message link exists only in a supergroup (D35): its chat id is -100…, and the link uses the
 * id without that prefix. A message from a basic group keeps no link, even after the group became
 * a supergroup, because the message is stored with the old chat id.
 */
export function messageLink(s: Pick<SourceRow, "tgChatId" | "msgId">): string | null {
  if (s.tgChatId > -1_000_000_000_000) return null;
  return `https://t.me/c/${-s.tgChatId - 1_000_000_000_000}/${s.msgId}`;
}

/** "20 дек" in UTC, with the year when it is not the year of the reply. */
function day(at: Date, now: Date): string {
  const d = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
  return at.getUTCFullYear() === now.getUTCFullYear() ? d : `${d} ${at.getUTCFullYear()}`;
}

/** One line per source (D58): author, day, a short quote, the link in a supergroup. */
function quote(s: SourceRow, now: Date): string {
  const text = s.text.replace(/\s+/g, " ").trim();
  const cut = text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
  const link = messageLink(s);
  return `— ${s.authorName}, ${day(s.sentAt, now)}: «${cut}»${link ? ` ${link}` : ""}`;
}

/** Cuts the text so that it and the tail fit in one Telegram message. */
function fit(text: string, tail: string): string {
  const room = TELEGRAM_TEXT - tail.length;
  return `${text.length > room ? `${text.slice(0, room - 1)}…` : text}${tail}`;
}

/**
 * The reply as plain text (D58): sources only under an answer about the chat; `note` goes last,
 * under everything, and is never cut.
 */
export function renderAnswer(a: AnswerReply, now: Date, note = ""): string {
  switch (a.kind) {
    case "not-found":
      return `${NOT_FOUND_TEXT}${note}`;
    case "talk":
      return fit(a.text, note);
    case "knowledge":
      return fit(a.text, `\n\n${KNOWLEDGE_NOTE}${note}`);
    case "answer": {
      const lines = a.sources.map((s) => quote(s, now));
      return fit(a.text, `${lines.length > 0 ? `\n\n${lines.join("\n")}` : ""}${note}`);
    }
  }
}
