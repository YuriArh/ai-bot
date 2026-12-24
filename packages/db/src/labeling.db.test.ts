// Labeling storage against the real database: windows, leases, relabeling, cleanup (ADR-0014).

import {
  type GroupId,
  ingestUpdate,
  LABELED_PER_GROUP,
  type LabelingPlan,
  type PlannedCard,
  retentionCutoff,
  type Window,
} from "@ai-chat/domain";
import { botMembership, editedMessage, migration, textMessage } from "@ai-chat/domain/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());
beforeEach(() => db.reset());

const t0 = new Date("2026-12-01T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const meta = { model: "test-model", promptVersion: "labeling-test" };

const group = { id: -5001 };
const ann = { id: 11, first_name: "Аня" };
const bot = { id: 99 };

async function addGroup(chat: { id: number; type?: "group" | "supergroup" } = group, when = t0) {
  const r = await ingestUpdate(
    db.system,
    botMembership({ chat, by: ann, bot, from: "left", to: "member", at: when }),
    when,
  );
  if (r.kind !== "joined") throw new Error("not joined");
  return r.groupId;
}
let msgId = 1;
async function say(text: string, when: Date, chat: { id: number } = group, extra = {}) {
  const id = msgId++;
  await ingestUpdate(
    db.system,
    textMessage({ chat, from: ann, msgId: id, text, at: when, extra }),
    when,
  );
  return id;
}

/** Every new message of the window into one topic, with one decision citing the first of them. */
function onePlan(
  w: Window,
  opts: { existingId?: number | null; card?: Partial<PlannedCard> } = {},
) {
  const own = w.messages.filter((m) => !m.isContext).map((m) => m.id);
  const plan: LabelingPlan = {
    topics: [
      {
        existingId: opts.existingId ?? null,
        title: "Поставка",
        summary: "Решили брать у Сидорова",
        entities: ["Сидоров"],
        section: "Поставки",
        messageIds: own,
      },
    ],
    cards: [
      {
        type: "decision",
        topic: 0,
        summary: "Берём у Сидорова",
        people: [ann.id],
        messageIds: [own[0] as Window["messages"][number]["id"]],
        due: null,
        sharpness: null,
        ...opts.card,
      },
    ],
    closeCards: [],
    replaceCards: [],
    dropped: [],
  };
  return plan;
}

async function claim(now: Date) {
  return db.labeling.claimNextWindow(now);
}
async function claimOrFail(now: Date) {
  const w = await claim(now);
  if (!w) throw new Error("no window");
  return w;
}
const rows = {
  topics: (g: GroupId) =>
    db.sql`select id::int, title, summary from topics where group_id = ${g} order by id`,
  cards: (g: GroupId) =>
    db.sql`select id::int, chunk_id::int, summary, replaced_by::int, task_status from cards
      where group_id = ${g} order by id`,
  assigned: (g: GroupId) =>
    db.sql`select count(*)::int as n from message_topics where group_id = ${g} and topic_id is not null`,
};

describe("when a window is taken", () => {
  it("waits for 10 minutes of quiet, then takes the new messages in order", async () => {
    const g = await addGroup();
    await say("берём у Сидорова?", at(1));
    await say("да", at(2));
    expect(await claim(at(5))).toBeUndefined();
    const w = await claimOrFail(at(12));
    expect(w.groupId).toBe(g);
    expect(w.messages.map((m) => [m.text, m.isContext, m.authorName])).toEqual([
      ["берём у Сидорова?", false, "Аня"],
      ["да", false, "Аня"],
    ]);
  });

  it("takes 50 at once without waiting, and the rest in the next window", async () => {
    await addGroup();
    for (let i = 0; i < 52; i++) await say(`сообщение ${i}`, at(1));
    const w = await claimOrFail(at(1));
    expect(w.messages).toHaveLength(50);
    expect(await claim(at(1))).toBeUndefined(); // one window of a group at a time
    expect(await db.labeling.saveLabeling(w, onePlan(w), meta, at(2))).toBe(true);
    const next = await claimOrFail(at(31));
    expect(next.messages.filter((m) => !m.isContext)).toHaveLength(2);
    expect(next.messages.filter((m) => m.isContext)).toHaveLength(8);
  });

  it("does not label a group nobody asked anything in for 14 days (test 10)", async () => {
    await addGroup(group, at(-15 * 24 * 60));
    await say("привет", at(1));
    expect(await claim(at(60))).toBeUndefined();
  });

  it("labels a sleeping group again once someone asks the bot a question (D47)", async () => {
    const g = await addGroup(group, at(-15 * 24 * 60));
    await say("привет", at(1));
    await db.questions.enqueue(
      { groupId: g, tgUserId: 11, tgChatId: group.id, msgId: 9000, text: "что решили?" },
      at(2),
    );
    expect(await claim(at(60))).toBeDefined();
  });

  it("maps a reply to the message it answers when that message is in the window", async () => {
    await addGroup();
    const q = await say("кто едет?", at(1));
    await say("я", at(2), group, {
      reply_to_message: { message_id: q, date: 0, chat: { id: group.id, type: "group" } },
    });
    const w = await claimOrFail(at(15));
    expect(w.messages[1]?.replyTo).toBe(w.messages[0]?.id);
  });
});

describe("saving a window", () => {
  it("writes topics, assignments and cards, and counts the messages once", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    expect(await db.labeling.saveLabeling(w, onePlan(w), meta, at(16))).toBe(true);
    expect(await rows.topics(g)).toMatchObject([{ title: "Поставка" }]);
    expect(await rows.cards(g)).toMatchObject([{ summary: "Берём у Сидорова" }]);
    expect(await rows.assigned(g)).toEqual([{ n: 1 }]);
    // The same claim saved twice: the second finds the lease gone and writes nothing (test 20).
    expect(await db.labeling.saveLabeling(w, onePlan(w), meta, at(17))).toBe(false);
    expect(await rows.cards(g)).toHaveLength(1);
    const [u] = await db.sql`select labeled_messages::int as n from usage where group_id = ${g}`;
    expect(u?.n).toBe(1);
  });

  it("lets a message be saved while its group's window is being labeled", async () => {
    await addGroup();
    await say("первое", at(1));
    const w = await claimOrFail(at(15));
    const saving = say("пока размечается", at(16));
    await expect(Promise.race([saving, timeout(2000)])).resolves.toBeTypeOf("number");
    expect(await db.labeling.saveLabeling(w, onePlan(w), meta, at(17))).toBe(true);
  });

  it("shows the next window the topic so far and lets it continue the topic", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const w1 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(16));
    await say("Сидоров привёз", at(60));
    const w2 = await claimOrFail(at(75));
    expect(w2.sections).toEqual(["Поставки"]);
    expect(w2.memory).toMatchObject([
      { title: "Поставка", cards: [{ summary: "Берём у Сидорова" }] },
    ]);
    const topicId = w2.memory[0]?.id ?? null;
    await db.labeling.saveLabeling(
      w2,
      onePlan(w2, { existingId: topicId, card: { summary: "Привёз" } }),
      meta,
      at(76),
    );
    expect(await rows.topics(g)).toHaveLength(1);
    expect(await rows.assigned(g)).toEqual([{ n: 2 }]);
  });

  it("refuses a save after the lease ran out and someone else took the window", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const first = await claimOrFail(at(15));
    const again = await claimOrFail(at(21)); // the 5-minute lease ran out
    expect(again.chunkId).toBe(first.chunkId);
    expect(await db.labeling.saveLabeling(first, onePlan(first), meta, at(22))).toBe(false);
    expect(await db.labeling.saveLabeling(again, onePlan(again), meta, at(22))).toBe(true);
    expect(await rows.cards(g)).toHaveLength(1);
  });

  it("retries a failed window at its retry time, and never when given up", async () => {
    await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    await db.labeling.failWindow(w, "bad answer", at(25));
    expect(await claim(at(20))).toBeUndefined();
    const again = await claimOrFail(at(25));
    expect(again).toMatchObject({ chunkId: w.chunkId, attempts: 1 });
    await db.labeling.failWindow(again, "bad answer", null);
    expect(await claim(at(10_000))).toBeUndefined();
  });
});

describe("the month's labeling limit (test 17)", () => {
  it("opens no window in a group over 20 000 labeled messages until the next month", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    await db.sql`insert into usage (group_id, day, labeled_messages)
      values (${g}, '2026-11-30', ${LABELED_PER_GROUP}), (${g}, '2026-12-01', ${LABELED_PER_GROUP - 1})`;
    expect(await claim(at(15))).toBeDefined();
  });

  it("stops at the limit, edits and retries too, and starts again on the 1st", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    await db.labeling.failWindow(w, "bad answer", at(25));
    await say("ещё", at(30));
    await db.sql`insert into usage (group_id, day, labeled_messages)
      values (${g}, '2026-12-01', ${LABELED_PER_GROUP})`;
    expect(await claim(at(60))).toBeUndefined();
    expect(await db.forGroup(g).labeledThisMonth(at(60))).toBe(LABELED_PER_GROUP);
    expect(await db.forGroup(g).labeledThisMonth(new Date("2026-11-15T00:00:00Z"))).toBe(0);
    // Nothing waits as far as /health is concerned: the group is stopped on purpose.
    expect(await db.labeling.oldestWaiting(at(120))).toBeUndefined();
    const nextMonth = new Date("2027-01-01T00:00:00Z");
    expect(await db.forGroup(g).labeledThisMonth(nextMonth)).toBe(0);
    // A month on, the group sleeps (D47) unless someone asks the bot.
    await db.questions.enqueue(
      { groupId: g, tgUserId: 11, tgChatId: group.id, msgId: 9000, text: "что решили?" },
      nextMonth,
    );
    expect(await claim(nextMonth)).toMatchObject({ chunkId: w.chunkId });
  });
});

describe("what /health sees waiting (test 21)", () => {
  it("is nothing without groups, then the oldest waiting message, taken or not", async () => {
    expect(await db.labeling.oldestWaiting(at(0))).toBeUndefined();
    const g = await addGroup();
    expect(await db.labeling.oldestWaiting(at(1))).toBeUndefined();
    await say("берём у Сидорова", at(1));
    await say("да", at(2));
    expect(await db.labeling.oldestWaiting(at(5))).toEqual(at(1));
    // Retries take the window again and again: its messages still wait from when they were sent.
    const w = await claimOrFail(at(15));
    await db.labeling.failWindow(w, "bad answer", at(25));
    const again = await claimOrFail(at(25));
    await db.labeling.failWindow(again, "bad answer", null);
    expect(await db.labeling.oldestWaiting(at(200))).toEqual(at(1));
    await db.sql`update chunks set status = 'done', retry_at = null where group_id = ${g}`;
    expect(await db.labeling.oldestWaiting(at(200))).toBeUndefined();
  });

  it("keeps a given-up window waiting from its first message while later windows are saved", async () => {
    await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    await db.labeling.failWindow(w, "bad answer", null);
    await say("ещё", at(20));
    const next = await claimOrFail(at(35));
    await db.labeling.saveLabeling(next, onePlan(next), meta, at(36));
    expect(await db.labeling.oldestWaiting(at(37))).toEqual(at(1));
  });

  it("counts a backlog being worked through from the last saved window", async () => {
    await addGroup();
    for (let i = 0; i < 120; i++) await say(`сообщение ${i}`, at(1));
    const w = await claimOrFail(at(100));
    expect(await db.labeling.oldestWaiting(at(101))).toEqual(at(1));
    await db.labeling.saveLabeling(w, onePlan(w), meta, at(102));
    expect(await db.labeling.oldestWaiting(at(103))).toEqual(at(102));
  });

  it("ignores a group that is not labeled (D47), and counts its backlog from the waking question", async () => {
    const g = await addGroup(group, at(-15 * 24 * 60));
    await say("привет", at(1));
    expect(await db.labeling.oldestWaiting(at(120))).toBeUndefined();
    await db.questions.enqueue(
      { groupId: g, tgUserId: 11, tgChatId: group.id, msgId: 9000, text: "что решили?" },
      at(120),
    );
    expect(await db.labeling.oldestWaiting(at(121))).toEqual(at(120));
  });

  it("counts the backlog of a group let go on the 1st from the 1st", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    await db.sql`insert into usage (group_id, day, labeled_messages)
      values (${g}, '2026-12-01', ${LABELED_PER_GROUP})`;
    const nextMonth = new Date("2027-01-01T00:00:00Z");
    await db.questions.enqueue(
      { groupId: g, tgUserId: 11, tgChatId: group.id, msgId: 9000, text: "что решили?" },
      at(2),
    );
    await db.sql`update groups set joined_at = ${nextMonth} where id = ${g}`;
    expect(await db.labeling.oldestWaiting(new Date("2027-01-01T00:05:00Z"))).toEqual(nextMonth);
  });
});

describe("retention (test 19)", () => {
  it("deletes messages older than 12 months unless a card cites them, then empty topics", async () => {
    const g = await addGroup();
    const cited = await say("берём у Сидорова", at(1));
    await say("ок", at(2));
    const w1 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(16));
    await say("погода хорошая", at(20));
    const w2 = await claimOrFail(at(35));
    await db.labeling.saveLabeling(w2, { ...onePlan(w2), cards: [] }, meta, at(36));
    await db.questions.enqueue(
      { groupId: g, tgUserId: 11, tgChatId: group.id, msgId: 9000, text: "что решили?" },
      at(40),
    );
    const now = new Date("2027-12-01T11:00:00Z");
    const fresh = await say("новое", new Date("2027-11-30T10:00:00Z"));
    // A window being labeled now keeps its messages, however old.
    const busy = await say("в работе", at(50));
    await db.sql`update groups set joined_at = ${now} where id = ${g}`;
    const w3 = await claimOrFail(now);
    expect(w3.messages.filter((m) => !m.isContext).map((m) => m.text)).toEqual([
      "в работе",
      "новое",
    ]);

    expect(await db.system.deleteExpiredMessages(retentionCutoff(now))).toEqual({
      messages: 2,
      topics: 1,
      questions: 1,
    });
    const left =
      await db.sql`select msg_id::int from messages where group_id = ${g} order by msg_id`;
    expect(left.map((r) => r.msg_id)).toEqual([cited, fresh, busy]);
    expect(await rows.topics(g)).toHaveLength(1);
    expect(await rows.cards(g)).toHaveLength(1);
    const [q] = await db.sql`select count(*)::int as n from questions`;
    expect(q?.n).toBe(0);
    const [w] = await db.sql`select count(*)::int as n from chunks where group_id = ${g}`;
    expect(w?.n).toBe(2); // the cited message's window and the running one stay; the emptied goes
    // A second run finds nothing more to delete.
    expect(await db.system.deleteExpiredMessages(retentionCutoff(now))).toEqual({
      messages: 0,
      topics: 0,
      questions: 0,
    });
  });
});

describe("labeling again after an edit (test 7)", () => {
  it("relabels the edited window and replaces only its own cards", async () => {
    const g = await addGroup();
    const m1 = await say("берём у Сидорова", at(1));
    const w1 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(16));
    await say("и ещё у Петрова", at(60));
    const w2 = await claimOrFail(at(75));
    await db.labeling.saveLabeling(
      w2,
      onePlan(w2, { card: { summary: "Петров тоже" } }),
      meta,
      at(76),
    );

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(1),
        editedAt: at(80),
      }),
      at(80),
    );
    const again = await claimOrFail(at(81));
    expect(again.chunkId).toBe(w1.chunkId);
    expect(again.messages.find((m) => !m.isContext)?.text).toBe("берём у Иванова");
    // Neither its own card (about to be replaced) nor the later window's is offered as memory.
    expect(again.memory).toEqual([]);
    await db.labeling.saveLabeling(
      again,
      onePlan(again, { card: { summary: "Берём у Иванова" } }),
      meta,
      at(82),
    );

    expect((await rows.cards(g)).map((c) => c.summary).sort()).toEqual([
      "Берём у Иванова",
      "Петров тоже",
    ]);
    expect(await rows.assigned(g)).toEqual([{ n: 2 }]);
    expect(await claim(at(83))).toBeUndefined();
  });

  it("deletes a topic left without messages, and brings back a card it had replaced", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const w1 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(16));
    const [old] = await rows.cards(g);
    const m2 = await say("нет, у Петрова", at(60));
    const w2 = await claimOrFail(at(75));
    const replacing = onePlan(w2, { card: { summary: "Берём у Петрова" } });
    replacing.replaceCards = [{ cardId: old?.id as number, by: 0 }];
    await db.labeling.saveLabeling(w2, replacing, meta, at(76));
    expect((await rows.cards(g)).find((c) => c.id === old?.id)?.replaced_by).not.toBeNull();

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m2,
        text: "обед?",
        at: at(60),
        editedAt: at(90),
      }),
      at(90),
    );
    const again = await claimOrFail(at(91));
    const lunch = onePlan(again);
    lunch.topics = [{ ...(lunch.topics[0] as LabelingPlan["topics"][number]), title: "Обед" }];
    lunch.cards = [];
    await db.labeling.saveLabeling(again, lunch, meta, at(92));
    expect((await rows.cards(g)).map((c) => [c.summary, c.replaced_by])).toEqual([
      ["Берём у Сидорова", null],
    ]);
    expect((await rows.topics(g)).map((t) => t.title)).toEqual(["Поставка", "Обед"]);
  });
});

describe("review fixes", () => {
  it("shows a relabeled window only the topics open by its last message (D48)", async () => {
    await addGroup();
    const titled = (w: Window, title: string) => {
      const p = onePlan(w);
      p.topics = [{ ...(p.topics[0] as LabelingPlan["topics"][number]), title }];
      return p;
    };
    await say("что на складе?", at(1));
    const w0 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w0, titled(w0, "Склад"), meta, at(16));
    const m1 = await say("берём у Сидорова", at(60));
    const w1 = await claimOrFail(at(75));
    await db.labeling.saveLabeling(w1, titled(w1, "Поставка"), meta, at(76));
    await say("кто на обед?", at(120));
    const w2 = await claimOrFail(at(135));
    await db.labeling.saveLabeling(w2, titled(w2, "Обед"), meta, at(136));

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(60),
        editedAt: at(140),
      }),
      at(140),
    );
    const again = await claimOrFail(at(141));
    expect(again.chunkId).toBe(w1.chunkId);
    // Not "Обед" (began later), not "Поставка" (made by this very window): as on its first run.
    expect(again.memory.map((t) => t.title)).toEqual(["Склад"]);
  });

  it("relabels a window after an edit that arrives once the window was read", async () => {
    await addGroup();
    const m1 = await say("берём у Сидорова", at(1));
    const w1 = await claimOrFail(at(15));
    // Edited at 14 by Telegram's clock, delivered at 16: after the window read the old text.
    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(1),
        editedAt: at(14),
      }),
      at(16),
    );
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(17));
    const again = await claimOrFail(at(18));
    expect(again.chunkId).toBe(w1.chunkId);
    expect(again.messages[0]?.text).toBe("берём у Иванова");
  });

  it("does not show a relabeled window the cards later windows added to an earlier topic", async () => {
    const g = await addGroup();
    await say("что на складе?", at(1));
    const w0 = await claimOrFail(at(15));
    await db.labeling.saveLabeling(
      w0,
      onePlan(w0, { card: { summary: "Склад пуст" } }),
      meta,
      at(16),
    );
    const store = (await rows.topics(g))[0]?.id as number;
    const m1 = await say("берём у Сидорова", at(60));
    const w1 = await claimOrFail(at(75));
    await db.labeling.saveLabeling(
      w1,
      onePlan(w1, { existingId: store, card: { summary: "Сидоров" } }),
      meta,
      at(76),
    );
    await say("склад заполнили", at(120));
    const w2 = await claimOrFail(at(135));
    await db.labeling.saveLabeling(
      w2,
      onePlan(w2, { existingId: store, card: { summary: "Склад полон" } }),
      meta,
      at(136),
    );

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(60),
        editedAt: at(140),
      }),
      at(140),
    );
    const again = await claimOrFail(at(141));
    expect(again.chunkId).toBe(w1.chunkId);
    expect(again.memory.flatMap((t) => t.cards.map((c) => c.summary))).toEqual(["Склад пуст"]);
  });

  it("relabels a window when an edit is stored after the window read the message", async () => {
    await addGroup();
    const m1 = await say("берём у Сидорова", at(1));
    // The edit took its clock reading before the claim, and is written after the claim read.
    const w1 = await claimOrFail(at(15));
    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(1),
        editedAt: at(14),
      }),
      at(14),
    );
    await db.labeling.saveLabeling(w1, onePlan(w1), meta, at(17));
    const again = await claimOrFail(at(18));
    expect(again.chunkId).toBe(w1.chunkId);
    expect(again.messages[0]?.text).toBe("берём у Иванова");
  });

  it("shows a relabeled window the cards as they were before it closed or replaced them", async () => {
    const g = await addGroup();
    await say("Петя, закажи цемент", at(1));
    await say("берём у Сидорова", at(2));
    const w0 = await claimOrFail(at(15));
    const first = onePlan(w0, { card: { type: "task", summary: "Заказать цемент" } });
    first.cards.push({
      ...(first.cards[0] as PlannedCard),
      type: "decision",
      summary: "Берём у Сидорова",
    });
    await db.labeling.saveLabeling(w0, first, meta, at(16));
    const [task, decision] = await rows.cards(g);
    const topic = (await rows.topics(g))[0]?.id as number;

    const m1 = await say("сделал, и берём у Петрова", at(60));
    const w1 = await claimOrFail(at(75));
    const second = onePlan(w1, { existingId: topic, card: { summary: "Берём у Петрова" } });
    second.closeCards = [task?.id as number];
    second.replaceCards = [{ cardId: decision?.id as number, by: 0 }];
    await db.labeling.saveLabeling(w1, second, meta, at(76));

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "сделал, и берём у Петрова!",
        at: at(60),
        editedAt: at(80),
      }),
      at(80),
    );
    const again = await claimOrFail(at(81));
    expect(again.chunkId).toBe(w1.chunkId);
    expect(again.memory[0]?.cards.map((c) => [c.summary, c.status]).sort()).toEqual([
      ["Берём у Сидорова", null],
      ["Заказать цемент", "open"],
    ]);
  });

  it("keeps what a later window closed or replaced when an earlier window is relabeled", async () => {
    const g = await addGroup();
    await say("Петя, закажи цемент", at(1));
    await say("берём у Сидорова", at(2));
    const w0 = await claimOrFail(at(15));
    const first = onePlan(w0, { card: { type: "task", summary: "Заказать цемент" } });
    first.cards.push({
      ...(first.cards[0] as PlannedCard),
      type: "decision",
      summary: "Берём у Сидорова",
    });
    await db.labeling.saveLabeling(w0, first, meta, at(16));
    const [task, decision] = await rows.cards(g);
    const topic = (await rows.topics(g))[0]?.id as number;

    const m1 = await say("а цемент какой марки?", at(60));
    const w1 = await claimOrFail(at(75));
    const middle = onePlan(w1, { existingId: topic });
    middle.cards = [];
    await db.labeling.saveLabeling(w1, middle, meta, at(76));

    await say("заказал, и берём у Петрова", at(120));
    const w2 = await claimOrFail(at(135));
    const later = onePlan(w2, { existingId: topic, card: { summary: "Берём у Петрова" } });
    later.closeCards = [task?.id as number];
    later.replaceCards = [{ cardId: decision?.id as number, by: 0 }];
    await db.labeling.saveLabeling(w2, later, meta, at(136));
    const petrov = (await rows.cards(g)).find((c) => c.summary === "Берём у Петрова")?.id;

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "берём у Иванова",
        at: at(60),
        editedAt: at(140),
      }),
      at(140),
    );
    const again = await claimOrFail(at(141));
    expect(again.chunkId).toBe(w1.chunkId);
    // As it stood before w1: the task open, the decision current.
    expect(again.memory[0]?.cards.map((c) => [c.summary, c.status]).sort()).toEqual([
      ["Берём у Сидорова", null],
      ["Заказать цемент", "open"],
    ]);
    // w1 now replaces the decision too; w2's later replacement and close still stand.
    const relabel = onePlan(again, { existingId: topic, card: { summary: "Берём у Иванова" } });
    relabel.replaceCards = [{ cardId: decision?.id as number, by: 0 }];
    relabel.closeCards = [task?.id as number];
    await db.labeling.saveLabeling(again, relabel, meta, at(142));
    const after = await rows.cards(g);
    expect(after.find((c) => c.id === decision?.id)?.replaced_by).toBe(petrov);
    expect(after.find((c) => c.id === task?.id)?.task_status).toBe("done");
    const [closer] =
      await db.sql`select closed_by_chunk_id::int as chunk from cards where id = ${task?.id as number}`;
    expect(closer?.chunk).toBe(w2.chunkId);
  });

  it("sends a later window back to labeling when the cards it closed or replaced are remade", async () => {
    const g = await addGroup();
    const m1 = await say("Петя, закажи цемент, и берём у Сидорова", at(1));
    const w1 = await claimOrFail(at(15));
    const first = onePlan(w1, { card: { type: "task", summary: "Заказать цемент" } });
    first.cards.push({
      ...(first.cards[0] as PlannedCard),
      type: "decision",
      summary: "Берём у Сидорова",
    });
    await db.labeling.saveLabeling(w1, first, meta, at(16));
    const [task, decision] = await rows.cards(g);
    const topic = (await rows.topics(g))[0]?.id as number;

    await say("заказал, и берём у Петрова", at(60));
    const w2 = await claimOrFail(at(75));
    const later = onePlan(w2, { existingId: topic, card: { summary: "Берём у Петрова" } });
    later.closeCards = [task?.id as number];
    later.replaceCards = [{ cardId: decision?.id as number, by: 0 }];
    await db.labeling.saveLabeling(w2, later, meta, at(76));

    await ingestUpdate(
      db.system,
      editedMessage({
        chat: group,
        from: ann,
        msgId: m1,
        text: "Петя, закажи цемент, и берём у Сидорова!",
        at: at(1),
        editedAt: at(80),
      }),
      at(80),
    );
    const again = await claimOrFail(at(81));
    expect(again.chunkId).toBe(w1.chunkId);
    await db.labeling.saveLabeling(again, first, meta, at(82));
    // w1's cards are new rows now; w2 decides again whether it closes and replaces them.
    const next = await claimOrFail(at(83));
    expect(next.chunkId).toBe(w2.chunkId);
    expect(next.memory[0]?.cards.map((c) => [c.summary, c.status]).sort()).toEqual([
      ["Берём у Сидорова", null],
      ["Заказать цемент", "open"],
    ]);
    const [remadeTask, remadeDecision] = (await rows.cards(g)).filter(
      (c) => c.chunk_id === w1.chunkId,
    );
    const decided = onePlan(next, { existingId: topic, card: { summary: "Берём у Петрова" } });
    decided.closeCards = [remadeTask?.id as number];
    decided.replaceCards = [{ cardId: remadeDecision?.id as number, by: 0 }];
    await db.labeling.saveLabeling(next, decided, meta, at(84));
    // The flag was cleared when w2 was taken: nothing is due any more, now or after the lease.
    expect(await claim(at(85))).toBeUndefined();
    expect(await claim(at(200))).toBeUndefined();
    const after = await rows.cards(g);
    expect(after.find((c) => c.id === remadeTask?.id)?.task_status).toBe("done");
    expect(after.find((c) => c.id === remadeDecision?.id)?.replaced_by).not.toBeNull();
  });

  it("starts counting failures again after a window is saved", async () => {
    await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    await db.labeling.failWindow(w, "bad answer", at(25));
    const again = await claimOrFail(at(25));
    await db.labeling.saveLabeling(again, onePlan(again), meta, at(26));
    const [row] = await db.sql`select attempts::int from chunks where id = ${w.chunkId}`;
    expect(row?.attempts).toBe(0);
  });
});

describe("cleanup (test 5)", () => {
  it("deletes windows, topics, cards and usage with the group", async () => {
    const g = await addGroup();
    await say("берём у Сидорова", at(1));
    const w = await claimOrFail(at(15));
    await db.labeling.saveLabeling(w, onePlan(w), meta, at(16));
    await db.sql`delete from groups where id = ${g}`;
    const [left] = await db.sql`select
      (select count(*) from chunks) + (select count(*) from topics) + (select count(*) from cards)
      + (select count(*) from message_topics) + (select count(*) from sections)
      + (select count(*) from usage) as n`;
    expect(Number(left?.n)).toBe(0);
  });

  it("relabels the messages of a group folded in by a supergroup migration", async () => {
    const g = await addGroup();
    const supergroup = { id: -1005001, type: "supergroup" as const };
    await addGroup(supergroup, at(2)); // Telegram reported the new chat before the migration
    await say("в супергруппе", at(3), supergroup);
    const w = await claimOrFail(at(15));
    expect(w.groupId).not.toBe(g);
    await db.labeling.saveLabeling(w, onePlan(w), meta, at(16));

    await ingestUpdate(
      db.system,
      migration({ fromChatId: group.id, toChatId: supergroup.id, by: ann, at: at(20) }).inOldGroup,
      at(20),
    );
    const again = await claimOrFail(at(31));
    expect(again.groupId).toBe(g);
    expect(again.messages.map((m) => m.text)).toEqual(["в супергруппе"]);
    const [left] = await db.sql`select count(*)::int as n from topics`;
    expect(left?.n).toBe(0);
  });
});

function timeout(ms: number) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms));
}
