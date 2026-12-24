import { LabelingAnswer, type LabelingModel } from "@ai-chat/domain";
import {
  generateText,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
} from "ai";
import { costOf, openRouter } from "./openrouter.ts";

/** D49: the window is retried later. */
export const LABELING_TIMEOUT_MS = 60_000;
/** Enough for 50 messages' topics and cards, reasoning included. */
export const LABELING_MAX_TOKENS = 8_000;

/** OpenRouter `reasoning.effort`. */
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high";

export function labelingModel(opts: {
  apiKey: string;
  model: string;
  /**
   * Reasoning is paid from the same output limit as the answer: left at their default, DeepSeek and
   * GLM spent all of it thinking. Omitted, the model's own default applies (Anthropic: no reasoning).
   */
  reasoning?: ReasoningEffort | undefined;
  fetch?: typeof globalThis.fetch | undefined;
}): LabelingModel {
  const chat = openRouter(opts.apiKey, opts.fetch).chat(
    opts.model,
    opts.reasoning ? { reasoning: { effort: opts.reasoning, exclude: true } } : {},
  );
  return {
    async ask({ instructions, prompt }) {
      // The SDK reports usage before it reads the answer: a call without a usable answer is paid too.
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
          // Each try costs money: the labeling schedule retries, not the SDK.
          maxRetries: 0,
          onEnd,
        });
        const output = outputOf(result);
        return output === NO_OUTPUT ? { kind: "cut", usage } : { kind: "answer", output, usage };
      } catch (error) {
        if (!NoObjectGeneratedError.isInstance(error)) throw error;
        // Cut at the output limit, the JSON is unfinished, and asking the same again would be cut again.
        if (finish === "length") return { kind: "cut", usage };
        return { kind: "answer", output: parseJson(error.text), usage };
      }
    },
  };
}

const NO_OUTPUT = Symbol("no output");

/** `NO_OUTPUT` when the call stopped before any text (e.g. the limit spent on reasoning). */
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
