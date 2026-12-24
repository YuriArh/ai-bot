import type { GroupId } from "../ingest/ids.ts";

/** D51. */
export const TOOL_CHARS = 8_000;
/** ADR-0015. */
export const SQL_ROWS = 200;
export const SQL_TIMEOUT_MS = 3_000;

// D52, ADR-0015: the group is the one the code passes, never one the query names. An error is
// returned for the model to fix its query, not thrown.
export interface SqlRunner {
  run(
    groupId: GroupId,
    query: string,
  ): Promise<
    { kind: "rows"; rows: Record<string, unknown>[] } | { kind: "error"; message: string }
  >;
}
