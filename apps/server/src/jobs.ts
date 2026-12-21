import type { Database } from "@ai-chat/db";
import { expiryCutoff, type LabelingModel, labelNextWindow } from "@ai-chat/domain";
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

export const LABEL_EVERY_MS = 60 * 1000;
/** Windows labeled per tick at most, so one busy group cannot hold the timer for long. */
export const WINDOWS_PER_TICK = 20;

/**
 * Every minute: labels the windows that are due, one after another, until none is left. A tick
 * that finds the previous one still running does nothing. Returns a stop.
 */
export function startLabeling(deps: {
  db: Database;
  model: LabelingModel;
  now: () => Date;
  log: Log;
  background: Background;
}): () => void {
  const { db, model, now, log, background } = deps;
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    background.run("labeling", async () => {
      try {
        for (let i = 0; i < WINDOWS_PER_TICK; i++) {
          const r = await labelNextWindow(db.labeling, model, now);
          if (r.kind === "idle") return;
          log(`labeling.${r.kind}`, r);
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
