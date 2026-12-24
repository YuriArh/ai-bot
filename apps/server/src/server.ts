import { createAnalytics, createDb, type Database } from "@ai-chat/db";
import { AnswerQueue } from "@ai-chat/domain";
import { answerModel, embedder, labelingModel, type ReasoningEffort } from "@ai-chat/llm";
import { Api, type Bot } from "grammy";
import { createApp } from "./app.ts";
import { Background, createBot, replyIn } from "./bot/bot.ts";
import {
  type Every,
  type JobDeps,
  labelingHealth,
  startLabeling,
  startPurge,
  startRetention,
} from "./jobs.ts";
import type { Log } from "./log.ts";

type Fetch = typeof globalThis.fetch | undefined;
type Stop = () => Promise<void> | void;

export type ServerOptions = {
  telegram: { token: string; webhookSecret?: string | undefined; fetch?: Fetch };
  databaseUrl: string;
  analyticsUrl?: string | undefined;
  openRouter?: OpenRouterOptions | undefined;
  now: () => Date;
  every: Every;
  log: Log;
};

type OpenRouterOptions = {
  apiKey: string;
  labelingModel?: string | undefined;
  reasoning?: ReasoningEffort | undefined;
  answerModel?: string | undefined;
  fetch?: Fetch;
};

export type Server = {
  app: ReturnType<typeof createApp>;
  bot: Bot;
  db: Database;
  /** Resolves once no background work and no question is in flight. */
  idle(): Promise<void>;
  stop(): Promise<void>;
};

// Everything the process runs, with the network, the clock and the timers passed in, so tests
// drive it end to end.
export async function startServer(o: ServerOptions): Promise<Server> {
  const { now, log, every } = o;
  const db = createDb(o.databaseUrl);
  const background = new Background(log);
  const stops: Stop[] = [];

  const api = new Api(o.telegram.token, { fetch: o.telegram.fetch });
  const botInfo = await api.getMe();
  const answers = answerQueue(o, db, api, stops);
  const bot = createBot({
    token: o.telegram.token,
    botInfo,
    db,
    now,
    log,
    background,
    answers,
    fetch: o.telegram.fetch,
  });
  if (answers) for (const q of await db.questions.recover(now())) answers.push(q);

  const jobs: JobDeps = { db, now, log, background, every };
  stops.push(startPurge(jobs), startRetention(jobs), ...labeling(o.openRouter, jobs));

  const secret = o.telegram.webhookSecret;
  const app = createApp({
    log,
    healthy: labelingHealth(db, now),
    webhook: secret ? { bot, secret } : undefined,
  });

  const idle = async () => {
    await background.drain();
    await answers?.drained();
    await background.drain();
  };
  const stop = async () => {
    for (const s of stops) await s();
    await idle();
    await db.close();
  };
  return { app, bot, db, idle, stop };
}

function answerQueue(o: ServerOptions, db: Database, api: Api, stops: Stop[]) {
  const r = o.openRouter;
  if (!r?.answerModel || !o.analyticsUrl) {
    o.log("answering.disabled", {
      reason: "OPENROUTER_API_KEY, ANSWER_MODEL or ANALYTICS_DATABASE_URL missing",
    });
    return undefined;
  }
  const analytics = createAnalytics(o.analyticsUrl);
  const queue = new AnswerQueue(
    {
      questions: db.questions,
      store: (groupId) => db.forGroup(groupId),
      sql: analytics,
      embedder: embedder({ apiKey: r.apiKey, fetch: r.fetch }),
      model: answerModel({ apiKey: r.apiKey, model: r.answerModel, fetch: r.fetch }),
      reply: replyIn(api),
      now: o.now,
      answered: (q, a) =>
        o.log("question.answered", { groupId: q.groupId, reason: a.kind, ...a.trace }),
    },
    (q, error) => o.log("question.failed", { groupId: q.groupId, error }),
  );
  stops.push(
    () => queue.drained(),
    () => analytics.close(),
  );
  return queue;
}

function labeling(r: OpenRouterOptions | undefined, jobs: JobDeps): Stop[] {
  if (!r?.labelingModel) {
    jobs.log("labeling.disabled", { reason: "OPENROUTER_API_KEY or LABELING_MODEL missing" });
    return [];
  }
  const model = labelingModel({
    apiKey: r.apiKey,
    model: r.labelingModel,
    reasoning: r.reasoning,
    fetch: r.fetch,
  });
  return [
    startLabeling({ ...jobs, model, embedder: embedder({ apiKey: r.apiKey, fetch: r.fetch }) }),
  ];
}
