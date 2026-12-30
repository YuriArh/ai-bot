// The domain: types, rules and use cases, pure (no database, Hono, grammY or AI SDK), one folder
// per context: ingestion, labeling, and answering next.
export {
  AgentAnswer,
  type AgentTool,
  ANSWER_TOOL,
  ANSWERING_INSTRUCTIONS,
  type Answer,
  AnswerFailed,
  type AnswerModel,
  type AnswerReply,
  type AnswerTrace,
  answerQuestion,
  MAX_TOOL_CALLS,
  RECENT_MESSAGES,
  TALK_CHARS,
  TOOL_ROWS,
  toolText,
} from "./answering/agent.ts";
export {
  ANSWERING_AT_ONCE,
  type AnswerDeps,
  AnswerQueue,
  FAILED_TEXT,
  handleQuestion,
  LIMIT_TEXT,
  QUESTIONS_PER_GROUP,
  QUESTIONS_PER_PERSON,
  type Question,
  type QuestionStore,
  questionOf,
  type Reply,
} from "./answering/questions.ts";
export {
  KNOWLEDGE_NOTE,
  messageLink,
  NOT_FOUND_TEXTS,
  renderAnswer,
  TELEGRAM_TEXT,
} from "./answering/reply.ts";
export {
  RRF_K,
  SEARCH_TOP,
  type SearchHit,
  type SearchQuery,
  type SearchStore,
  type SearchTarget,
} from "./answering/search.ts";
export type {
  AnsweringStore,
  CardRow,
  Filters,
  MemberRow,
  MessageRow,
  SourceRow,
  TimelineRow,
} from "./answering/store.ts";
export { SQL_ROWS, SQL_TIMEOUT_MS, type SqlRunner, TOOL_CHARS } from "./answering/tools.ts";
export { GroupId, MessageId, TgChatId, TgMessageId, TgUserId } from "./ingest/ids.ts";
export {
  type GroupStore,
  type IngestResult,
  type IngestStore,
  ingestUpdate,
  type StoredGroup,
} from "./ingest/ingest.ts";
export { expiryCutoff, KEEP_MESSAGES_MONTHS, retentionCutoff } from "./ingest/lifecycle.ts";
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
export {
  isOverLabelingLimit,
  LABELED_PER_GROUP,
  LABELING_LAG_MS,
  LABELING_LIMIT_NOTE,
  labelingIsBehind,
} from "./labeling/limit.ts";
export { LABELING_INSTRUCTIONS, LABELING_PROMPT_VERSION } from "./labeling/prompt.ts";
export { LabelingAnswer } from "./labeling/schema.ts";
export {
  ACTIVE_MS,
  CARD_TYPES,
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
