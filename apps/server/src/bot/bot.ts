import type { Database } from "@ai-chat/db";
import { type AnswerQueue, ingestUpdate, LIMIT_TEXT, questionOf, TgChatId } from "@ai-chat/domain";
import { type Api, Bot, type BotConfig, type Context } from "grammy";
import type { Log } from "../log.ts";
import { noticeText } from "./notice.ts";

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
  answers?: AnswerQueue | undefined;
  /** Tests replace the network. */
  fetch?: typeof globalThis.fetch | undefined;
};

export function replyIn(api: Api) {
  return async (chatId: number, replyToMsgId: number, text: string) => {
    await api.sendMessage(chatId, text, {
      reply_parameters: { message_id: replyToMsgId, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
    });
  };
}

export function createBot(deps: BotDeps): Bot {
  const { token, botInfo, db, now, log, background, answers } = deps;
  // Every bot has a username; the notice and the mention of a question need it.
  if (!botInfo.username) throw new Error("getMe returned no username");
  const username: string = botInfo.username;
  const bot = new Bot(token, { botInfo, client: { fetch: deps.fetch } });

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
      await bot.api.sendMessage(chatId, noticeText(username));
      log("notice.sent", { groupId, chatId });
    });
  });

  const reply = replyIn(bot.api);

  // D53. Telegram retries an update until it gets 200: the question is unique by its message, and
  // the limit notice goes out only for a message stored the first time.
  async function takeQuestion(m: NonNullable<Context["message"]>, fresh: boolean) {
    const text = m.text ?? m.caption;
    if (!answers || text === undefined || !m.from) return;
    const question = questionOf(
      { text, replyToBot: m.reply_to_message?.from?.id === botInfo.id },
      username,
    );
    if (!question) return;
    const group = await db.system.findGroup(TgChatId.parse(m.chat.id));
    if (group?.state.status !== "active") return;
    const groupId = group.id;
    const r = await db.questions.enqueue(
      { groupId, tgUserId: m.from.id, tgChatId: m.chat.id, msgId: m.message_id, text: question },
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
