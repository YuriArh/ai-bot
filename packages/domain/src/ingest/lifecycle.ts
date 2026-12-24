// The notice promises 7 days.
const KEEP_AFTER_REMOVAL_MS = 7 * 24 * 60 * 60 * 1000;

export type GroupState = { status: "active" } | { status: "removed"; removedAt: Date };

export function isExpired(state: GroupState, now: Date): boolean {
  return (
    state.status === "removed" && now.getTime() - state.removedAt.getTime() >= KEEP_AFTER_REMOVAL_MS
  );
}

export function expiryCutoff(now: Date): Date {
  return new Date(now.getTime() - KEEP_AFTER_REMOVAL_MS);
}

// D8; messages a card cites stay longer (D31).
export const KEEP_MESSAGES_MONTHS = 12;

export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - KEEP_MESSAGES_MONTHS);
  return cutoff;
}

// An expired group is replaced even if the hourly purge has not deleted it yet.
export type JoinAction = "restore" | "replace-expired" | "keep-active";

export function decideJoin(existing: GroupState, now: Date): JoinAction {
  if (existing.status === "active") return "keep-active";
  return isExpired(existing, now) ? "replace-expired" : "restore";
}

// An edit of a message the bot never stored adds it only if it was sent after the bot joined.
export function editIsTracked(sentAt: Date, joinedAt: Date): boolean {
  return sentAt.getTime() >= joinedAt.getTime();
}
