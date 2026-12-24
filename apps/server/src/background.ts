import type { Log } from "./log.ts";

/** Work that must not hold up Telegram's webhook request. */
export class Background {
  readonly #pending = new Set<Promise<void>>();
  readonly #log: Log;

  constructor(log: Log) {
    this.#log = log;
  }

  run(name: string, task: () => Promise<void>): void {
    const p = task()
      .catch((error: unknown) => this.#log(`${name}.failed`, { error }))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  }

  async drain(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
  }
}
