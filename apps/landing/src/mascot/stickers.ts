import { reduceMotion } from "./preferences";

const TOUR_STEP_MS = 2800;

const stickers = [...document.querySelectorAll<HTMLElement>(".sticker")];

const tour: { index: number; finished: boolean; timer: number | undefined } = {
  index: 0,
  finished: reduceMotion,
  timer: undefined,
};

export function areStacked(): boolean {
  return stickers.every(({ offsetLeft }) => offsetLeft === stickers[0]?.offsetLeft);
}

function distanceToMiddle(sticker: HTMLElement): number {
  const { top, bottom } = sticker.getBoundingClientRect();
  return Math.abs((top + bottom) / 2 - window.innerHeight / 2);
}

function middleIndex(): number {
  const distances = stickers.map(distanceToMiddle);
  return distances.indexOf(Math.min(...distances));
}

export function stickerIndex(): number {
  return areStacked() ? middleIndex() : tour.index;
}

function pauseTour(): void {
  window.clearTimeout(tour.timer);
  tour.timer = undefined;
}

/** In a row, the mascot visits every sticker once while the section is on the screen. */
export function runTour(isOnStickers: boolean, onChange: () => void): void {
  if (!isOnStickers || tour.finished || areStacked()) {
    pauseTour();
    return;
  }
  tour.timer ??= window.setTimeout(() => {
    tour.timer = undefined;
    tour.index += 1;
    tour.finished = tour.index === stickers.length - 1;
    onChange();
  }, TOUR_STEP_MS);
}

export function watchPointer(onChange: () => void): void {
  for (const [index, sticker] of stickers.entries()) {
    sticker.addEventListener("pointerenter", () => {
      pauseTour();
      tour.finished = true;
      tour.index = index;
      onChange();
    });
  }
}
