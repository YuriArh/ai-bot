import type { GroupId } from "../ingest/ids.ts";
import type { Embedder } from "../labeling/embed.ts";
import type { ModelUsage } from "../labeling/label-window.ts";
import { type Answer, AnswerFailed, type AnswerModel, answerQuestion } from "./agent.ts";
import { renderAnswer } from "./reply.ts";
import type { AnsweringStore } from "./store.ts";
import type { SqlRunner } from "./tools.ts";

/** Questions a person may ask in one group per calendar month (UTC), on top of the group's (D53). */
export const QUESTIONS_PER_PERSON = 30;
/** Questions per group per calendar month (UTC) (D7). */
export const QUESTIONS_PER_GROUP = 100;
/** Questions answered at once in the whole process (D53). */
export const ANSWERING_AT_ONCE = 3;

export const LIMIT_TEXT =
  "Лимит вопросов в этом месяце исчерпан: 30 на человека и 100 на группу. Он обнулится 1-го числа.";
export const FAILED_TEXT = "Не получилось ответить. Попробуйте спросить ещё раз позже.";

/** What a message to the bot asks for. */
export type Ask = { kind: "question"; text: string } | { kind: "decisions" };

/**
 * Is a group message addressed to the bot (D53)? A mention `@bot …` or a reply to one of the
 * bot's messages is a question; `/решения` lists the latest decisions and tasks without the model.
 */
export function askOf(
  m: { text: string; replyToBot: boolean },
  botUsername: string,
): Ask | undefined {
  const text = m.text.trim();
  const command = /^\/решения(@\S+)?(\s|$)/i.exec(text);
  if (command && (!command[1] || command[1].toLowerCase() === `@${botUsername.toLowerCase()}`)) {
    return { kind: "decisions" };
  }
  const mention = new RegExp(`(^|\\s)@${botUsername}\\b`, "i");
  if (!mention.test(text) && !m.replyToBot) return undefined;
  const question = text.replace(mention, " ").replace(/\s+/g, " ").trim();
  return question === "" ? undefined : { kind: "question", text: question };
}

export type Question = {
  id: number;
  groupId: GroupId;
  tgUserId: number;
  tgChatId: number;
  msgId: number;
  text: string;
};

/** The `questions` table (D53); the database adapter implements it. */
export interface QuestionStore {
  /**
   * Writes a question as waiting unless the asker or the group is over the month's limit.
   * A repeat of the same message returns `duplicate`.
   */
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
  /**
   * After a restart: questions left in `sending` are failed (their reply may have gone out), and
   * those `waiting` or `running` are returned, oldest first, to be answered.
   */
  recover(now: Date): Promise<Question[]>;
  recordUsage(groupId: GroupId, usage: ModelUsage, now: Date): Promise<void>;
}

/** Sends a reply to a message in a chat; the Telegram adapter implements it. */
export type Reply = (chatId: number, replyToMsgId: number, text: string) => Promise<void>;

export type AnswerDeps = {
  questions: QuestionStore;
  store: (groupId: GroupId) => AnsweringStore;
  sql: SqlRunner;
  embedder: Embedder;
  model: AnswerModel;
  reply: Reply;
  now: () => Date;
  /** Called once per answered question, with numbers only (no text): the server logs it. */
  answered?: (q: Question, a: Pick<Answer, "kind" | "trace">) => void;
};

/**
 * Answers one queued question and replies to it once: the reply text is written as `sending`
 * before it is sent, so a crash after that never sends it twice. Where the reply goes is the
 * question's own chat and message; nothing the model writes changes it.
 */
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
  const text = answer ? renderAnswer(answer) : FAILED_TEXT;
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

/** Days `/решения` looks back, and how many it lists (D53). */
export const DECISIONS_DAYS = 30;
export const DECISIONS_SHOWN = 10;

/** `/решения`: the latest decisions and tasks of 30 days, from the cards, without the model. */
export async function decisionsText(store: AnsweringStore, now: Date): Promise<string> {
  const since = new Date(now.getTime() - DECISIONS_DAYS * 24 * 60 * 60 * 1000);
  const [decisions, tasks] = await Promise.all([
    store.cards({ type: "decision", since, limit: DECISIONS_SHOWN }),
    store.cards({ type: "task", since, limit: DECISIONS_SHOWN }),
  ]);
  const rows = [...decisions.rows, ...tasks.rows]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
    .slice(0, DECISIONS_SHOWN);
  if (rows.length === 0) return `За ${DECISIONS_DAYS} дней решений и задач не найдено.`;
  const line = (c: (typeof rows)[number]) => {
    const day = c.createdAt.toISOString().slice(0, 10);
    if (c.type === "decision") return `— ${day} решение: ${c.summary}`;
    const due = c.due ? `, срок ${c.due}` : "";
    const done = c.taskStatus === "done" ? " (сделано)" : "";
    return `— ${day} задача: ${c.summary}${due}${done}`;
  };
  return [`Решения и задачи за ${DECISIONS_DAYS} дней:`, ...rows.map(line)].join("\n");
}

/** Runs queued questions, at most `ANSWERING_AT_ONCE` at a time, in the order they came. */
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

  /** Resolves when nothing is waiting or running (tests, shutdown). */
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
