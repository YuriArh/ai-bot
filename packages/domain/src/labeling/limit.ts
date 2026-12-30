/** Per UTC calendar month (D7); the last window may pass it by up to one window. */
export const LABELED_PER_GROUP = 20_000;

export const LABELING_LIMIT_NOTE =
  "ℹ️ Вы наговорили на 20 000 сообщений за месяц, больше я пока не разбираю, поэтому свежее могу не найти. С 1-го числа продолжу.";

/** D59. */
export const LABELING_LAG_MS = 60 * 60 * 1000;

export function isOverLabelingLimit(labeledThisMonth: number): boolean {
  return labeledThisMonth >= LABELED_PER_GROUP;
}

export function labelingIsBehind(oldestWaiting: Date | undefined, now: Date): boolean {
  return oldestWaiting !== undefined && now.getTime() - oldestWaiting.getTime() > LABELING_LAG_MS;
}
