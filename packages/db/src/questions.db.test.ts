// The questions table (D53): month limits, repeats, the order of statuses, recovery after a
// restart (test 18).

import { type GroupId, QUESTIONS_PER_GROUP, QUESTIONS_PER_PERSON } from "@ai-chat/domain";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fixtures, t0 } from "./fixtures.ts";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());
beforeEach(() => db.reset());
const { addGroup } = fixtures(db);

let msgId = 1;
const ask = (groupId: GroupId, tgUserId = 11, at = t0) =>
  db.questions.enqueue(
    { groupId, tgUserId, tgChatId: -1, msgId: msgId++, text: "что решили?" },
    at,
  );
const status = async (id: number) =>
  (await db.sql`select status from questions where id = ${id}`)[0]?.status;

describe("questions", () => {
  it("queues a question once, however often Telegram sends it", async () => {
    const g = await addGroup(-1);
    const q = { groupId: g, tgUserId: 11, tgChatId: -1, msgId: 500, text: "что решили?" };
    expect(await db.questions.enqueue(q, t0)).toMatchObject({ kind: "queued" });
    expect(await db.questions.enqueue(q, t0)).toEqual({ kind: "duplicate" });
  });

  it("stops a person at 30 a month and starts again next month", async () => {
    const g = await addGroup(-1);
    for (let i = 0; i < QUESTIONS_PER_PERSON; i++) await ask(g);
    expect(await ask(g)).toEqual({ kind: "over-limit" });
    expect(await ask(g, 12)).toMatchObject({ kind: "queued" });
    expect(await ask(g, 11, new Date("2027-01-01T00:00:00Z"))).toMatchObject({ kind: "queued" });
  });

  it("stops the group at 100 a month", async () => {
    const g = await addGroup(-1);
    for (let i = 0; i < QUESTIONS_PER_GROUP; i++) await ask(g, 1000 + Math.floor(i / 10));
    expect(await ask(g, 5000)).toEqual({ kind: "over-limit" });
    expect(await ask(await addGroup(-2), 5000)).toMatchObject({ kind: "queued" });
  });

  it("moves waiting → running → sending → done, and never back", async () => {
    const g = await addGroup(-1);
    const r = await ask(g);
    if (r.kind !== "queued") throw new Error("not queued");
    const id = r.question.id;
    expect(await db.questions.start(id)).toBe(true);
    await db.questions.sending(id, "ответ");
    expect(await db.questions.start(id)).toBe(false);
    await db.questions.done(id, t0);
    expect(await status(id)).toBe("done");
    await db.questions.fail(id, "late", t0);
    expect(await status(id)).toBe("done");
  });

  it("after a restart, returns waiting and running questions and fails those mid-reply (test 18)", async () => {
    const g = await addGroup(-1);
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await ask(g);
      if (r.kind === "queued") ids.push(r.question.id);
    }
    const [waiting, running, sending, done] = ids as [number, number, number, number];
    await db.questions.start(running);
    await db.questions.start(sending);
    await db.questions.sending(sending, "ответ");
    await db.questions.start(done);
    await db.questions.sending(done, "ответ");
    await db.questions.done(done, t0);

    const back = await db.questions.recover(t0);
    expect(back.map((q) => q.id)).toEqual([waiting, running]);
    expect(await status(sending)).toBe("failed");
    expect(await status(done)).toBe("done");
  });
});
