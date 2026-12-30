import type { AnswerReply } from "./agent.ts";
import type { SourceRow } from "./store.ts";

export const TELEGRAM_TEXT = 4_096;
/** D51. */
export const NOT_FOUND_TEXTS = [
  "Не нашёл этого в чате 🤔 Попробуйте спросить другими словами?",
  "Хм, ответа в чате не нашёл. Подскажите, кто об этом писал или когда, и я поищу ещё.",
  "Тут я пас: не нашёл в чате, на что опереться, а выдумывать не буду.",
] as const;
/** D58: an answer from general knowledge is never passed off as the chat. */
export const KNOWLEDGE_NOTE = "(это я знаю сам, не из вашей переписки)";
const QUOTE_CHARS = 60;
const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

// D35: only a supergroup (-100…) has message links. A message from a basic group keeps none,
// even after the group became a supergroup: it is stored with the old chat id.
export function messageLink(s: Pick<SourceRow, "tgChatId" | "msgId">): string | null {
  if (s.tgChatId > -1_000_000_000_000) return null;
  return `https://t.me/c/${-s.tgChatId - 1_000_000_000_000}/${s.msgId}`;
}

/** UTC, with the year when it is not the year of the reply. */
function day(at: Date, now: Date): string {
  const d = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
  return at.getUTCFullYear() === now.getUTCFullYear() ? d : `${d} ${at.getUTCFullYear()}`;
}

/** D58. */
function quote(s: SourceRow, now: Date): string {
  const text = s.text.replace(/\s+/g, " ").trim();
  const cut = text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
  const link = messageLink(s);
  return `— ${s.authorName}, ${day(s.sentAt, now)}: «${cut}»${link ? ` ${link}` : ""}`;
}

function fit(text: string, tail: string): string {
  const room = TELEGRAM_TEXT - tail.length;
  return `${text.length > room ? `${text.slice(0, room - 1)}…` : text}${tail}`;
}

function notFoundText(questionId: number): string {
  return NOT_FOUND_TEXTS[questionId % NOT_FOUND_TEXTS.length] ?? NOT_FOUND_TEXTS[0];
}

type RenderContext = { now: Date; questionId: number; note?: string };

/** D58: `note` goes last and is never cut. */
export function renderAnswer(
  a: AnswerReply,
  { now, questionId, note = "" }: RenderContext,
): string {
  switch (a.kind) {
    case "not-found":
      return `${notFoundText(questionId)}${note}`;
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
