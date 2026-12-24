import { EMBEDDING_DIMENSIONS, type Embedder } from "@ai-chat/domain";
import { embedMany } from "ai";
import { z } from "zod";
import { costOf, openRouter } from "./openrouter.ts";

/** bge-m3: 1024 numbers, multilingual, no query prefix (D50). */
export const EMBEDDING_MODEL = "baai/bge-m3";
/** An embedding call stops after this long; the rows wait for the next run. */
export const EMBEDDING_TIMEOUT_MS = 30_000;

const Vectors = (count: number) =>
  z.array(z.array(z.number().finite()).length(EMBEDDING_DIMENSIONS)).length(count);

export function embedder(opts: {
  apiKey: string;
  fetch?: typeof globalThis.fetch | undefined;
}): Embedder {
  const model = openRouter(opts.apiKey, opts.fetch).embedding(EMBEDDING_MODEL);
  return {
    model: EMBEDDING_MODEL,
    async embed(texts) {
      const r = await embedMany({
        model,
        values: texts,
        abortSignal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
        // A failed call is asked again by the next run of the job, not here.
        maxRetries: 0,
      });
      return {
        vectors: Vectors(texts.length).parse(r.embeddings),
        usage: {
          model: EMBEDDING_MODEL,
          inputTokens: Number.isFinite(r.usage.tokens) ? r.usage.tokens : 0,
          outputTokens: 0,
          cachedTokens: 0,
          costUsd: costOf(r.providerMetadata),
        },
      };
    },
  };
}
