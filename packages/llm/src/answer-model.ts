import { AgentAnswer, AnswerFailed, type AnswerModel, type ModelUsage } from "@ai-chat/domain";
import {
  generateText,
  isStepCount,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  type ToolSet,
  tool,
} from "ai";
import { costOf, openRouter } from "./openrouter.ts";

/** One agent step: a model call and the tools it ran (D49). */
export const ANSWER_STEP_TIMEOUT_MS = 30_000;
/** The whole answer, all steps; the question fails instead of holding a queue slot. */
export const ANSWER_TIMEOUT_MS = 90_000;
/** Output per step, reasoning included. */
export const ANSWER_MAX_TOKENS = 4_000;

/**
 * The answering agent over OpenRouter (D51): one model, the tools the domain gives, one step per
 * tool round and a last step that may not call tools, so it must answer. The usage of every step
 * is added up, those before a failure included.
 */
export function answerModel(opts: {
  apiKey: string;
  model: string;
  fetch?: typeof globalThis.fetch;
}): AnswerModel {
  const chat = openRouter(opts.apiKey, opts.fetch).chat(opts.model);
  return {
    async run({ instructions, prompt, tools, maxToolCalls }) {
      const total: ModelUsage = {
        model: opts.model,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd: null,
      };
      const add = (u: LanguageModelUsage, meta: unknown) => {
        total.inputTokens += u.inputTokens ?? 0;
        total.outputTokens += u.outputTokens ?? 0;
        total.cachedTokens += u.inputTokenDetails?.cacheReadTokens ?? 0;
        const cost = costOf(meta);
        if (cost !== null) total.costUsd = (total.costUsd ?? 0) + cost;
      };
      const toolSet: ToolSet = Object.fromEntries(
        tools.map((t) => [
          t.name,
          tool({
            description: t.description,
            inputSchema: t.input,
            execute: (input) => t.run(input),
          }),
        ]),
      );
      try {
        const result = await generateText({
          model: chat,
          system: instructions,
          prompt,
          tools: toolSet,
          output: Output.object({ schema: AgentAnswer }),
          // A step may hold several calls; the domain refuses those past its limit.
          stopWhen: isStepCount(maxToolCalls + 1),
          prepareStep: ({ stepNumber }) =>
            stepNumber >= maxToolCalls ? { toolChoice: "none" as const } : {},
          maxOutputTokens: ANSWER_MAX_TOKENS,
          timeout: { stepMs: ANSWER_STEP_TIMEOUT_MS, totalMs: ANSWER_TIMEOUT_MS },
          // A failed question is not asked again by itself: each try costs money.
          maxRetries: 0,
          onStepEnd: (step) => add(step.usage, step.providerMetadata),
        });
        return { output: outputOf(result), usage: total };
      } catch (error) {
        // An answer that misses the schema is the domain's "not found"; it was paid for.
        if (NoObjectGeneratedError.isInstance(error)) return { output: undefined, usage: total };
        throw new AnswerFailed(error, [total]);
      }
    },
  };
}

function outputOf(result: { readonly output: unknown }): unknown {
  try {
    return result.output;
  } catch (error) {
    if (NoOutputGeneratedError.isInstance(error)) return undefined;
    throw error;
  }
}
