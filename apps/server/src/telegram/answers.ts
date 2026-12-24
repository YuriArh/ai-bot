import type { Database } from "@ai-chat/db";
import { AnswerQueue, type SqlRunner } from "@ai-chat/domain";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import type { Models } from "../models.ts";
import type { Reply } from "./reply.ts";

type Deps = {
  db: Database;
  analytics: SqlRunner;
  models: Models;
  reply: Reply;
  clock: Clock;
  log: Log;
};

export function answerQueue({ db, analytics, models, reply, clock, log }: Deps): AnswerQueue {
  return new AnswerQueue(
    {
      questions: db.questions,
      store: (groupId) => db.forGroup(groupId),
      sql: analytics,
      embedder: models.embedder,
      model: models.answering,
      reply,
      now: clock.now,
      answered: (q, a) =>
        log("question.answered", { groupId: q.groupId, reason: a.kind, ...a.trace }),
    },
    (q, error) => log("question.failed", { groupId: q.groupId, error }),
  );
}
