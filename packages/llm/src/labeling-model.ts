import { LabelingAnswer, type LabelingModel } from "@ai-chat/domain";
import { generateText, type LanguageModelUsage, NoObjectGeneratedError, Output } from "ai";
import { openRouter } from "./openrouter.ts";

/** Labeling stops a call after this long; the window is retried later (D49). */
export const LABELING_TIMEOUT_MS = 60_000;
/** Enough for 50 messages' topics and cards; a longer answer is cut and fails the schema. */
export const LABELING_MAX_TOKENS = 8_000;

export function labelingModel(opts: {
  apiKey: string;
  model: string;
  /** Tests replace the network. */
  fetch?: typeof globalThis.fetch;
}): LabelingModel {
  const chat = openRouter(opts.apiKey, opts.fetch).chat(opts.model);
  return {
    async ask({ instructions, prompt }) {
      try {
        const result = await generateText({
          model: chat,
          system: instructions,
          prompt,
          output: Output.object({ schema: LabelingAnswer }),
          maxOutputTokens: LABELING_MAX_TOKENS,
          abortSignal: AbortSignal.timeout(LABELING_TIMEOUT_MS),
          // A failed call is retried by the labeling schedule, not here: each try costs money.
          maxRetries: 0,
        });
        return {
          output: result.output,
          usage: usageOf(result.response.modelId, result.usage, result.providerMetadata),
        };
      } catch (error) {
        // An answer that does not match the schema is an expected outcome, and a paid one: the
        // labeling use case checks it and asks again with the error.
        if (!NoObjectGeneratedError.isInstance(error)) throw error;
        return {
          output: parseJson(error.text),
          usage: usageOf(error.response?.modelId ?? opts.model, error.usage, undefined),
        };
      }
    },
  };
}

function usageOf(model: string, u: LanguageModelUsage | undefined, meta: unknown) {
  return {
    model,
    inputTokens: u?.inputTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
    cachedTokens: u?.inputTokenDetails?.cacheReadTokens ?? 0,
    costUsd: costOf(meta),
  };
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** OpenRouter reports the call's price in its provider metadata when usage accounting is on. */
function costOf(meta: unknown): number | null {
  const cost = (meta as { openrouter?: { usage?: { cost?: unknown } } } | undefined)?.openrouter
    ?.usage?.cost;
  return typeof cost === "number" ? cost : null;
}
