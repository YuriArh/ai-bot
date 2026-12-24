// The whole server for end-to-end tests: the real database, grammY, domain and llm, with only
// the Telegram Bot API and OpenRouter faked at the HTTP level, and a clock the test moves.
import { localAnalyticsUrl, openTestDb, testDatabaseUrl } from "@ai-chat/db/testing";
import { EMBEDDING_DIMENSIONS, type LabelingAnswer } from "@ai-chat/domain";
import type { ReasoningEffort } from "@ai-chat/llm";
import type { Clock } from "../clock.ts";
import { formatLog, type Log } from "../log.ts";
import { type Server, startServer } from "../server.ts";
import { botInfo } from "./bot-info.ts";
import { TEST_DATABASE } from "./setup.ts";

const SECRET = "s".repeat(40);

export type TelegramCall = { method: string; payload: Record<string, unknown> };

export type ChatRequest = {
  messages: { role: string; content?: unknown; tool_calls?: unknown }[];
  tools?: unknown[];
  tool_choice?: unknown;
};

export type ModelReply =
  | { tool: string; args: unknown }
  | { content: string; finish?: "stop" | "length" }
  | { status: number };

export type Models = {
  label: (prompt: string) => LabelingAnswer | ModelReply;
  answer: (request: ChatRequest, step: number) => ModelReply | Promise<ModelReply>;
};

const noLabeling: Models["label"] = () => ({ topics: [], cards: [], updates: [] });
const noAnswer: Models["answer"] = () => ({ status: 500 });

export type World = Awaited<ReturnType<typeof startWorld>>;

export const testDb = openTestDb(TEST_DATABASE);

export async function startWorld(opts: {
  at: Date;
  models?: Partial<Models>;
  reasoning?: ReasoningEffort;
  telegram?: (call: TelegramCall) => Promise<Response | undefined> | Response | undefined;
}) {
  let clock = opts.at.getTime();
  const timers = new Set<{ ms: number; tick: () => void; next: number }>();
  const every: Clock["every"] = (ms, tick) => {
    const timer = { ms, tick, next: clock + ms };
    timers.add(timer);
    return () => timers.delete(timer);
  };
  const logs: ReturnType<typeof formatLog>[] = [];
  const log: Log = (event, fields) => logs.push(formatLog(event, fields));
  const telegram = fakeTelegram(() => clock, opts.telegram);
  const models = { label: noLabeling, answer: noAnswer, ...opts.models };
  const openRouter = fakeOpenRouter(models);
  const server = await startServer({
    config: {
      port: 0,
      telegram: { token: "123:fake", updates: { kind: "webhook", secret: SECRET } },
      databaseUrl: testDatabaseUrl(TEST_DATABASE),
      analyticsUrl: localAnalyticsUrl(TEST_DATABASE),
      openRouter: {
        apiKey: "k",
        labelingModel: "vendor/labeler",
        reasoning: opts.reasoning,
        answerModel: "vendor/answerer",
      },
    },
    network: { telegram: telegram.fetch, openRouter: openRouter.fetch },
    clock: { now: () => new Date(clock), every },
    log,
    onCrash: (error) => log("crash", { error }),
  });
  await server.idle();

  return {
    server,
    logs,
    telegram: telegram.calls,
    openRouter: openRouter.requests,
    wire: openRouter.wire,
    models,
    now: () => new Date(clock),
    health: async () => {
      const res = await server.app.request("/health");
      return [res.status, ((await res.json()) as { status: string }).status];
    },
    deliver: (update: unknown) => webhook(server, update, SECRET),
    async post(update: unknown, secret: string | null = SECRET) {
      const r = await webhook(server, update, secret);
      await server.idle();
      return r;
    },
    /** Moves the clock. A timer due several times on the way fires once, at its last due time,
     * as after the process slept: a week of minute ticks would take minutes to run. */
    async advance(ms: number) {
      const target = clock + ms;
      for (let t = due(timers, target); t; t = due(timers, target)) {
        clock = t.next;
        t.next += t.ms;
        t.tick();
        await server.idle();
      }
      clock = target;
    },
    replies: () =>
      telegram.calls.filter((c) => c.method === "sendMessage" && c.payload.reply_parameters),
    stop: () => server.stop(),
  };
}

function due<T extends { ms: number; next: number }>(timers: Set<T>, until: number) {
  let first: T | undefined;
  for (const t of timers) {
    if (t.next > until) continue;
    t.next += Math.floor((until - t.next) / t.ms) * t.ms;
    if (!first || t.next < first.next) first = t;
  }
  return first;
}

function webhook(server: Server, update: unknown, secret: string | null) {
  const auth = secret === null ? {} : { "x-telegram-bot-api-secret-token": secret };
  return server.app.request("/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify(update),
  });
}

function fakeTelegram(
  now: () => number,
  answer?: (call: TelegramCall) => Promise<Response | undefined> | Response | undefined,
) {
  const calls: TelegramCall[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const method = String(url).split("/").at(-1) ?? "";
    const payload = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (method === "getMe") return Response.json({ ok: true, result: botInfo });
    calls.push({ method, payload });
    const answered = await answer?.({ method, payload });
    if (answered) return answered;
    if (method !== "sendMessage") return Response.json({ ok: true, result: true });
    const result = {
      message_id: 1000 + calls.length,
      date: Math.floor(now() / 1000),
      chat: { id: payload.chat_id, type: "supergroup", title: "Группа" },
      from: { ...botInfo },
      text: payload.text,
    };
    return Response.json({ ok: true, result });
  };
  return { fetch, calls };
}

export const CHAT_COST_USD = 0.001;
export const EMBEDDING_COST_USD = 0.00000012;

const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: CHAT_COST_USD };

function fakeOpenRouter(models: Models) {
  const requests: ChatRequest[] = [];
  const wire: { path: string; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)) as ChatRequest & { input?: string[] };
    wire.push({ path: new URL(String(url)).pathname, body });
    if (String(url).endsWith("/embeddings")) return embeddings(body.input ?? []);
    requests.push(body);
    if (!body.tools) return chat(asReply(models.label(promptOf(body))), requests.length);
    const step = body.messages.filter((m) => m.tool_calls).length;
    return chat(await models.answer(body, step), requests.length);
  };
  return { fetch, requests, wire };
}

function asReply(r: LabelingAnswer | ModelReply): ModelReply {
  return "topics" in r ? { content: JSON.stringify(r) } : r;
}

function promptOf(body: ChatRequest): string {
  const user = body.messages.filter((m) => m.role === "user").at(-1);
  return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
}

function embeddings(input: string[]) {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(1 / Math.sqrt(EMBEDDING_DIMENSIONS));
  return Response.json({
    object: "list",
    model: "baai/bge-m3",
    data: input.map((_, index) => ({ object: "embedding", embedding: vector, index })),
    usage: { prompt_tokens: input.length, total_tokens: input.length, cost: EMBEDDING_COST_USD },
  });
}

function chat(reply: ModelReply, n: number) {
  if ("status" in reply) {
    return Response.json(
      { error: { message: "down", code: reply.status } },
      { status: reply.status },
    );
  }
  const message =
    "tool" in reply
      ? {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: `call-${n}`,
              type: "function",
              function: { name: reply.tool, arguments: JSON.stringify(reply.args) },
            },
          ],
        }
      : { role: "assistant", content: reply.content };
  const finish = "tool" in reply ? "tool_calls" : (reply.finish ?? "stop");
  return Response.json({
    id: `gen-${n}`,
    model: "vendor/model",
    created: 0,
    choices: [{ index: 0, finish_reason: finish, message }],
    usage,
  });
}
