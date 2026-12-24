import type { Database } from "@ai-chat/db";
import { embedPending, labelingIsBehind, labelNextWindow } from "@ai-chat/domain";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import type { Models } from "../models.ts";

/** So one busy group cannot hold the timer for long. */
const WINDOWS_PER_TICK = 20;
const EMBED_BATCHES_PER_TICK = 20;

type Deps = { db: Database; models: Models; clock: Clock; log: Log };

/** D50: windows that are due first, then the vectors of what they changed. */
export function labelAndEmbed({ db, models, clock, log }: Deps) {
  return async () => {
    for (let i = 0; i < WINDOWS_PER_TICK; i++) {
      const r = await labelNextWindow(db.labeling, models.labeling, clock.now);
      if (r.kind === "idle") break;
      log(`labeling.${r.kind}`, r);
    }
    for (let i = 0; i < EMBED_BATCHES_PER_TICK; i++) {
      const r = await embedPending(db.embedding, models.embedder, clock.now);
      if (r.kind === "idle") break;
      log("embedding.saved", r);
    }
  };
}

/** D59: false while a labeled group's work has waited more than an hour. */
export function labelingHealth(db: Database, clock: Clock) {
  return async () => !labelingIsBehind(await db.labeling.oldestWaiting(clock.now()), clock.now());
}
