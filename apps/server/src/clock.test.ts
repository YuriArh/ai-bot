import { describe, expect, it } from "vitest";
import { Background } from "./background.ts";
import { type Clock, repeat } from "./clock.ts";

function manualClock() {
  const ticks: (() => void)[] = [];
  const clock: Clock = {
    now: () => new Date(0),
    every: (_ms, tick) => {
      ticks.push(tick);
      return () => ticks.splice(0);
    },
  };
  return {
    clock,
    fire: () => {
      for (const tick of ticks) tick();
    },
  };
}

describe("repeat", () => {
  it("runs at once, skips the ticks that come while a run is going, and stops", async () => {
    const { clock, fire } = manualClock();
    const background = new Background(() => {});
    let runs = 0;
    let finish = () => {};
    const stop = repeat(clock, background)(1000, "job", () => {
      runs++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    fire();
    fire();
    expect(runs).toBe(1);
    finish();
    await background.drain();
    fire();
    expect(runs).toBe(2);
    finish();
    await background.drain();
    stop();
    fire();
    expect(runs).toBe(2);
  });
});
