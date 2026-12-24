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

export const PURGE_EVERY_MS = 60 * 60 * 1000;

/** Hourly: deletes groups removed 7 or more days ago. Runs once at start too. Returns a stop. */
export function startPurge(deps: {
  db: Database;
  now: () => Date;
  log: Log;
  background: Background;
}): () => void {
  const { db, now, log, background } = deps;
  const tick = () =>
    background.run("purge", async () => {
      const count = await db.system.purgeRemovedBefore(expiryCutoff(now()));
      if (count > 0) log("groups.purged", { count });
    });
  tick();
  const timer = setInterval(tick, PURGE_EVERY_MS);
  return () => clearInterval(timer);
}

/** `/health`: false while a labeled group's work has waited more than an hour (D31, Р5). */
export function labelingHealth(db: Database, now: () => Date): () => Promise<boolean> {
  return async () => !labelingIsBehind(await db.labeling.oldestWaiting(now()), now());
}

export const RETAIN_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily: deletes messages older than 12 months that no card cites, the topics left empty, and old
 * questions (D8, D31). Runs once at start too. Returns a stop.
 */
export function startRetention(deps: {
  db: Database;
  now: () => Date;
  log: Log;
  background: Background;
}): () => void {
  const { db, now, log, background } = deps;
  const tick = () =>
    background.run("retention", async () => {
      const r = await db.system.deleteExpiredMessages(retentionCutoff(now()));
      if (r.messages + r.topics + r.questions > 0) log("retention.deleted", r);
    });
  tick();
  const timer = setInterval(tick, RETAIN_EVERY_MS);
  return () => clearInterval(timer);
}

export const LABEL_EVERY_MS = 60 * 1000;
/** Windows labeled per tick at most, so one busy group cannot hold the timer for long. */
export const WINDOWS_PER_TICK = 20;

/** Embedding calls per tick at most, after the windows. */
export const EMBED_BATCHES_PER_TICK = 20;

/**
 * Every minute: labels the windows that are due, one after another, until none is left; then
 * computes the vectors of the topics and cards that lack one (D50). A failed embedding call is
 * logged and asked again on the next tick. A tick that finds the previous one still running does
 * nothing. Returns a stop.
 */
export function startLabeling(deps: {
  db: Database;
  model: LabelingModel;
  embedder: Embedder;
  now: () => Date;
  log: Log;
  background: Background;
}): () => void {
  const { db, model, embedder, now, log, background } = deps;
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
  const timer = setInterval(tick, LABEL_EVERY_MS);
  return () => clearInterval(timer);
}
