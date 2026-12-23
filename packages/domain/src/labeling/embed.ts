import type { GroupId } from "../ingest/ids.ts";
import type { ModelUsage } from "./label-window.ts";

/** bge-m3 vectors (D50); a model with another size cannot share the columns. */
export const EMBEDDING_DIMENSIONS = 1024;
/** Topics and cards per embedding call. */
export const EMBED_BATCH = 64;

/**
 * The embedding model: texts in, one vector per text out, in order. `@ai-chat/llm` implements it
 * over OpenRouter and checks the vectors' count and size; tests pass a fake.
 */
export interface Embedder {
  /** Stored with every vector: vectors of different models are never compared (D31). */
  readonly model: string;
  embed(texts: string[]): Promise<{ vectors: number[][]; usage: ModelUsage }>;
}

/**
 * A topic or a card that has no vector of the current model. `version` changes whenever the row
 * does, so a vector computed from text that changed meanwhile is not saved.
 */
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
  /** Up to `limit` rows of one group that lack a vector of `model`; none if nothing is left. */
  nextToEmbed(
    model: string,
    limit: number,
  ): Promise<{ groupId: GroupId; items: ToEmbed[] } | undefined>;
  /** Saves each vector whose row is still at its version; returns how many were saved. */
  saveEmbeddings(
    groupId: GroupId,
    model: string,
    vectors: { item: ToEmbed; vector: number[] }[],
  ): Promise<number>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
}

/**
 * What a vector is computed from (D50): a topic by its title, summary and entities, never its raw
 * messages, so the vector changes only with the topic's meaning; a card by its summary with its
 * topic's title, so a short card is found in its context.
 */
export function embeddingText(item: ToEmbed): string {
  return item.kind === "topic"
    ? [item.title, item.summary, item.entities.join(", ")].join("\n")
    : `${item.topicTitle}: ${item.summary}`;
}

export type EmbedResult =
  { kind: "idle" } | { kind: "embedded"; groupId: GroupId; asked: number; saved: number };

/**
 * Computes the vectors of one batch of a group. A failed call throws and leaves the rows without
 * vectors, so the next run asks again; a row that changed meanwhile keeps waiting for its new
 * vector.
 */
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
