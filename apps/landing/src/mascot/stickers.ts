import { reduceMotion } from "./preferences";

const TOUR_STEP_MS = 2800;

const stickers = [...document.querySelectorAll<HTMLElement>(".sticker")];

const tour: { index: number; direction: 1 | -1; held: boolean; timer: number | undefined } = {
  index: 0,
  direction: 1,
  held: false,
  timer: undefined,
};

export function stickerIndex(): number {
  return tour.index;
}

function pauseTour(): void {
  window.clearTimeout(tour.timer);
  tour.timer = undefined;
}

function stepTour(): void {
  if (!stickers[tour.index + tour.direction]) tour.direction = tour.direction === 1 ? -1 : 1;
  tour.index += tour.direction;
}

/** The mascot walks the stickers back and forth while the section is on the screen. */
export function runTour(isOnStickers: boolean, onChange: () => void): void {
  if (!isOnStickers || tour.held || reduceMotion) {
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
  const call = (index: number) => {
    pauseTour();
    tour.index = index;
    onChange();
  };
  for (const [index, sticker] of stickers.entries()) {
    sticker.addEventListener("pointerenter", ({ pointerType }) => {
      if (pointerType === "touch") return;
      tour.held = true;
      call(index);
    });
    sticker.addEventListener("pointerleave", () => {
      tour.held = false;
      onChange();
    });
    sticker.addEventListener("click", () => call(index));
  }
}
