import type { Database } from "@ai-chat/db";
import { type GroupId, ingestUpdate } from "@ai-chat/domain";
import { Bot, type BotConfig, type Context } from "grammy";
import type { Background } from "../background.ts";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import { noticeText } from "./notice.ts";

export const ALLOWED_UPDATES: ("message" | "edited_message" | "my_chat_member")[] = [
  "message",
  "edited_message",
  "my_chat_member",
];

export type BotInfo = NonNullable<BotConfig<Context>["botInfo"]>;
export type GroupMessage = NonNullable<Context["message"]>;
export type TakeQuestion = (message: GroupMessage, fresh: boolean) => Promise<void>;

export type BotDeps = {
  token: string;
  /** From getMe at startup, so the first webhook request does not wait for the network. */
  botInfo: BotInfo;
  db: Database;
  clock: Clock;
  log: Log;
  background: Background;
  takeQuestion: TakeQuestion;
  fetch?: typeof globalThis.fetch | undefined;
};

export function createBot(deps: BotDeps): Bot {
  const { db, clock, log } = deps;
  const bot = new Bot(deps.token, { botInfo: deps.botInfo, client: { fetch: deps.fetch } });
  bot.on(ALLOWED_UPDATES, async (ctx) => {
    const r = await ingestUpdate(db.system, ctx.update, clock.now());
    if (r.kind === "skipped") {
      log("update.skipped", { updateId: r.updateId, chatId: r.chatId, reason: r.reason });
    } else if (r.kind === "stored" && r.decision === "save" && ctx.message) {
      await deps.takeQuestion(ctx.message, r.fresh);
    } else if (r.kind === "joined") {
      sendNotice(deps, bot, r.groupId, r.chatId);
    }
  });
  return bot;
}

// After the webhook answer: a failing send must not make Telegram retry the update.
function sendNotice(deps: BotDeps, bot: Bot, groupId: GroupId, chatId: number) {
  deps.background.run("notice", async () => {
    if (!(await deps.db.system.claimWelcome(groupId, deps.clock.now()))) return;
    await bot.api.sendMessage(chatId, noticeText(usernameOf(deps.botInfo)));
    deps.log("notice.sent", { groupId, chatId });
  });
}

/** Every bot has a username; the notice and the mention of a question need it. */
export function usernameOf(botInfo: BotInfo): string {
  if (!botInfo.username) throw new Error("getMe returned no username");
  return botInfo.username;
}
