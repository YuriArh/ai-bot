import type { Bot } from "grammy";
import type { Log } from "../log.ts";
import { ALLOWED_UPDATES } from "./bot.ts";

export type Polling = {
  /** Settles when polling ends: resolves after stop(), rejects when handling an update failed. */
  done: Promise<void>;
  /**
   * Stops asking for updates and waits for the update in hand to finish. bot.stop() confirms that
   * update first, so if it then fails, Telegram does not send it again.
   */
  stop: () => Promise<void>;
};

/** Long polling for development (D41): bot.start deletes the webhook, then handles updates one at a time. */
export function startPolling(bot: Bot, log: Log): Polling {
  // grammY's default handler calls bot.stop() on a failure, which confirms the failing update to
  // Telegram, so it is lost. Rethrowing ends the loop without confirming it: Telegram delivers the
  // update again on the next start.
  bot.catch((error) => {
    throw error;
  });
  const done = bot.start({
    allowed_updates: ALLOWED_UPDATES,
    onStart: () => log("bot.polling"),
  });
  return {
    done,
    stop: async () => {
      // bot.stop() does not wait for the middleware; the promise of bot.start() does.
      await bot.stop();
      await done;
    },
  };
}
