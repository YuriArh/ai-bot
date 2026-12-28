import type { Place } from "./body";
import { stickerIndex } from "./stickers";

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

export function placeOf(seat: HTMLElement): Place {
  const rect = seat.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * Number(seat.getAttribute("data-size") ?? 1);
  return {
    x: rect.left + rect.width / 2 + size * Number(seat.getAttribute("data-dx") ?? 0),
    y:
      window.scrollY +
      rect.top +
      rect.height / 2 +
      size * Number(seat.getAttribute("data-dy") ?? 0),
    size,
  };
}

function visibleHeight(element: Element): number {
  const { top, bottom } = element.getBoundingClientRect();
  return Math.max(0, Math.min(bottom, window.innerHeight) - Math.max(top, 0));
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

export const isOnSticker = (seat: HTMLElement): boolean => skills.contains(seat);

const stage = find(".stage");

export function clearHere(): void {
  stage.classList.remove("behind");
  for (const element of document.querySelectorAll(".here")) element.classList.remove("here");
}

export function markHere(seat: HTMLElement): void {
  clearHere();
  seat.parentElement?.classList.add("here");
  stage.classList.toggle("behind", seat.hasAttribute("data-behind"));
}

export function watchSections(onChange: () => void): void {
  const observer = new IntersectionObserver(onChange, { threshold: THRESHOLDS });
  for (const section of sections) observer.observe(section);
}
