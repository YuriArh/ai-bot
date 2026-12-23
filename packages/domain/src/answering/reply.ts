import type { SourceRow } from "./store.ts";

/** Telegram's limit for one message. */
export const TELEGRAM_TEXT = 4_096;
export const NOT_FOUND_TEXT = "В чате не найдено.";
const QUOTE_CHARS = 120;

/**
 * A message link exists only in a supergroup (D35): its chat id is -100…, and the link uses the
 * id without that prefix. A message from a basic group keeps no link, even after the group became
 * a supergroup, because the message is stored with the old chat id.
 */
export function messageLink(s: Pick<SourceRow, "tgChatId" | "msgId">): string | null {
  if (s.tgChatId > -1_000_000_000_000) return null;
  return `https://t.me/c/${-s.tgChatId - 1_000_000_000_000}/${s.msgId}`;
}

function quote(s: SourceRow): string {
  const text = s.text.replace(/\s+/g, " ").trim();
  const cut = text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
  const when = s.sentAt.toISOString().slice(0, 16).replace("T", " ");
  const link = messageLink(s);
  return `— ${s.authorName}, ${when} UTC: «${cut}»${link ? ` ${link}` : ""}`;
}

/** The reply as plain text: the answer, then its sources as quotes with author and date. */
export function renderAnswer(
  a: { kind: "not-found" } | { kind: "answer"; text: string; sources: SourceRow[] },
): string {
  if (a.kind === "not-found") return NOT_FOUND_TEXT;
  const tail = a.sources.length > 0 ? `\n\nИсточники:\n${a.sources.map(quote).join("\n")}` : "";
  const room = TELEGRAM_TEXT - tail.length;
  const text = a.text.length > room ? `${a.text.slice(0, room - 1)}…` : a.text;
  return `${text}${tail}`;
}
