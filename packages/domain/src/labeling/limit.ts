// The labeling limit (D7) and the health of labeling (D31, Р5). Pure; the clock is passed in.

/**
 * Messages a group gets labeled per calendar month (UTC) (D7). A new window opens only while the
 * group is under it, so the last window may pass it by up to one window (50 messages).
 */
export const LABELED_PER_GROUP = 20_000;

/** Added under every answer once the group is over the month's labeling limit (test 17). */
export const LABELING_LIMIT_NOTE =
  "ℹ️ В этом месяце я уже разобрал 20 000 сообщений группы и новые пока не разбираю, поэтому свежее могу не найти. Лимит обнулится 1-го числа.";

/** Labeling is behind when a message or a window has waited longer than this (D31, Р5). */
export const LABELING_LAG_MS = 60 * 60 * 1000;

export function isOverLabelingLimit(labeledThisMonth: number): boolean {
  return labeledThisMonth >= LABELED_PER_GROUP;
}

/** `oldestWaiting`: since when the longest-waiting work of a due group has waited, if any. */
export function labelingIsBehind(oldestWaiting: Date | undefined, now: Date): boolean {
  return oldestWaiting !== undefined && now.getTime() - oldestWaiting.getTime() > LABELING_LAG_MS;
}
