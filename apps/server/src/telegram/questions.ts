import type { Database } from "@ai-chat/db";
import { type AnswerQueue, LIMIT_TEXT, questionOf, TgChatId } from "@ai-chat/domain";
import type { Background } from "../background.ts";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import { type BotInfo, type GroupMessage, type TakeQuestion, usernameOf } from "./bot.ts";
import type { Reply } from "./reply.ts";

type Deps = {
  db: Database;
  answers: AnswerQueue;
  botInfo: BotInfo;
  reply: Reply;
  background: Background;
  clock: Clock;
  log: Log;
};

// D53. Telegram retries an update until it gets 200: the question is unique by its message, and
// the limit notice goes out only for a message stored the first time.
export function questionTaker(deps: Deps): TakeQuestion {
  const { db, clock, log } = deps;
  return async (m, fresh) => {
    const question = addressed(m, deps.botInfo);
    if (!question || !m.from) return;
    const group = await db.system.findGroup(TgChatId.parse(m.chat.id));
    if (group?.state.status !== "active") return;
    const r = await db.questions.enqueue(
      {
        groupId: group.id,
        tgUserId: m.from.id,
        tgChatId: m.chat.id,
        msgId: m.message_id,
        text: question,
      },
      clock.now(),
    );
    log("question.received", { groupId: group.id, reason: r.kind });
    if (r.kind === "queued") deps.answers.push(r.question);
    if (r.kind === "over-limit" && fresh) {
      deps.background.run("question.limit", () => deps.reply(m.chat.id, m.message_id, LIMIT_TEXT));
    }
  };
}

function addressed(m: GroupMessage, botInfo: BotInfo): string | undefined {
  const text = m.text ?? m.caption;
  if (text === undefined) return undefined;
  const replyToBot = m.reply_to_message?.from?.id === botInfo.id;
  return questionOf({ text, replyToBot }, usernameOf(botInfo));
}
