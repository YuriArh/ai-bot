import type { GroupId, MessageId } from "../ingest/ids.ts";

// What the labeling model is shown. Messages, people, open topics and their cards carry short
// keys local to one call ("3", "p2", "t1", "c4"), never database ids: the model can only point at
// what it was shown, and the code maps the keys back (ADR-0014).

/** How many new messages a window holds at most, and how many earlier ones it shows for context. */
export const WINDOW_NEW = 50;
export const WINDOW_CONTEXT = 8;
/** A message's text is cut to this length before it reaches the model. */
export const MESSAGE_CHARS = 2000;
/** A topic stays open for continuation this long after its last message. */
export const TOPIC_OPEN_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many open topics, and this many cards per topic, go into the model's memory. */
export const MEMORY_TOPICS = 15;
export const MEMORY_CARDS_PER_TOPIC = 3;
/**
 * Limits on what the model writes. Providers do not all enforce array or string limits of the
 * schema (Anthropic accepts maxLength but does not enforce it), so the check cuts what is longer
 * instead of refusing: refusing would throw away a paid answer for a detail.
 */
export const TOPIC_ENTITIES = 12;
export const TEXT_LIMITS = {
  title: 120,
  topicSummary: 1200,
  entity: 80,
  section: 40,
  cardSummary: 400,
} as const;

export type WindowMessage = {
  id: MessageId;
  /** Context messages were labeled before; they are shown, never assigned again. */
  isContext: boolean;
  sentAt: Date;
  authorId: number | null;
  authorName: string;
  text: string;
  /** The message it replies to, if that message is in this window. */
  replyTo: MessageId | null;
  /** Forum topic (thread) id; messages of different forum topics never share a topic. */
  threadId: number | null;
};

export const CARD_TYPES = ["decision", "task", "dispute", "fact", "open_question"] as const;
export type CardType = (typeof CARD_TYPES)[number];

export type MemoryCard = {
  id: number;
  type: CardType;
  summary: string;
  status: "open" | "done" | null;
};

export type MemoryTopic = {
  id: number;
  title: string;
  summary: string;
  section: string;
  lastMessageAt: Date;
  cards: MemoryCard[];
};

/** One window as claimed for labeling; `lease` proves the claim when the result is saved. */
export type Window = {
  groupId: GroupId;
  chunkId: number;
  lease: string;
  /** Failed attempts on this window so far. */
  attempts: number;
  messages: WindowMessage[];
  memory: MemoryTopic[];
  sections: string[];
};

// When a group is labeled (D28, D47): it is active (a question in the last 14 days, or the bot
// added less than 14 days ago) and its conversation went quiet: 10 minutes without messages, or 50
// unlabeled messages, or the oldest unlabeled message waited 30 minutes. The database adapter turns
// these into one query; tests check it on a fake clock.
export const ACTIVE_MS = 14 * 24 * 60 * 60 * 1000;
export const QUIET_MS = 10 * 60 * 1000;
export const WAIT_MS = 30 * 60 * 1000;

/** A claimed window that is not saved within this time can be claimed again. */
export const LEASE_MS = 5 * 60 * 1000;

/**
 * When a failed window is tried again: 10 minutes after the first failure, an hour after the
 * second, never after the third (it stays failed and is logged). Failures cost money; a third
 * attempt needs a cause, not another try.
 */
export function retryAt(attempts: number, now: Date): Date | null {
  const wait = [10 * 60 * 1000, 60 * 60 * 1000][attempts - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}
