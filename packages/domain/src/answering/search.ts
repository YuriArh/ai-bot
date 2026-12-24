import type { CardType } from "../labeling/window.ts";
import type { Filters } from "./store.ts";

/** D50: per search, and to the agent. */
export const SEARCH_TOP = 20;
/** ADR-0016: both lists weigh the same. */
export const RRF_K = 60;

export type SearchTarget = "topics" | "cards" | "messages";

export type SearchQuery = {
  target: SearchTarget;
  text: string;
  /** Null searches by words only; messages have no vectors. */
  vector: { values: number[]; model: string } | null;
  filters?: Filters;
};

export type SearchHit =
  | {
      kind: "topic";
      id: number;
      title: string;
      summary: string;
      section: string;
      lastMessageAt: Date;
    }
  | {
      kind: "card";
      id: number;
      type: CardType;
      summary: string;
      messageIds: number[];
      topicId: number;
      taskStatus: "open" | "done" | null;
      due: string | null;
      createdAt: Date;
    }
  | {
      kind: "message";
      id: number;
      authorId: number | null;
      authorName: string;
      sentAt: Date;
      text: string;
      topicId: number | null;
    };

export interface SearchStore {
  /** Best first; replaced decisions are not returned. */
  search(q: SearchQuery): Promise<SearchHit[]>;
}
