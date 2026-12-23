// The answering agent's reads against the real database (D51): test 14 (the person filter),
// messages around one, the timeline, sources only from the group.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ann, fixtures, ivan } from "./fixtures.ts";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());
beforeEach(() => db.reset());
const { addGroup, label } = fixtures(db);

async function twoPeople() {
  const g = await addGroup(-1);
  await label(-1, [
    {
      title: "Поставка",
      section: "Склад",
      messages: [
        { text: "цемент у Сидорова", from: ann },
        { text: "цемент беру я", from: ivan },
      ],
      cards: [
        { summary: "Иван везёт цемент", type: "task", people: [ivan.id] },
        { summary: "Цемент у Сидорова дешевле", people: [ann.id] },
      ],
    },
  ]);
  await label(-1, [{ title: "Обед", messages: [{ text: "пицца?", from: ann }] }]);
  return g;
}

describe("the answering store", () => {
  it("filters by the person in cards, search and messages (test 14)", async () => {
    const s = db.forGroup(await twoPeople());
    const cards = await s.cards({ person: ivan.id, limit: 10 });
    expect(cards.rows.map((c) => c.summary)).toEqual(["Иван везёт цемент"]);
    expect(cards.total).toBe(1);

    const hits = await s.search({
      target: "messages",
      text: "цемент",
      vector: null,
      filters: { person: ivan.id },
    });
    expect(hits.map((h) => h.kind === "message" && h.text)).toEqual(["цемент беру я"]);

    const said = await s.messages({ person: ann.id, limit: 10 });
    expect(said.map((m) => m.text)).toEqual(["цемент у Сидорова", "пицца?"]);
    expect(said[0]).toMatchObject({ authorId: ann.id, authorName: "Аня" });
  });

  it("filters by section and period, and counts without rows", async () => {
    const s = db.forGroup(await twoPeople());
    const inStock = await s.cards({ section: "Склад", limit: 10 });
    expect(inStock.total).toBe(2);
    expect((await s.cards({ section: "Нет такого", limit: 10 })).total).toBe(0);
    const counted = await s.cards({ type: "task", taskStatus: "open", limit: 0 });
    expect(counted).toEqual({ total: 1, rows: [] });
    const all = await s.messages({ limit: 10 });
    const late = await s.messages({ since: all[2]?.sentAt as Date, limit: 10 });
    expect(late.map((m) => m.text)).toEqual(["пицца?"]);
  });

  it("reads messages around one, oldest first, and the newest ones", async () => {
    const s = db.forGroup(await twoPeople());
    const all = await s.messages({ limit: 10 });
    const middle = all[1]?.id as number;
    const around = await s.messages({ around: middle, before: 1, after: 1 });
    expect(around.map((m) => m.text)).toEqual(["цемент у Сидорова", "цемент беру я", "пицца?"]);
    const newest = await s.messages({ limit: 2, newest: true });
    expect(newest.map((m) => m.text)).toEqual(["цемент беру я", "пицца?"]);
  });

  it("lists topics in the order they started, and the members", async () => {
    const s = db.forGroup(await twoPeople());
    expect((await s.timeline({ limit: 10 })).map((t) => t.title)).toEqual(["Поставка", "Обед"]);
    expect((await s.timeline({ person: ivan.id, limit: 10 })).map((t) => t.title)).toEqual([
      "Поставка",
    ]);
    expect((await s.members()).map((m) => m.name).sort()).toEqual(["Аня", "Иван"]);
  });

  it("gives sources only for messages of its own group", async () => {
    const a = await twoPeople();
    await addGroup(-2);
    await label(-2, [{ title: "Чужое", messages: ["чужое сообщение"] }]);
    const [other] = await db.sql`select id::int from messages where text = 'чужое сообщение'`;
    const own = await db.forGroup(a).messages({ limit: 1 });
    const found = await db.forGroup(a).sources([own[0]?.id as number, other?.id]);
    expect(found.map((m) => m.text)).toEqual(["цемент у Сидорова"]);
    expect(found[0]).toMatchObject({ authorName: "Аня", tgChatId: -1 });
    expect(await db.forGroup(a).cards({ limit: 10 })).toMatchObject({ total: 2 });
  });

  it("reads nothing of another group in any method (test 1)", async () => {
    const a = db.forGroup(await twoPeople());
    const b = await addGroup(-2);
    await a.rename("Своя группа");
    await db.forGroup(b).rename("Чужая группа");
    expect(await a.title()).toBe("Своя группа");
    const petr = { id: 13, first_name: "Пётр" };
    await label(-2, [
      {
        title: "Чужая тема",
        section: "Чужой раздел",
        messages: [{ text: "чужое сообщение", from: petr }],
        cards: [{ summary: "Чужая карточка", people: [petr.id] }],
      },
    ]);
    const [other] = await db.sql`select id::int from messages where text = 'чужое сообщение'`;
    const otherId = other?.id as number;

    const cards = await a.cards({ limit: 50 });
    expect(cards.total).toBe(2);
    expect(cards.rows.map((c) => c.summary)).not.toContain("Чужая карточка");
    expect((await a.cards({ person: petr.id, limit: 50 })).total).toBe(0);
    expect((await a.members()).map((m) => m.id)).not.toContain(petr.id);
    expect((await a.timeline({ limit: 50 })).map((t) => t.title)).not.toContain("Чужая тема");
    expect(await a.messages({ around: otherId, before: 5, after: 5 })).toEqual([]);
    const texts = (await a.messages({ limit: 50 })).map((m) => m.text);
    expect(texts).not.toContain("чужое сообщение");
    for (const target of ["topics", "cards", "messages"] as const) {
      const hits = await a.search({ target, text: "чужое чужая", vector: null });
      expect(hits).toEqual([]);
    }
  });
});
