import type { CardType } from "../labeling/window.ts";
import type { SearchStore } from "./search.ts";

/** Times are UTC. */
export type Filters = {
  /** From `list_members`. */
  person?: number;
  since?: Date;
  until?: Date;
  /** Exactly as the group has it. */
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

/** D35. */
export type SourceRow = {
  id: number;
  authorName: string;
  sentAt: Date;
  text: string;
  tgChatId: number;
  msgId: number;
};

export interface AnsweringStore extends SearchStore {
  /** Not replaced; newest first unless `oldest`. */
  cards(
    q: Filters & {
      type?: CardType;
      taskStatus?: "open" | "done";
      oldest?: boolean;
      limit: number;
    },
  ): Promise<{ total: number; rows: CardRow[] }>;
  /** Oldest first. */
  messages(
    q:
      | { around: number; before: number; after: number; person?: number }
      | (Filters & { limit: number; newest?: boolean }),
  ): Promise<MessageRow[]>;
  members(): Promise<MemberRow[]>;
  title(): Promise<string | null>;
  /** In the order they started. */
  timeline(q: Filters & { limit: number }): Promise<TimelineRow[]>;
  /** D7: the UTC calendar month of `now`. */
  labeledThisMonth(now: Date): Promise<number>;
  /** Only messages of this group. */
  sources(ids: number[]): Promise<SourceRow[]>;
}
