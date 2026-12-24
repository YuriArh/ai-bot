// Rules of a group's life: added, removed, returned, deleted. Pure; the clock is passed in.

/** A removed group's records are deleted this long after removal (the notice promises 7 days). */
export const KEEP_AFTER_REMOVAL_MS = 7 * 24 * 60 * 60 * 1000;

export type GroupState = { status: "active" } | { status: "removed"; removedAt: Date };

/** Removed long enough ago that its records must go. */
export function isExpired(state: GroupState, now: Date): boolean {
  return (
    state.status === "removed" && now.getTime() - state.removedAt.getTime() >= KEEP_AFTER_REMOVAL_MS
  );
}

/** Groups removed at or before this moment are expired. */
export function expiryCutoff(now: Date): Date {
  return new Date(now.getTime() - KEEP_AFTER_REMOVAL_MS);
}

/** Messages are kept this many months (D8), except those a card cites (D31, Р2). */
export const KEEP_MESSAGES_MONTHS = 12;

/** Messages sent before this moment are past their retention. */
export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - KEEP_MESSAGES_MONTHS);
  return cutoff;
}

/**
 * What to do when the bot is added to a chat it already has a group for. A group removed less than 7 days ago comes back
 * with its history; an expired one is replaced by a new group, even if the hourly purge has not
 * run yet.
 */
export type JoinAction = "restore" | "replace-expired" | "keep-active";

export function decideJoin(existing: GroupState, now: Date): JoinAction {
  if (existing.status === "active") return "keep-active";
  return isExpired(existing, now) ? "replace-expired" : "restore";
}

/** An edit may add a message the bot never stored only if it was sent after the bot joined. */
export function editIsTracked(sentAt: Date, joinedAt: Date): boolean {
  return sentAt.getTime() >= joinedAt.getTime();
}
