import type { GroupId } from "../ingest/ids.ts";
import type { ModelUsage } from "./label-window.ts";

/** bge-m3 (D50). */
export const EMBEDDING_DIMENSIONS = 1024;
export const EMBED_BATCH = 64;

export interface Embedder {
  /** D31: vectors of different models are never compared. */
  readonly model: string;
  embed(texts: string[]): Promise<{ vectors: number[][]; usage: ModelUsage }>;
}

/** `version` changes with the row, so a vector of text that changed meanwhile is not saved. */
export type ToEmbed =
  | {
      kind: "topic";
      id: number;
      version: string;
      title: string;
      summary: string;
      entities: string[];
    }
  | { kind: "card"; id: number; version: string; summary: string; topicTitle: string };

export interface EmbeddingStore {
  nextToEmbed(
    model: string,
    limit: number,
  ): Promise<{ groupId: GroupId; items: ToEmbed[] } | undefined>;
  /** Saves only the vectors whose row is still at its version. */
  saveEmbeddings(
    groupId: GroupId,
    model: string,
    vectors: { item: ToEmbed; vector: number[] }[],
  ): Promise<number>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
}

// D50: a topic by its meaning, never its raw messages; a card with its topic's title, so a short
// card is found in its context.
export function embeddingText(item: ToEmbed): string {
  return item.kind === "topic"
    ? [item.title, item.summary, item.entities.join(", ")].join("\n")
    : `${item.topicTitle}: ${item.summary}`;
}

export type EmbedResult =
  { kind: "idle" } | { kind: "embedded"; groupId: GroupId; asked: number; saved: number };

// A failed call throws and leaves the rows without vectors, so the next run asks again.
export async function embedPending(
  store: EmbeddingStore,
  embedder: Embedder,
  now: () => Date,
): Promise<EmbedResult> {
  const batch = await store.nextToEmbed(embedder.model, EMBED_BATCH);
  if (!batch) return { kind: "idle" };
  const { vectors, usage } = await embedder.embed(batch.items.map(embeddingText));
  await store.recordUsage(batch.groupId, usage, now());
  const saved = await store.saveEmbeddings(
    batch.groupId,
    embedder.model,
    batch.items.map((item, i) => ({ item, vector: vectors[i] as number[] })),
  );
  return { kind: "embedded", groupId: batch.groupId, asked: batch.items.length, saved };
}
