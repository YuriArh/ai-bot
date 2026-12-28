import { advance, type Body, bodyAt, crouch, isCalm, type Place, transformOf } from "./body";
import { download, keepDecoded, paint } from "./painter";
import {
  poseAfter,
  type Step,
  spriteUrls,
  spriteUrlsAround,
  spriteUrlsFor,
  stepLayers,
  stepsBetween,
  stillLayer,
  stillStepLayers,
  stillUrls,
} from "./poses";
import {
  clearHere,
  currentSeat,
  find,
  firstSeat,
  isPinned,
  markActiveSticker,
  markHere,
  placeOnScreen,
  poseOf,
  watchSections,
} from "./seats";

const FADE_MS = 220;
const POSE_STARTS_BEFORE_JUMP_SECONDS = 0.06;
const MAX_FRAME_SECONDS = 1 / 30;

type ActiveStep = Step & { startedAt: number };

function findCanvas(): { echo: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const echo = find("#echo");
  if (!(echo instanceof HTMLCanvasElement)) throw new Error("#echo is not a canvas");
  const context = echo.getContext("2d");
  if (!context) throw new Error("The browser gives no 2D canvas");
  return { echo, context };
}

const { echo, context } = findCanvas();
const firstStill = find("#first-still");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const saveData =
  "connection" in navigator &&
  (navigator.connection as { saveData?: boolean } | undefined)?.saveData === true;
const playsSprites = !reduceMotion && !saveData;

const state: {
  seat: HTMLElement;
  crouchPlace: Place;
  /** The body lives in page coordinates, or in screen coordinates while its seat is pinned. */
  pinned: boolean;
  body: Body;
  pose: string;
  queue: Step[];
  step: ActiveStep | undefined;
  running: boolean;
  fading: boolean;
  lastTick: number;
  stillsWanted: string[];
} = {
  seat: firstSeat,
  crouchPlace: placeOnScreen(firstSeat),
  pinned: false,
  body: bodyAt(placeOnScreen(firstSeat)),
  pose: poseOf(firstSeat),
  queue: [],
  step: undefined,
  running: false,
  fading: false,
  lastTick: 0,
  stillsWanted: [stillLayer(poseOf(firstSeat)).url],
};

function placeOf(seat: HTMLElement): Place {
  const place = placeOnScreen(seat);
  return state.pinned ? place : { ...place, y: place.y + window.scrollY };
}

function followPin(): void {
  const pinned = isPinned(state.seat);
  if (pinned === state.pinned) return;
  state.pinned = pinned;
  const shift = pinned ? -window.scrollY : window.scrollY;
  state.body.y += shift;
  state.crouchPlace = { ...state.crouchPlace, y: state.crouchPlace.y + shift };
  echo.style.position = pinned ? "fixed" : "absolute";
}

function keepImages(sprites: string[]): void {
  keepDecoded([...state.stillsWanted, ...(playsSprites ? sprites : [])], () => {
    if (!state.running) draw();
  });
}

function finishStep(step: Step): void {
  state.pose = poseAfter(step);
  state.step = undefined;
  if (state.queue.length === 0) keepImages(spriteUrlsAround(state.pose));
}

function drawPose(now: number): void {
  if (!state.step && state.body.crouch <= POSE_STARTS_BEFORE_JUMP_SECONDS) {
    const next = state.queue.shift();
    if (next) state.step = { ...next, startedAt: now };
  }
  const { step } = state;
  const progress = step ? Math.max(0, now - step.startedAt) / 1000 / step.seconds : 0;
  if (step && progress < 1) {
    if (!paint(context, stepLayers(step, progress))) {
      paint(context, stillStepLayers(step, progress));
    }
    return;
  }
  if (step) finishStep(step);
  if (paint(context, [stillLayer(state.pose)])) firstStill.remove();
}

function draw(now = performance.now()): void {
  echo.style.transform = transformOf(state.body);
  drawPose(now);
}

function settle(): void {
  followPin();
  state.body = bodyAt(placeOf(state.seat));
  markHere(state.seat);
  draw();
}

function tick(now: number): void {
  const dt = Math.min(MAX_FRAME_SECONDS, Math.max(0, now - state.lastTick) / 1000);
  state.lastTick = now;
  followPin();
  const target = placeOf(state.seat);
  if (advance(state.body, state.crouchPlace, target, dt)) markHere(state.seat);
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
  state.fading = true;
  echo.style.opacity = "0";
  window.setTimeout(() => {
    state.pose = poseOf(state.seat);
    settle();
    echo.style.opacity = "1";
    state.fading = false;
  }, FADE_MS);
}

function changePose(pose: string): void {
  if (!playsSprites) {
    state.pose = pose;
    return;
  }
  state.queue = stepsBetween(state.step ? poseAfter(state.step) : state.pose, pose);
  keepImages([...spriteUrlsFor(state.queue), ...(state.step ? spriteUrlsFor([state.step]) : [])]);
}

/** A jump from a section scrolled far away starts at the edge of the screen. */
function startNearScreen(): void {
  followPin();
  const { body, pinned } = state;
  const top = pinned ? 0 : window.scrollY;
  const reach = body.size / 2;
  body.y = Math.max(top - reach, Math.min(top + window.innerHeight + reach, body.y));
  state.crouchPlace = { x: body.x, y: body.y, size: body.size };
}

function goToCurrentSeat(): void {
  const seat = currentSeat();
  if (!seat || seat === state.seat) return;
  state.seat = seat;
  clearHere();
  markActiveSticker(seat);
  if (reduceMotion) {
    fadeToSeat();
    return;
  }
  changePose(poseOf(seat));
  startNearScreen();
  crouch(state.body);
  wake();
}

function followScroll(): void {
  goToCurrentSeat();
  if (state.running || state.fading) return;
  followPin();
  Object.assign(state.body, placeOf(state.seat));
  echo.style.transform = transformOf(state.body);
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
  state.stillsWanted = stillUrls;
  if (playsSprites) for (const url of spriteUrls) void download(url);
  if (!state.step && state.queue.length === 0) keepImages(spriteUrlsAround(state.pose));
}

settle();
void document.fonts.ready.then(followScroll);
watchSections(goToCurrentSeat);
watchScroll();
if (document.readyState === "complete") loadRest();
else window.addEventListener("load", loadRest);
