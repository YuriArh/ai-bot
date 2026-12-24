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
  type PrepareStepFunction,
  type StopCondition,
  ToolChoiceViolationError,
  type ToolSet,
  type TypedToolCall,
  tool,
} from "ai";
import { costOf, openRouter } from "./openrouter.ts";

/** D49. */
export const ANSWER_STEP_TIMEOUT_MS = 30_000;
/** All steps: the question fails instead of holding a queue slot. */
export const ANSWER_TIMEOUT_MS = 90_000;
/** Per step, reasoning included. */
export const ANSWER_MAX_TOKENS = 4_000;

type Run = Parameters<AnswerModel["run"]>[0];

// D60: no `response_format`. Sent with the tools, it bound every step to the answer's JSON and the
// model answered without calling any tool.
export function answerModel(opts: {
  apiKey: string;
  model: string;
  fetch?: typeof globalThis.fetch | undefined;
}): AnswerModel {
  const chat = openRouter(opts.apiKey, opts.fetch).chat(opts.model);
  return {
    async run(input) {
      const usage = usageCounter(opts.model);
      try {
        const result = await generateText({
          model: chat,
          system: input.instructions,
          prompt: input.prompt,
          tools: toolSet(input.tools),
          ...agentLoop(input.maxToolCalls),
          maxOutputTokens: ANSWER_MAX_TOKENS,
          timeout: { stepMs: ANSWER_STEP_TIMEOUT_MS, totalMs: ANSWER_TIMEOUT_MS },
          // Each try costs money, so a failed question is not asked again by itself.
          maxRetries: 0,
          // Also fires for a call the SDK then refuses, which was paid for; onStepEnd never sees it.
          onLanguageModelCallEnd: (call) => usage.add(call.usage, call.providerMetadata),
        });
        return { output: answerInput(result.toolCalls), usage: usage.total };
      } catch (error) {
        // Text instead of a tool call: a paid miss, which the domain treats as "not found".
        if (ToolChoiceViolationError.isInstance(error)) {
          return { output: undefined, usage: usage.total };
        }
        throw new AnswerFailed(error, [usage.total]);
      }
    },
  };
}

function usageCounter(model: string) {
  const total: ModelUsage = {
    model,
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
  return { total, add };
}

function toolSet(tools: Run["tools"]): ToolSet {
  return Object.fromEntries([
    ...tools.map((t) => [
      t.name,
      tool({ description: t.description, inputSchema: t.input, execute: (i) => t.run(i) }),
    ]),
    // No `execute`: calling it ends the loop.
    [
      ANSWER_TOOL,
      tool({
        description: "Your answer to the question, sent to the chat.",
        inputSchema: AgentAnswer,
      }),
    ],
  ]);
}

// The provider does not hold a tool's input to its schema; an invalid answer goes back to the
// model as a tool error to correct, so only a valid one ends the loop.
function agentLoop(maxToolCalls: number) {
  const answered: StopCondition<ToolSet> = ({ steps }) =>
    steps.at(-1)?.toolCalls.some((c) => isAnswer(c) && !c.invalid) ?? false;
  const answerAtLast: PrepareStepFunction<ToolSet> = ({ stepNumber }) =>
    stepNumber >= maxToolCalls ? { toolChoice: { type: "tool", toolName: ANSWER_TOOL } } : {};
  return {
    toolChoice: "required" as const,
    stopWhen: [answered, isStepCount(maxToolCalls + 1)],
    prepareStep: answerAtLast,
  };
}

// Valid or not: the domain checks it, and treats a missing one as "not found".
function answerInput(calls: TypedToolCall<ToolSet>[]): unknown {
  const answers = calls.filter(isAnswer);
  return (answers.find((c) => !c.invalid) ?? answers[0])?.input;
}

const isAnswer = (c: { toolName: string }) => c.toolName === ANSWER_TOOL;
