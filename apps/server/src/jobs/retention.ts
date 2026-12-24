import type { Database } from "@ai-chat/db";
import { expiryCutoff, retentionCutoff } from "@ai-chat/domain";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";

type Deps = { db: Database; clock: Clock; log: Log };

/** Groups the bot was removed from more than 7 days ago. */
export function purgeRemovedGroups({ db, clock, log }: Deps) {
  return async () => {
    const count = await db.system.purgeRemovedBefore(expiryCutoff(clock.now()));
    if (count > 0) log("groups.purged", { count });
  };
}

/** D8, D59: messages older than 12 months, and what only they held. */
export function deleteExpiredMessages({ db, clock, log }: Deps) {
  return async () => {
    const r = await db.system.deleteExpiredMessages(retentionCutoff(clock.now()));
    if (r.messages + r.topics + r.questions > 0) log("retention.deleted", r);
  };
}
