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

export interface Frame {
  url: string;
  position: string;
  size: string;
}

export const stillUrls = Object.values(stills);
export const spriteUrls = Object.values(sprites);

function assetUrl(assets: Record<string, string>, fileName: string): string {
  const url = Object.entries(assets).find(([path]) => path.endsWith(`/${fileName}`))?.[1];
  if (!url) throw new Error(`Mascot asset is missing: ${fileName}`);
  return url;
}

export function stillFrame(pose: string): Frame {
  return { url: assetUrl(stills, `${pose}.webp`), position: "0 0", size: "100% 100%" };
}

export function spriteFrame({ transition, reversed }: Step, progress: number): Frame {
  const { from, to, frames, cols, rows } = transition;
  const played = Math.round(progress * (frames - 1));
  const frame = reversed ? frames - 1 - played : played;
  const col = frame % cols;
  const row = Math.floor(frame / cols);
  return {
    url: assetUrl(sprites, `${from}-${to}-512.avif`),
    position: `${(col * 100) / (cols - 1)}% ${(row * 100) / (rows - 1)}%`,
    size: `${cols * 100}% ${rows * 100}%`,
  };
}

export function poseAfter({ transition, reversed }: Step): string {
  return reversed ? transition.from : transition.to;
}

export function stepsBetween(from: string, to: string): Step[] {
  const start = manifest.poses.indexOf(from);
  const end = manifest.poses.indexOf(to);
  const reversed = end < start;
  const passed = manifest.transitions.slice(Math.min(start, end), Math.max(start, end));
  const seconds = Math.max(MIN_STEP_SECONDS, POSE_SECONDS / Math.max(1, passed.length));
  const ordered = reversed ? passed.toReversed() : passed;
  return ordered.map((transition) => ({ transition, reversed, seconds }));
}
