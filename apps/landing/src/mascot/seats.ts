import type { Place } from "./body";

const STICKER_SPLITS = [0.36, 0.7];
const THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);

export function find(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The page has no ${selector}`);
  return element;
}

const skills = find("#skills");
const seats = [...document.querySelectorAll<HTMLElement>(".seat")];
const sections = [...document.querySelectorAll<HTMLElement>("section:has(.seat)")];

export const firstSeat = find(".seat");

export function poseOf(seat: HTMLElement): string {
  const pose = seat.getAttribute("data-pose");
  if (!pose) throw new Error("A mascot seat has no data-pose");
  return pose;
}

/** While the skills section is pinned, its seats stand still on the screen, not on the page. */
export function isPinned(seat: HTMLElement): boolean {
  const { top, bottom } = skills.getBoundingClientRect();
  return skills.contains(seat) && top <= 0 && bottom >= window.innerHeight;
}

export function placeOnScreen(seat: HTMLElement): Place {
  const rect = seat.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * Number(seat.getAttribute("data-size") ?? 1);
  return {
    x: rect.left + rect.width / 2 + size * Number(seat.getAttribute("data-dx") ?? 0),
    y: rect.top + rect.height / 2 + size * Number(seat.getAttribute("data-dy") ?? 0),
    size,
  };
}

function visibleHeight(element: Element): number {
  const { top, bottom } = element.getBoundingClientRect();
  return Math.max(0, Math.min(bottom, window.innerHeight) - Math.max(top, 0));
}

function stickerIndex(): number {
  const run = skills.offsetHeight - window.innerHeight;
  const progress = -skills.getBoundingClientRect().top / run;
  return STICKER_SPLITS.filter((split) => progress >= split).length;
}

function finaleOnFullView(): HTMLElement | undefined {
  const finale = sections.at(-1);
  const isWhole = finale && finale.getBoundingClientRect().bottom <= window.innerHeight;
  return isWhole ? finale : undefined;
}

function largestOnScreen(): HTMLElement | undefined {
  return sections
    .filter((section) => visibleHeight(section) > 0)
    .sort((a, b) => visibleHeight(b) - visibleHeight(a))[0];
}

export function currentSeat(): HTMLElement | undefined {
  const main = finaleOnFullView() ?? largestOnScreen();
  if (!main) return undefined;
  const inside = seats.filter((seat) => main.contains(seat));
  return main === skills ? inside[stickerIndex()] : inside[0];
}

export function markActiveSticker(seat: HTMLElement): void {
  for (const sticker of document.querySelectorAll(".sticker")) {
    sticker.classList.toggle("on", sticker.contains(seat));
  }
}

export function clearHere(): void {
  for (const element of document.querySelectorAll(".here")) element.classList.remove("here");
}

export function markHere(seat: HTMLElement): void {
  clearHere();
  seat.parentElement?.classList.add("here");
}

export function watchSections(onChange: () => void): void {
  const observer = new IntersectionObserver(onChange, { threshold: THRESHOLDS });
  for (const section of sections) observer.observe(section);
}
