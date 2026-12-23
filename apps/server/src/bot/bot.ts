import type { Database } from "@ai-chat/db";
import {
  type AnswerQueue,
  askOf,
  decisionsText,
  ingestUpdate,
  LIMIT_TEXT,
  TgChatId,
} from "@ai-chat/domain";
import { type Api, Bot, type BotConfig, type Context } from "grammy";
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
  /** Questions to the bot; without it the bot only stores messages. */
  answers?: AnswerQueue;
};

/** Sends `text` as a reply to a message, as plain text without link previews. */
export function replyIn(api: Api) {
  return async (chatId: number, replyToMsgId: number, text: string) => {
    await api.sendMessage(chatId, text, {
      reply_parameters: { message_id: replyToMsgId, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
    });
  };
}

/** The grammY adapter: turns each update into a call of the ingestion use case. */
export function createBot({ token, botInfo, db, now, log, background, answers }: BotDeps): Bot {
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
    if (result.kind === "stored" && result.decision === "save" && ctx.message) {
      await takeQuestion(ctx.message, result.fresh);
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

  const reply = replyIn(bot.api);

  /**
   * A stored group message addressed to the bot becomes a question or `/решения` (D53). A repeat of
   * an update (Telegram retries until it gets 200) queues nothing new: the question is unique by
   * its message; replies that are not queued go out only for a message stored the first time.
   */
  async function takeQuestion(m: NonNullable<Context["message"]>, fresh: boolean) {
    const text = m.text ?? m.caption;
    const username = botInfo.username;
    if (!answers || text === undefined || !m.from || !username) return;
    const ask = askOf({ text, replyToBot: m.reply_to_message?.from?.id === botInfo.id }, username);
    if (!ask) return;
    const group = await db.system.findGroup(TgChatId.parse(m.chat.id));
    if (group?.state.status !== "active") return;
    const groupId = group.id;
    if (ask.kind === "decisions") {
      if (!fresh) return;
      background.run("decisions", async () => {
        await reply(m.chat.id, m.message_id, await decisionsText(db.forGroup(groupId), now()));
      });
      return;
    }
    const r = await db.questions.enqueue(
      { groupId, tgUserId: m.from.id, tgChatId: m.chat.id, msgId: m.message_id, text: ask.text },
      now(),
    );
    log("question.received", { groupId, reason: r.kind });
    if (r.kind === "queued") answers.push(r.question);
    if (r.kind === "over-limit" && fresh) {
      background.run("question.limit", () => reply(m.chat.id, m.message_id, LIMIT_TEXT));
    }
  }

  return bot;
}
