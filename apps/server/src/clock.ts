import type { Background } from "./background.ts";

export type Stop = () => void;

export type Clock = {
  now: () => Date;
  /** Runs `tick` every `ms` until the returned stop is called. */
  every: (ms: number, tick: () => void) => Stop;
};

export const realClock: Clock = {
  now: () => new Date(),
  every: (ms, tick) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
};

/** Runs a task now and then every `ms`; a tick that finds the last run still going does nothing. */
export function repeat(clock: Clock, background: Background) {
  return (ms: number, name: string, task: () => Promise<void>): Stop => {
    let running = false;
    const tick = () => {
      if (running) return;
      running = true;
      background.run(name, () => task().finally(() => (running = false)));
    };
    tick();
    return clock.every(ms, tick);
  };
}
