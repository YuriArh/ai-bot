import { reduceMotion } from "./preferences";

const TOUR_STEP_MS = 2800;

const stickers = [...document.querySelectorAll<HTMLElement>(".sticker")];

const tour: { index: number; direction: 1 | -1; held: boolean; timer: number | undefined } = {
  index: 0,
  direction: 1,
  held: false,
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

function stepTour(): void {
  if (!stickers[tour.index + tour.direction]) tour.direction = tour.direction === 1 ? -1 : 1;
  tour.index += tour.direction;
}

/** In a row, the mascot walks the stickers back and forth while the section is on the screen. */
export function runTour(isOnStickers: boolean, onChange: () => void): void {
  if (!isOnStickers || tour.held || reduceMotion || areStacked()) {
    pauseTour();
    return;
  }
  tour.timer ??= window.setTimeout(() => {
    tour.timer = undefined;
    stepTour();
    onChange();
  }, TOUR_STEP_MS);
}

export function watchPointer(onChange: () => void): void {
  for (const [index, sticker] of stickers.entries()) {
    sticker.addEventListener("pointerenter", () => {
      tour.held = true;
      tour.index = index;
      onChange();
    });
    sticker.addEventListener("pointerleave", () => {
      tour.held = false;
      onChange();
    });
  }
}
