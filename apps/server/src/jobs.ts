import type { Database } from "@ai-chat/db";
import { expiryCutoff } from "@ai-chat/domain";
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
