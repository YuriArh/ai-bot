// The domain: types, rules and use cases, pure (no database, Hono, grammY or AI SDK), one folder
// per context: ingestion, labeling, and answering next.
export {
  RRF_K,
  SEARCH_TOP,
  type SearchHit,
  type SearchQuery,
  type SearchStore,
  type SearchTarget,
} from "./answering/search.ts";
export { SQL_ROWS, SQL_TIMEOUT_MS, type SqlRunner, TOOL_CHARS } from "./answering/tools.ts";
export { GroupId, MessageId, TgChatId, TgMessageId, TgUserId } from "./ingest/ids.ts";
export {
  type GroupStore,
  type IngestResult,
  type IngestStore,
  ingestUpdate,
  type StoredGroup,
} from "./ingest/ingest.ts";
export { expiryCutoff } from "./ingest/lifecycle.ts";
export type { GroupChat, IncomingMessage, Person } from "./ingest/normalize.ts";
export type { LabelingPlan, PlannedCard, PlannedTopic } from "./labeling/check.ts";
export {
  EMBED_BATCH,
  EMBEDDING_DIMENSIONS,
  type Embedder,
  type EmbeddingStore,
  type EmbedResult,
  embeddingText,
  embedPending,
  type ToEmbed,
} from "./labeling/embed.ts";
export {
  type LabelingModel,
  type LabelingResult,
  type LabelingStore,
  labelNextWindow,
  type ModelUsage,
} from "./labeling/label-window.ts";
export { LABELING_INSTRUCTIONS, LABELING_PROMPT_VERSION } from "./labeling/prompt.ts";
export { LabelingAnswer } from "./labeling/schema.ts";
export {
  ACTIVE_MS,
  type CardType,
  LEASE_MS,
  MEMORY_CARDS_PER_TOPIC,
  MEMORY_TOPICS,
  MESSAGE_CHARS,
  type MemoryTopic,
  QUIET_MS,
  TOPIC_OPEN_MS,
  WAIT_MS,
  WINDOW_CONTEXT,
  WINDOW_NEW,
  type Window,
  type WindowMessage,
} from "./labeling/window.ts";
