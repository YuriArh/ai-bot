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
/** Enough for 50 messages' topics and cards, reasoning included; a longer answer is cut. */
export const LABELING_MAX_TOKENS = 8_000;

/** How much a model reasons before it answers (OpenRouter `reasoning.effort`). */
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high";

export function labelingModel(opts: {
  apiKey: string;
  model: string;
  /**
   * Reasoning tokens are paid and come out of the same output limit as the answer: left at their
   * default, DeepSeek and GLM spent all of it thinking and answered nothing. Give the lowest the
   * model accepts ("none" where reasoning is optional). Omitted, nothing is sent, and the model's
   * own default applies (Anthropic models then do not reason).
   */
  reasoning?: ReasoningEffort;
  /** Tests replace the network. */
  fetch?: typeof globalThis.fetch;
}): LabelingModel {
  const chat = openRouter(opts.apiKey, opts.fetch).chat(
    opts.model,
    opts.reasoning ? { reasoning: { effort: opts.reasoning, exclude: true } } : {},
  );
  return {
    async ask({ instructions, prompt }) {
      // The call's usage and price come from its end, which the SDK reports before it reads the
      // answer: a call that ends without a usable answer is paid for all the same.
      let usage = usageOf(opts.model, undefined, undefined);
      let finish = "";
      const onEnd = (end: {
        response: { modelId: string };
        usage: LanguageModelUsage;
        providerMetadata: unknown;
        finishReason: string;
      }) => {
        usage = usageOf(end.response.modelId, end.usage, end.providerMetadata);
        finish = end.finishReason;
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
        const output = outputOf(result);
        return output === NO_OUTPUT ? { kind: "cut", usage } : { kind: "answer", output, usage };
      } catch (error) {
        if (!NoObjectGeneratedError.isInstance(error)) throw error;
        // Stopped at the output limit, the JSON is unfinished: asking the same again would be cut
        // again. Any other answer that misses the schema goes back to the labeling check, which
        // asks again with the error.
        if (finish === "length") return { kind: "cut", usage };
        return { kind: "answer", output: parseJson(error.text), usage };
      }
    },
  };
}

const NO_OUTPUT = Symbol("no output");

/** No answer at all: the call stopped (at the limit, e.g. spent on reasoning) before any text. */
function outputOf(result: { readonly output: unknown }): unknown {
  try {
    return result.output;
  } catch (error) {
    if (NoOutputGeneratedError.isInstance(error)) return NO_OUTPUT;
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
