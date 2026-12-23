import type { GroupId } from "../ingest/ids.ts";

/** What any one tool call may return to the model, in characters (D51). */
export const TOOL_CHARS = 8_000;
/** Rows the `sql` tool returns at most (ADR-0015). */
export const SQL_ROWS = 200;
/** How long the `sql` tool's query may run. */
export const SQL_TIMEOUT_MS = 3_000;

/**
 * The model's own SELECT over the `analytics` views of one group (D52, ADR-0015). The group is the
 * one the code passes, never one the query names; an error is returned for the model to fix its
 * query, not thrown.
 */
export interface SqlRunner {
  run(
    groupId: GroupId,
    query: string,
  ): Promise<
    { kind: "rows"; rows: Record<string, unknown>[] } | { kind: "error"; message: string }
  >;
}
