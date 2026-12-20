// The domain: types, rules and use cases, pure (no database, Hono or grammY). Ingestion now;
// labeling and answering join it in phase 2, each in its own folder.
export { GroupId, TgChatId, TgMessageId, TgUserId } from "./ingest/ids.ts";
export {
  type GroupStore,
  type IngestResult,
  type IngestStore,
  ingestUpdate,
  type StoredGroup,
} from "./ingest/ingest.ts";
export { expiryCutoff } from "./ingest/lifecycle.ts";
export type { GroupChat, IncomingMessage, Person } from "./ingest/normalize.ts";
