import { createAnalytics, createDb } from "@ai-chat/db";
import type { AnswerQueue } from "@ai-chat/domain";
import type { Config } from "@ai-chat/env";
import { Api } from "grammy";
import { createApp } from "./app.ts";
import { Background } from "./background.ts";
import { type Clock, repeat } from "./clock.ts";
import { labelAndEmbed, labelingHealth } from "./jobs/labeling.ts";
import { deleteExpiredMessages, purgeRemovedGroups } from "./jobs/retention.ts";
import type { Log } from "./log.ts";
import { openRouterModels } from "./models.ts";
import { answerQueue } from "./telegram/answers.ts";
import { createBot } from "./telegram/bot.ts";
import { questionTaker } from "./telegram/questions.ts";
import { replyIn } from "./telegram/reply.ts";
import { receiveUpdates } from "./telegram/updates.ts";

type Fetch = typeof globalThis.fetch;

export type ServerDeps = {
  config: Config;
  /** Telegram: undefined is grammY's own client (see index.ts). */
  network: { telegram: Fetch | undefined; openRouter: Fetch };
  clock: Clock;
  log: Log;
  onCrash: (error: unknown) => void;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export async function startServer({ config, network, clock, log, onCrash }: ServerDeps) {
  // A start that fails half way closes what it opened; a start that succeeds hands it all to stop.
  await using opened = new AsyncDisposableStack();
  const db = createDb(config.databaseUrl);
  opened.defer(() => db.close());
  const analytics = createAnalytics(config.analyticsUrl);
  opened.defer(() => analytics.close());

  const models = openRouterModels(config.openRouter, network.openRouter);
  const telegram = new Api(config.telegram.token, { fetch: network.telegram });
  const reply = replyIn(telegram);
  const background = new Background(log);
  const answers = answerQueue({ db, analytics, models, reply, clock, log });
  const idle = () => settle(background, answers);
  opened.defer(idle);

  const botInfo = await telegram.getMe();
  const takeQuestion = questionTaker({ db, answers, botInfo, reply, background, clock, log });
  const bot = createBot({
    token: config.telegram.token,
    botInfo,
    db,
    clock,
    log,
    background,
    takeQuestion,
    fetch: network.telegram,
  });
  for (const q of await db.questions.recover(clock.now())) answers.push(q);
  const updates = receiveUpdates(config.telegram.updates, bot, log, onCrash);
  opened.defer(updates.stop);

  const every = repeat(clock, background);
  opened.defer(every(HOUR, "purge", purgeRemovedGroups({ db, clock, log })));
  opened.defer(every(DAY, "retention", deleteExpiredMessages({ db, clock, log })));
  opened.defer(every(MINUTE, "labeling", labelAndEmbed({ db, models, clock, log })));

  const app = createApp({ log, healthy: labelingHealth(db, clock), telegram: updates.routes });
  const running = opened.move();
  return { app, idle, stop: () => running.disposeAsync() };
}

export type Server = Awaited<ReturnType<typeof startServer>>;

/** No background work and no question in flight. */
async function settle(background: Background, answers: AnswerQueue) {
  await background.drain();
  await answers.drained();
  await background.drain();
}
