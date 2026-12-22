import { LabelingAnswer, type LabelingModel } from "@ai-chat/domain";
import {
  generateText,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
} from "ai";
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
  // Reasoning tokens come out of the same output limit as the answer. Unbounded, DeepSeek and GLM
  // spent all of it thinking and returned nothing (first comparison run); "low" is about a fifth
  // of the limit. Every endpoint of the candidate models accepts the parameter, so
  // require_parameters still finds providers. The reasoning text itself is not needed back.
  const chat = openRouter(opts.apiKey, opts.fetch).chat(opts.model, {
    reasoning: { effort: "low", exclude: true },
  });
  return {
    async ask({ instructions, prompt }) {
      // The call's usage and price come from its end, which the SDK reports before it reads the
      // answer: a call that ends without a usable answer is paid for all the same.
      let usage = usageOf(opts.model, undefined, undefined);
      const onEnd = (end: {
        response: { modelId: string };
        usage: LanguageModelUsage;
        providerMetadata: unknown;
      }) => {
        usage = usageOf(end.response.modelId, end.usage, end.providerMetadata);
      };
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
          onEnd,
        });
        return { output: outputOf(result), usage };
      } catch (error) {
        // An answer that does not match the schema is an expected outcome, and a paid one: the
        // labeling use case checks it and asks again with the error.
        if (!NoObjectGeneratedError.isInstance(error)) throw error;
        return { output: parseJson(error.text), usage };
      }
    },
  };
}

/** No answer at all (cut off before any text, e.g. spent on reasoning) is a rejected answer too. */
function outputOf(result: { readonly output: unknown }): unknown {
  try {
    return result.output;
  } catch (error) {
    if (NoOutputGeneratedError.isInstance(error)) return undefined;
    throw error;
  }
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
