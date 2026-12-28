import manifest from "../../../../design/mascot/manifest.json";

const POSE_SECONDS = 0.55;
const MIN_STEP_SECONDS = 0.2;

const stills = import.meta.glob<string>("../../../../design/landing/img/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const sprites = import.meta.glob<string>("../../../../design/landing/sprites/*-512.avif", {
  eager: true,
  query: "?url",
  import: "default",
});

type Transition = (typeof manifest.transitions)[number];

export interface Step {
  transition: Transition;
  reversed: boolean;
  seconds: number;
}

/** One cell of an image grid; the weights of the layers of a frame add up to 1. */
export interface Layer {
  url: string;
  col: number;
  row: number;
  cols: number;
  rows: number;
  weight: number;
}

export const stillUrls = Object.values(stills);
export const spriteUrls = Object.values(sprites);

function assetUrl(assets: Record<string, string>, fileName: string): string {
  const url = Object.entries(assets).find(([path]) => path.endsWith(`/${fileName}`))?.[1];
  if (!url) throw new Error(`Mascot asset is missing: ${fileName}`);
  return url;
}

const spriteUrl = ({ from, to }: Transition): string => assetUrl(sprites, `${from}-${to}-512.avif`);

export function stillLayer(pose: string, weight = 1): Layer {
  return { url: assetUrl(stills, `${pose}.webp`), col: 0, row: 0, cols: 1, rows: 1, weight };
}

function frameLayer(transition: Transition, frame: number, weight: number): Layer {
  const { from, to, frames, cols, rows } = transition;
  if (frame <= 0) return stillLayer(from, weight);
  if (frame >= frames - 1) return stillLayer(to, weight);
  const row = Math.floor(frame / cols);
  return { url: spriteUrl(transition), col: frame % cols, row, cols, rows, weight };
}

export function stepLayers({ transition, reversed }: Step, progress: number): Layer[] {
  const position = (reversed ? 1 - progress : progress) * (transition.frames - 1);
  const frame = Math.floor(position);
  const blend = position - frame;
  return [frameLayer(transition, frame, 1 - blend), frameLayer(transition, frame + 1, blend)];
}

export function stillStepLayers(step: Step, progress: number): Layer[] {
  return [stillLayer(poseBefore(step), 1 - progress), stillLayer(poseAfter(step), progress)];
}

const poseBefore = ({ transition, reversed }: Step): string =>
  reversed ? transition.to : transition.from;

export const poseAfter = ({ transition, reversed }: Step): string =>
  reversed ? transition.from : transition.to;

export function stepsBetween(from: string, to: string): Step[] {
  const start = manifest.poses.indexOf(from);
  const end = manifest.poses.indexOf(to);
  const reversed = end < start;
  const passed = manifest.transitions.slice(Math.min(start, end), Math.max(start, end));
  const seconds = Math.max(MIN_STEP_SECONDS, POSE_SECONDS / Math.max(1, passed.length));
  const ordered = reversed ? passed.toReversed() : passed;
  return ordered.map((transition) => ({ transition, reversed, seconds }));
}

export function spriteUrlsFor(steps: Step[]): string[] {
  return steps.map(({ transition }) => spriteUrl(transition));
}

export function spriteUrlsAround(pose: string): string[] {
  return manifest.transitions
    .filter(({ from, to }) => from === pose || to === pose)
    .map((transition) => spriteUrl(transition));
}
