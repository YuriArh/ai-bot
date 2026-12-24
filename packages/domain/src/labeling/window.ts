import type { GroupId, MessageId } from "../ingest/ids.ts";

// ADR-0014: the model sees short keys local to one call ("3", "p2", "t1", "c4"), never database ids,
// so it can only point at what it was shown.

export const WINDOW_NEW = 50;
export const WINDOW_CONTEXT = 8;
export const MESSAGE_CHARS = 2000;
export const TOPIC_OPEN_MS = 7 * 24 * 60 * 60 * 1000;
export const MEMORY_TOPICS = 15;
export const MEMORY_CARDS_PER_TOPIC = 3;
// Providers do not all enforce the schema's array and string limits (Anthropic accepts maxLength
// but ignores it), so the check cuts what is longer: refusing would throw away a paid answer.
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

type MemoryCard = {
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

export type Window = {
  groupId: GroupId;
  chunkId: number;
  lease: string;
  attempts: number;
  messages: WindowMessage[];
  memory: MemoryTopic[];
  sections: string[];
};

// D28, D47; the database adapter turns these into one query.
export const ACTIVE_MS = 14 * 24 * 60 * 60 * 1000;
export const QUIET_MS = 10 * 60 * 1000;
export const WAIT_MS = 30 * 60 * 1000;

export const LEASE_MS = 5 * 60 * 1000;

// Failures cost money: a third attempt needs a cause, not another try.
export function retryAt(attempts: number, now: Date): Date | null {
  const wait = [10 * 60 * 1000, 60 * 60 * 1000][attempts - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}
