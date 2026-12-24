import type { Config } from "@ai-chat/env";
import { answerModel, embedder, labelingModel } from "@ai-chat/llm";

export type Models = ReturnType<typeof openRouterModels>;

export function openRouterModels(config: Config["openRouter"], fetch?: typeof globalThis.fetch) {
  const { apiKey, labelingModel: labeling, answerModel: answering, reasoning } = config;
  return {
    labeling: labelingModel({ apiKey, model: labeling, reasoning, fetch }),
    answering: answerModel({ apiKey, model: answering, fetch }),
    embedder: embedder({ apiKey, fetch }),
  };
}
