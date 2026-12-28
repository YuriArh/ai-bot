const JUMP = { stiffness: 70, damping: 0.58 };
const SQUASH = { stiffness: 340, damping: 0.28 };
const CROUCH_SECONDS = 0.12;
const CROUCH_SQUASH = -0.13;
const ORIGIN_Y = 0.82;

/** Must match the size of the mascot element in Mascot.astro. */
const BASE_SIZE = 800;

/** Centre and size in page coordinates. */
export interface Place {
  x: number;
  y: number;
  size: number;
}

export interface Body extends Place {
  vx: number;
  vy: number;
  vSize: number;
  squash: number;
  vSquash: number;
  flying: boolean;
  crouch: number;
}

type Spring = typeof JUMP;

const pull = ({ stiffness, damping }: Spring, offset: number, velocity: number): number =>
  stiffness * offset - 2 * Math.sqrt(stiffness) * damping * velocity;

const distanceTo = (body: Body, target: Place): number =>
  Math.hypot(target.x - body.x, target.y - body.y);

const speedOf = (body: Body): number => Math.hypot(body.vx, body.vy);

export function bodyAt(place: Place): Body {
  return {
    ...place,
    vx: 0,
    vy: 0,
    vSize: 0,
    squash: 0,
    vSquash: 0,
    flying: false,
    crouch: 0,
  };
}

export function crouch(body: Body): void {
  body.crouch = CROUCH_SECONDS;
}

function launch(body: Body, target: Place): void {
  body.vy -= Math.min(1300, 380 + distanceTo(body, target) * 0.55);
  body.vSquash += 2.4;
  body.flying = true;
}

function springTo(body: Body, target: Place, dt: number): void {
  body.vx += pull(JUMP, target.x - body.x, body.vx) * dt;
  body.vy += pull(JUMP, target.y - body.y, body.vy) * dt;
  body.vSize += pull(JUMP, target.size - body.size, body.vSize) * dt;
  body.x += body.vx * dt;
  body.y += body.vy * dt;
  body.size += body.vSize * dt;
  const squashTarget = body.crouch > 0 ? CROUCH_SQUASH : 0;
  body.vSquash += pull(SQUASH, squashTarget - body.squash, body.vSquash) * dt;
  body.squash += body.vSquash * dt;
}

/** Moves the body by dt seconds; returns true on the frame it lands. */
export function advance(body: Body, from: Place, to: Place, dt: number): boolean {
  if (body.crouch > 0) {
    body.crouch -= dt;
    if (body.crouch <= 0) launch(body, to);
  }
  springTo(body, body.crouch > 0 ? from : to, dt);
  const landed = body.flying && distanceTo(body, to) < 10 && speedOf(body) < 160;
  if (landed) {
    body.flying = false;
    body.vSquash -= 2.2;
  }
  return landed;
}

export function isCalm(body: Body, target: Place): boolean {
  const moving = body.flying || body.crouch > 0 || speedOf(body) >= 2;
  const squashing = Math.abs(body.squash) > 0.002 || Math.abs(body.vSquash) > 0.02;
  return !moving && !squashing && distanceTo(body, target) < 0.5;
}

export function transformOf(body: Body, scrollTop: number): string {
  const stretch = body.flying ? Math.min(0.12, speedOf(body) / 7000) : 0;
  const scale = body.size / BASE_SIZE;
  const scaleX = scale * (1 - body.squash * 0.7 - stretch * 0.6);
  const scaleY = scale * (1 + body.squash + stretch);
  const lean = Math.max(-14, Math.min(14, body.vx / 55));
  const originY = BASE_SIZE * ORIGIN_Y;
  const left = body.x - BASE_SIZE / 2;
  const top = body.y - scrollTop - originY + scaleY * (originY - BASE_SIZE / 2);
  return `translate3d(${left}px, ${top}px, 0) rotate(${lean}deg) scale(${scaleX}, ${scaleY})`;
}
