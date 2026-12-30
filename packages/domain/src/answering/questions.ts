import type { GroupId } from "../ingest/ids.ts";
import type { Embedder } from "../labeling/embed.ts";
import type { ModelUsage } from "../labeling/label-window.ts";
import { isOverLabelingLimit, LABELING_LIMIT_NOTE } from "../labeling/limit.ts";
import { type Answer, AnswerFailed, type AnswerModel, answerQuestion } from "./agent.ts";
import { renderAnswer } from "./reply.ts";
import type { AnsweringStore } from "./store.ts";
import type { SqlRunner } from "./tools.ts";

/** Per calendar month (UTC), on top of the group's limit (D53). */
export const QUESTIONS_PER_PERSON = 30;
/** Per calendar month (UTC), D7. */
export const QUESTIONS_PER_GROUP = 100;
export const ANSWERING_AT_ONCE = 3;

export const LIMIT_TEXT = `Я бы ещё поотвечал, но вопросы на этот месяц кончились: у меня их ${QUESTIONS_PER_PERSON} на человека и ${QUESTIONS_PER_GROUP} на группу. 1-го числа продолжим!`;
export const FAILED_TEXT =
  "Ой, что-то у меня сломалось, и ответить не вышло. Спросите ещё раз чуть позже.";

// D57: no commands; a mention `@bot …` or a reply to the bot is a question.
export function questionOf(
  m: { text: string; replyToBot: boolean },
  botUsername: string,
): string | undefined {
  const mention = new RegExp(`(^|\\s)@${botUsername}\\b`, "i");
  if (!mention.test(m.text) && !m.replyToBot) return undefined;
  const question = m.text.replace(mention, " ").replace(/\s+/g, " ").trim();
  return question === "" ? undefined : question;
}

export type Question = {
  id: number;
  groupId: GroupId;
  tgUserId: number;
  tgChatId: number;
  msgId: number;
  text: string;
};

export interface QuestionStore {
  /** A repeat of the same message is a `duplicate`, even past the limit. */
  enqueue(
    q: Omit<Question, "id">,
    now: Date,
  ): Promise<
    { kind: "queued"; question: Question } | { kind: "over-limit" } | { kind: "duplicate" }
  >;
  /** waiting or running → running; false if it is already past that. */
  start(id: number): Promise<boolean>;
  /** running → sending with the reply text, written before the reply goes out. */
  sending(id: number, reply: string): Promise<void>;
  done(id: number, now: Date): Promise<void>;
  fail(id: number, error: string, now: Date): Promise<void>;
  /** Fails those left in `sending` (their reply may have gone out); returns the rest, oldest first. */
  recover(now: Date): Promise<Question[]>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
}

export type Reply = (chatId: number, replyToMsgId: number, text: string) => Promise<void>;

export type AnswerDeps = {
  questions: QuestionStore;
  store: (groupId: GroupId) => AnsweringStore;
  sql: SqlRunner;
  embedder: Embedder;
  model: AnswerModel;
  reply: Reply;
  now: () => Date;
  /** Numbers only, never text. */
  answered?: (q: Question, a: Pick<Answer, "kind" | "trace">) => void;
};

// The reply is written as `sending` before it goes out, so a crash never sends it twice. It goes
// to the question's own chat and message, whatever the model writes.
export async function handleQuestion(
  deps: AnswerDeps,
  q: Question,
): Promise<Answer["kind"] | "skipped"> {
  const { questions, now } = deps;
  if (!(await questions.start(q.id))) return "skipped";
  let answer: Answer | undefined;
  let failure: unknown;
  try {
    answer = await answerQuestion(
      {
        store: deps.store(q.groupId),
        sql: deps.sql,
        embedder: deps.embedder,
        model: deps.model,
        groupId: q.groupId,
        now,
      },
      { text: q.text, askerId: q.tgUserId },
    );
    for (const u of answer.usage) await questions.recordUsage(q.groupId, u, now());
  } catch (error) {
    failure = error;
    if (error instanceof AnswerFailed) {
      for (const u of error.usage) await questions.recordUsage(q.groupId, u, now());
    }
  }
  const text = answer ? await replyText(deps, q, answer) : FAILED_TEXT;
  await questions.sending(q.id, text);
  try {
    await deps.reply(q.tgChatId, q.msgId, text);
  } catch (error) {
    await questions.fail(q.id, `reply: ${String(error)}`, now());
    throw error;
  }
  if (!answer) {
    await questions.fail(q.id, String(failure), now());
    throw failure;
  }
  await questions.done(q.id, now());
  deps.answered?.(q, answer);
  return answer.kind;
}

async function replyText(deps: AnswerDeps, q: Question, a: Answer): Promise<string> {
  const now = deps.now();
  const overLimit = isOverLabelingLimit(await deps.store(q.groupId).labeledThisMonth(now));
  const note = overLimit ? `\n\n${LABELING_LIMIT_NOTE}` : "";
  return renderAnswer(a, { now, questionId: q.id, note });
}

export class AnswerQueue {
  readonly #deps: AnswerDeps;
  readonly #onError: (q: Question, error: unknown) => void;
  readonly #waiting: Question[] = [];
  #running = 0;
  readonly #idle: (() => void)[] = [];

  constructor(deps: AnswerDeps, onError: (q: Question, error: unknown) => void) {
    this.#deps = deps;
    this.#onError = onError;
  }

  push(q: Question): void {
    this.#waiting.push(q);
    this.#next();
  }

  drained(): Promise<void> {
    if (this.#running === 0 && this.#waiting.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.#idle.push(resolve));
  }

  #next(): void {
    while (this.#running < ANSWERING_AT_ONCE && this.#waiting.length > 0) {
      const q = this.#waiting.shift() as Question;
      this.#running += 1;
      handleQuestion(this.#deps, q)
        .catch((error: unknown) => this.#onError(q, error))
        .finally(() => {
          this.#running -= 1;
          this.#next();
          if (this.#running === 0 && this.#waiting.length === 0) {
            for (const resolve of this.#idle.splice(0)) resolve();
          }
        });
    }
  }
}
