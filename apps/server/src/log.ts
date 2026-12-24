// Structured logs with ids and codes only: never message text, names or tokens (standards.md).

type Fields = {
  updateId?: number | null;
  chatId?: number | null;
  groupId?: number;
  reason?: string;
  count?: number;
  port?: number;
  error?: unknown;
  toolCalls?: number;
  searches?: number;
  ranks?: (number | null)[];
  messages?: number;
  topics?: number;
  questions?: number;
};

export type Log = (event: string, fields?: Fields) => void;

/** The log line as written, minus the time. */
export function formatLog(event: string, fields: Fields = {}) {
  const { error, ...rest } = fields;
  return { event, ...rest, ...errorFields(error) };
}

export const log: Log = (event, fields) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...formatLog(event, fields) }));
};

/** An error's class and code, not its message: driver messages can quote stored values. */
function errorFields(error: unknown) {
  if (error === undefined) return {};
  if (typeof error !== "object" || error === null) return { error: typeof error };
  const name = error.constructor?.name ?? "Error";
  const code = "code" in error ? String(error.code) : undefined;
  return code === undefined ? { error: name } : { error: name, code };
}
