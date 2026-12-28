export const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const saveData =
  "connection" in navigator &&
  (navigator.connection as { saveData?: boolean } | undefined)?.saveData === true;

export const playsSprites = !reduceMotion && !saveData;
