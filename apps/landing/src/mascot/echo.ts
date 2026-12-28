import { advance, type Body, bodyAt, crouch, isCalm, transformOf } from "./body";
import {
  type Frame,
  poseAfter,
  type Step,
  spriteFrame,
  spriteUrls,
  stepsBetween,
  stillFrame,
  stillUrls,
} from "./poses";
import {
  clearHere,
  currentSeat,
  find,
  firstSeat,
  markActiveSticker,
  markHere,
  placeOf,
  poseOf,
  watchSections,
} from "./seats";

const FADE_MS = 220;
const POSE_STARTS_BEFORE_JUMP_SECONDS = 0.06;
const MAX_FRAME_SECONDS = 1 / 30;

type ActiveStep = Step & { startedAt: number };

const echo = find("#echo");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const saveData =
  "connection" in navigator &&
  (navigator.connection as { saveData?: boolean } | undefined)?.saveData === true;
const playsSprites = !reduceMotion && !saveData;

const loaded = new Set<string>();
const state: {
  seat: HTMLElement;
  previousSeat: HTMLElement;
  body: Body;
  pose: string;
  queue: Step[];
  step: ActiveStep | undefined;
  running: boolean;
  lastTick: number;
} = {
  seat: firstSeat,
  previousSeat: firstSeat,
  body: bodyAt(placeOf(firstSeat)),
  pose: poseOf(firstSeat),
  queue: [],
  step: undefined,
  running: false,
  lastTick: 0,
};

function load(url: string): void {
  if (loaded.has(url)) return;
  const image = new Image();
  image.addEventListener("load", () => {
    loaded.add(url);
    draw();
  });
  image.src = url;
}

function currentFrame(now: number): Frame {
  if (!state.step && state.body.crouch <= POSE_STARTS_BEFORE_JUMP_SECONDS) {
    const next = state.queue.shift();
    if (next) state.step = { ...next, startedAt: now };
  }
  if (!state.step) return stillFrame(state.pose);
  const progress = (now - state.step.startedAt) / 1000 / state.step.seconds;
  if (progress < 1) return spriteFrame(state.step, Math.max(0, progress));
  state.pose = poseAfter(state.step);
  state.step = undefined;
  return stillFrame(state.pose);
}

function draw(now = performance.now()): void {
  echo.style.transform = transformOf(state.body, window.scrollY);
  const { url, position, size } = currentFrame(now);
  if (!loaded.has(url)) return;
  const image = `url("${url}")`;
  if (echo.style.backgroundImage !== image) echo.style.backgroundImage = image;
  echo.style.backgroundPosition = position;
  echo.style.backgroundSize = size;
}

function settle(): void {
  state.body = bodyAt(placeOf(state.seat));
  markHere(state.seat);
  draw();
}

function tick(now: number): void {
  const dt = Math.min(MAX_FRAME_SECONDS, Math.max(0, now - state.lastTick) / 1000);
  state.lastTick = now;
  const target = placeOf(state.seat);
  if (advance(state.body, placeOf(state.previousSeat), target, dt)) markHere(state.seat);
  draw(now);
  state.running = !isCalm(state.body, target) || state.queue.length > 0 || !!state.step;
  if (state.running) requestAnimationFrame(tick);
}

function wake(): void {
  if (state.running) return;
  state.running = true;
  state.lastTick = performance.now();
  requestAnimationFrame(tick);
}

function fadeToSeat(): void {
  echo.style.opacity = "0";
  window.setTimeout(() => {
    state.pose = poseOf(state.seat);
    settle();
    echo.style.opacity = "1";
  }, FADE_MS);
}

function changePose(pose: string): void {
  if (!playsSprites) {
    state.pose = pose;
    return;
  }
  state.queue = stepsBetween(state.step ? poseAfter(state.step) : state.pose, pose);
}

function goToCurrentSeat(): void {
  const seat = currentSeat();
  if (!seat || seat === state.seat) return;
  state.previousSeat = state.seat;
  state.seat = seat;
  clearHere();
  markActiveSticker(seat);
  if (reduceMotion) {
    fadeToSeat();
    return;
  }
  changePose(poseOf(seat));
  crouch(state.body);
  wake();
}

function followScroll(): void {
  goToCurrentSeat();
  if (state.running || echo.style.opacity === "0") return;
  Object.assign(state.body, placeOf(state.seat));
  draw();
}

function watchScroll(): void {
  let queued = false;
  const onScroll = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      followScroll();
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
}

function loadRest(): void {
  for (const url of stillUrls) load(url);
  if (playsSprites) for (const url of spriteUrls) load(url);
}

load(stillFrame(state.pose).url);
settle();
void document.fonts.ready.then(followScroll);
watchSections(goToCurrentSeat);
watchScroll();
if (document.readyState === "complete") loadRest();
else window.addEventListener("load", loadRest);
