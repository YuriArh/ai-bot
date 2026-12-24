import type { Database } from "@ai-chat/db";
import {
  type Embedder,
  embedPending,
  expiryCutoff,
  type LabelingModel,
  labelingIsBehind,
  labelNextWindow,
  retentionCutoff,
} from "@ai-chat/domain";
import type { Background } from "./bot/bot.ts";
import type { Log } from "./log.ts";

const PURGE_EVERY_MS = 60 * 60 * 1000;

/** Runs `tick` every `ms` until the returned stop is called. */
export type Every = (ms: number, tick: () => void) => () => void;

export const realTimers: Every = (ms, tick) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

export type JobDeps = {
  db: Database;
  now: () => Date;
  log: Log;
  background: Background;
  every: Every;
};

/** Hourly, and once at start. */
export function startPurge(deps: JobDeps): () => void {
  const { db, now, log, background, every } = deps;
  const tick = () =>
    background.run("purge", async () => {
      const count = await db.system.purgeRemovedBefore(expiryCutoff(now()));
      if (count > 0) log("groups.purged", { count });
    });
  tick();
  return every(PURGE_EVERY_MS, tick);
}

/** D59: false while a labeled group's work has waited more than an hour. */
export function labelingHealth(db: Database, now: () => Date): () => Promise<boolean> {
  return async () => !labelingIsBehind(await db.labeling.oldestWaiting(now()), now());
}

const RETAIN_EVERY_MS = 24 * 60 * 60 * 1000;

/** Daily, and once at start (D8, D59). */
export function startRetention(deps: JobDeps): () => void {
  const { db, now, log, background, every } = deps;
  const tick = () =>
    background.run("retention", async () => {
      const r = await db.system.deleteExpiredMessages(retentionCutoff(now()));
      if (r.messages + r.topics + r.questions > 0) log("retention.deleted", r);
    });
  tick();
  return every(RETAIN_EVERY_MS, tick);
}

const LABEL_EVERY_MS = 60 * 1000;
/** So one busy group cannot hold the timer for long. */
const WINDOWS_PER_TICK = 20;

const EMBED_BATCHES_PER_TICK = 20;

// Every minute (D50): windows first, then vectors. A tick that finds the previous one still
// running does nothing.
export function startLabeling(
  deps: JobDeps & { model: LabelingModel; embedder: Embedder },
): () => void {
  const { db, model, embedder, now, log, background, every } = deps;
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    background.run("labeling", async () => {
      try {
        for (let i = 0; i < WINDOWS_PER_TICK; i++) {
          const r = await labelNextWindow(db.labeling, model, now);
          if (r.kind === "idle") break;
          log(`labeling.${r.kind}`, r);
        }
        for (let i = 0; i < EMBED_BATCHES_PER_TICK; i++) {
          const r = await embedPending(db.embedding, embedder, now);
          if (r.kind === "idle") break;
          log("embedding.saved", r);
        }
      } finally {
        busy = false;
      }
    });
  };
  tick();
  return every(LABEL_EVERY_MS, tick);
}
