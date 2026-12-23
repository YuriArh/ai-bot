// Model calls over OpenRouter: the only package that imports the AI SDK (D45).

export { EMBEDDING_MODEL, EMBEDDING_TIMEOUT_MS, embedder } from "./embedder.ts";
export {
  LABELING_MAX_TOKENS,
  LABELING_TIMEOUT_MS,
  labelingModel,
  type ReasoningEffort,
} from "./labeling-model.ts";
