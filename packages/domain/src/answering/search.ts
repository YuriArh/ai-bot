import type { CardType } from "../labeling/window.ts";
import type { Filters } from "./store.ts";

/** Candidates from each of full-text and vector search, and results given to the agent (D50). */
export const SEARCH_TOP = 20;
/** Reciprocal rank fusion constant; both lists weigh the same (ADR-0016). */
export const RRF_K = 60;

/** Where to search: topics and cards by words and meaning, messages by words with their topic. */
export type SearchTarget = "topics" | "cards" | "messages";

export type SearchQuery = {
  target: SearchTarget;
  text: string;
  /** The query's vector and its model; null searches by words only. Messages have no vectors. */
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

/** One group's search; the database adapter implements it inside `forGroup`. */
export interface SearchStore {
  /** The best `SEARCH_TOP` hits, best first. Replaced decisions are not returned. */
  search(q: SearchQuery): Promise<SearchHit[]>;
}
