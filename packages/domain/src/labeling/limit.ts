/** Per UTC calendar month (D7); the last window may pass it by up to one window. */
export const LABELED_PER_GROUP = 20_000;

export const LABELING_LIMIT_NOTE =
  "ℹ️ В этом месяце я уже разобрал 20 000 сообщений группы и новые пока не разбираю, поэтому свежее могу не найти. Лимит обнулится 1-го числа.";

/** D59. */
export const LABELING_LAG_MS = 60 * 60 * 1000;

export function isOverLabelingLimit(labeledThisMonth: number): boolean {
  return labeledThisMonth >= LABELED_PER_GROUP;
}

export function labelingIsBehind(oldestWaiting: Date | undefined, now: Date): boolean {
  return oldestWaiting !== undefined && now.getTime() - oldestWaiting.getTime() > LABELING_LAG_MS;
}
