import { SQL_ROWS, SQL_TIMEOUT_MS, type SqlRunner } from "@ai-chat/domain";
import postgres from "postgres";

/** The role the model's queries run as (migration 0008); a local container gives it this password. */
export const ANALYTICS_ROLE = "ai_chat_analytics";
export const LOCAL_ANALYTICS_PASSWORD = "analytics";

/**
 * The `sql` tool's connection (ADR-0015): its own login role and pool. A query runs in a read-only
 * transaction after `SET LOCAL app.group_id` (the views filter by it), with a statement timeout,
 * as exactly one statement: the extended protocol refuses a second one.
 */
export function createAnalytics(analyticsUrl: string): SqlRunner & { close(): Promise<void> } {
  const client = postgres(analyticsUrl, { max: 3, onnotice: () => {} });
  return {
    async run(groupId, query) {
      // The group id is a number parsed at the edge, and SET takes no parameters: written as a
      // literal, it cannot carry anything else.
      const group = Number(groupId);
      if (!Number.isSafeInteger(group)) throw new Error("group id is not an integer");
      try {
        const rows = await client.begin("read only", async (tx) => {
          await tx.unsafe(`set local app.group_id = '${group}'`);
          await tx.unsafe(`set local statement_timeout = ${SQL_TIMEOUT_MS}`);
          // The newlines keep a trailing comment in the query from swallowing the wrapper.
          return tx.unsafe(`select * from (\n${query}\n) as q limit ${SQL_ROWS}`, [], {
            simple: false,
          });
        });
        return { kind: "rows", rows: [...rows] as Record<string, unknown>[] };
      } catch (error) {
        if (error instanceof postgres.PostgresError)
          return { kind: "error", message: error.message };
        throw error;
      }
    },
    close: () => client.end(),
  };
}
