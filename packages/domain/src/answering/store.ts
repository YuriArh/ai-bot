import type { CardType } from "../labeling/window.ts";
import type { SearchStore } from "./search.ts";

/** Narrows what a tool reads; every field is optional. Times are UTC. */
export type Filters = {
  /** A member's Telegram user id, from `list_members`. */
  person?: number;
  since?: Date;
  until?: Date;
  /** A section's name, exactly as the group has it. */
  section?: string;
};

export type CardRow = {
  id: number;
  type: CardType;
  summary: string;
  people: number[];
  messageIds: number[];
  due: string | null;
  taskStatus: "open" | "done" | null;
  topicId: number;
  section: string;
  createdAt: Date;
};

export type MessageRow = {
  id: number;
  authorId: number | null;
  authorName: string;
  sentAt: Date;
  text: string;
  topicId: number | null;
};

export type MemberRow = { id: number; name: string; username: string | null; isBot: boolean };

export type TimelineRow = {
  topicId: number;
  title: string;
  summary: string;
  section: string;
  firstMessageAt: Date;
  lastMessageAt: Date;
};

/** A message cited in an answer, with what a quote and a link need (D35). */
export type SourceRow = {
  id: number;
  authorName: string;
  sentAt: Date;
  text: string;
  tgChatId: number;
  msgId: number;
};

/** One group's reads for the answering agent; the database adapter implements it in `forGroup`. */
export interface AnsweringStore extends SearchStore {
  /** Current cards (not replaced), newest first unless `oldest`. */
  cards(
    q: Filters & {
      type?: CardType;
      taskStatus?: "open" | "done";
      oldest?: boolean;
      limit: number;
    },
  ): Promise<{ total: number; rows: CardRow[] }>;
  /** Messages around one (`before` and `after` of it), or in a period, oldest first. */
  messages(
    q:
      | { around: number; before: number; after: number; person?: number }
      | (Filters & { limit: number; newest?: boolean }),
  ): Promise<MessageRow[]>;
  members(): Promise<MemberRow[]>;
  /** The chat's current title, for a personal reply. */
  title(): Promise<string | null>;
  /** Topics that had messages in the period, in the order they started. */
  timeline(q: Filters & { limit: number }): Promise<TimelineRow[]>;
  /** Messages labeled in the calendar month (UTC) of `now`, for the labeling limit (D7). */
  labeledThisMonth(now: Date): Promise<number>;
  /** Those of the ids that are messages of this group. */
  sources(ids: number[]): Promise<SourceRow[]>;
}
