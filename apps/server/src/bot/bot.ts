import type { Database } from "@ai-chat/db";
import { ingestUpdate } from "@ai-chat/domain";
import { Bot, type BotConfig, type Context } from "grammy";
import type { Log } from "../log.ts";
import { NOTICE } from "./notice.ts";

/** Work started by an update that must not hold up Telegram's webhook request. */
export class Background {
  readonly #pending = new Set<Promise<void>>();
  readonly #log: Log;

  constructor(log: Log) {
    this.#log = log;
  }

  /** Starts a task; its failure is logged, never left unhandled. */
  run(name: string, task: () => Promise<void>): void {
    const p = task()
      .catch((error: unknown) => this.#log(`${name}.failed`, { error }))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  }

  /** Waits for everything started so far (tests, shutdown). */
  async drain(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
  }
}

/** The updates the bot asks Telegram for, by webhook or by polling. */
export const ALLOWED_UPDATES: ("message" | "edited_message" | "my_chat_member")[] = [
  "message",
  "edited_message",
  "my_chat_member",
];

export type BotInfo = NonNullable<BotConfig<Context>["botInfo"]>;

export type BotDeps = {
  token: string;
  /** From getMe at startup, so the first webhook request does not wait for the network. */
  botInfo: BotInfo;
  db: Database;
  now: () => Date;
  log: Log;
  background: Background;
};

/** The grammY adapter: turns each update into a call of the ingestion use case. */
export function createBot({ token, botInfo, db, now, log, background }: BotDeps): Bot {
  const bot = new Bot(token, { botInfo });

  bot.on(ALLOWED_UPDATES, async (ctx) => {
    const result = await ingestUpdate(db.system, ctx.update, now());
    if (result.kind === "skipped") {
      log("update.skipped", {
        updateId: result.updateId,
        chatId: result.chatId,
        reason: result.reason,
      });
      return;
    }
    if (result.kind !== "joined") return;

    const { groupId, chatId } = result;
    // After the webhook answer: a failing send must not make Telegram retry the update.
    background.run("notice", async () => {
      if (!(await db.system.claimWelcome(groupId, now()))) return;
      await bot.api.sendMessage(chatId, NOTICE);
      log("notice.sent", { groupId, chatId });
    });
  });

  return bot;
}
