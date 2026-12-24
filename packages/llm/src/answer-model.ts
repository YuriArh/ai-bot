import {
  AgentAnswer,
  ANSWER_TOOL,
  AnswerFailed,
  type AnswerModel,
  type ModelUsage,
} from "@ai-chat/domain";
import {
  generateText,
  isStepCount,
  type LanguageModelUsage,
  ToolChoiceViolationError,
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
 * The answering agent over OpenRouter (D51): one model, the tools the domain gives and the answer
 * tool, one step per tool round. Every step must call a tool ("required"), and the answer ends the
 * loop; the last step may call only the answer. There is no `response_format`: sent with the tools
 * it bound every step to the answer's JSON, and the model answered without calling any tool. The
 * usage of every step is added up, those before a failure included.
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
      const toolSet: ToolSet = Object.fromEntries([
        ...tools.map((t) => [
          t.name,
          tool({
            description: t.description,
            inputSchema: t.input,
            execute: (input) => t.run(input),
          }),
        ]),
        // No `execute`: calling it ends the loop, and its input is the answer.
        [
          ANSWER_TOOL,
          tool({
            description: "Your answer to the question, sent to the chat.",
            inputSchema: AgentAnswer,
          }),
        ],
      ]);
      try {
        const result = await generateText({
          model: chat,
          system: instructions,
          prompt,
          tools: toolSet,
          toolChoice: "required",
          // A step may hold several calls; the domain refuses those past its limit.
          // Only a valid answer ends the loop: the tool input is not held to the schema by the
          // provider, and an invalid one goes back to the model as a tool error to correct.
          stopWhen: [
            ({ steps }) => steps.at(-1)?.toolCalls.some((c) => isAnswer(c) && !c.invalid) ?? false,
            isStepCount(maxToolCalls + 1),
          ],
          prepareStep: ({ stepNumber }) =>
            stepNumber >= maxToolCalls
              ? { toolChoice: { type: "tool" as const, toolName: ANSWER_TOOL } }
              : {},
          maxOutputTokens: ANSWER_MAX_TOKENS,
          timeout: { stepMs: ANSWER_STEP_TIMEOUT_MS, totalMs: ANSWER_TIMEOUT_MS },
          // A failed question is not asked again by itself: each try costs money.
          maxRetries: 0,
          // Every model call, also one the SDK then refuses (text where a tool call was required):
          // it was paid for, and onStepEnd never sees it.
          onLanguageModelCallEnd: (call) => add(call.usage, call.providerMetadata),
        });
        // The answer as the model wrote it, valid or not: the domain checks it, and no answer
        // (the steps ran out, or the input missed the schema) is its "not found". It was paid for.
        const answers = result.toolCalls.filter(isAnswer);
        const call = answers.find((c) => !c.invalid) ?? answers[0];
        return { output: call?.input, usage: total };
      } catch (error) {
        // The model wrote text instead of calling a tool: a paid miss, the domain's "not found".
        if (ToolChoiceViolationError.isInstance(error)) return { output: undefined, usage: total };
        throw new AnswerFailed(error, [total]);
      }
    },
  };
}

const isAnswer = (c: { toolName: string }) => c.toolName === ANSWER_TOOL;
