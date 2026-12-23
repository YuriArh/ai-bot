// Search and vectors against the real database (D50, ADR-0016): tests 12 and 22, messages found
// through their topic, the embedding job.

import { type Embedder, embedPending, type SearchHit, type SearchQuery } from "@ai-chat/domain";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { axis, fixtures, TEST_EMBEDDER as MODEL, t0 } from "./fixtures.ts";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());
beforeEach(() => db.reset());
const { addGroup, label, setVectors } = fixtures(db);

const titles = (hits: SearchHit[]) =>
  hits.map((h) => (h.kind === "topic" ? h.title : h.kind === "card" ? h.summary : h.text));
const query = (target: SearchQuery["target"], text: string, v: number[] | null = null) =>
  ({ target, text, vector: v && { values: v, model: MODEL } }) satisfies SearchQuery;

describe("hybrid search", () => {
  it("finds a retelling with no common words and an exact word (test 12)", async () => {
    const g = await addGroup(-1);
    await label(-1, [
      {
        title: "Перенос релиза",
        summary: "Выкатку версии 2.0 сдвинули на пятницу",
        messages: ["двигаем выкатку"],
      },
      { title: "Обед", summary: "Заказали пиццу на всех", messages: ["пицца?"] },
      {
        title: "Скидка",
        summary: "Промокод SILVERPALACE1214 даёт скидку",
        messages: ["держите код"],
      },
    ]);
    await setVectors(g, { "Перенос релиза": axis(0), Обед: axis(1), Скидка: axis(2) });
    const s = db.forGroup(g);

    // No word of the question is in the topic: only its meaning (the vector) finds it.
    const meaning = await s.search(query("topics", "когда выпускаем обновление", axis(0)));
    expect(titles(meaning)[0]).toBe("Перенос релиза");

    // The vector points elsewhere; the exact word still brings the topic to the top.
    const word = await s.search(query("topics", "SILVERPALACE1214", axis(1)));
    expect(titles(word)[0]).toBe("Скидка");

    // Without a vector, words alone.
    expect(titles(await s.search(query("topics", "пиццу")))).toEqual(["Обед"]);
  });

  it("never returns a vector computed by another model (test 22)", async () => {
    const g = await addGroup(-1);
    await label(-1, [
      { title: "Старая тема", messages: ["раз"] },
      { title: "Новая тема", messages: ["два"] },
    ]);
    await setVectors(g, { "Старая тема": axis(7), "Новая тема": axis(6) });
    // What a model switch leaves: a row whose vector is still the old model's.
    await db.sql`update topics set embedding = ${`[${axis(5).join(",")}]`}::vector,
      embedding_model = 'old-embedder' where title = 'Старая тема'`;

    const hits = await db.forGroup(g).search(query("topics", "ничего общего", axis(5)));
    expect(titles(hits)).toEqual(["Новая тема"]);
  });

  it("finds a short message through the words of its topic, its own words first", async () => {
    const g = await addGroup(-1);
    await label(-1, [
      {
        title: "Поставка",
        entities: ["Сидоров"],
        messages: ["ок, беру", "у Сидорова дешевле"],
      },
      { title: "Обед", messages: ["пицца?"] },
    ]);
    const hits = await db.forGroup(g).search(query("messages", "Сидоров"));
    expect(titles(hits)).toEqual(["у Сидорова дешевле", "ок, беру"]);
    expect(hits[0]).toMatchObject({ kind: "message", authorName: "Аня" });
  });

  it("does not return a replaced decision", async () => {
    const g = await addGroup(-1);
    await label(-1, [{ title: "Встреча", messages: ["в 19"], cards: ["Встречаемся в 19"] }]);
    await label(-1, [{ title: "Встреча", messages: ["в 20"], cards: ["Встречаемся в 20"] }]);
    await db.sql`update cards set replaced_by = (select max(id) from cards)
      where summary = 'Встречаемся в 19'`;
    const hits = await db.forGroup(g).search(query("cards", "встречаемся"));
    expect(titles(hits)).toEqual(["Встречаемся в 20"]);
  });

  it("returns only the group's own rows", async () => {
    const a = await addGroup(-1);
    const b = await addGroup(-2);
    await label(-1, [{ title: "Склад А", messages: ["склад"], cards: ["Склад на Ленина"] }]);
    await label(-2, [{ title: "Склад Б", messages: ["склад"], cards: ["Склад на Мира"] }]);
    await setVectors(a, { "Склад А": axis(0), "Склад на Ленина": axis(0) });
    await setVectors(b, { "Склад Б": axis(0), "Склад на Мира": axis(0) });
    const s = db.forGroup(a);
    expect(titles(await s.search(query("topics", "склад", axis(0))))).toEqual(["Склад А"]);
    expect(titles(await s.search(query("cards", "склад", axis(0))))).toEqual(["Склад на Ленина"]);
    expect(titles(await s.search(query("messages", "склад")))).toEqual(["склад"]);
  });
});

describe("the embedding job", () => {
  const fake = (calls: string[][]): Embedder => ({
    model: MODEL,
    async embed(texts) {
      calls.push(texts);
      return {
        vectors: texts.map((_, i) => axis(i)),
        usage: { model: MODEL, inputTokens: 10, outputTokens: 0, cachedTokens: 0, costUsd: 0.001 },
      };
    },
  });

  it("embeds topics and cards (a card with its topic's title), counts the cost, then idles", async () => {
    const g = await addGroup(-1);
    await label(-1, [
      {
        title: "Поставка",
        summary: "Берём у Сидорова",
        entities: ["Сидоров", "цемент"],
        messages: ["берём"],
        cards: ["Цемент у Сидорова"],
      },
    ]);
    const calls: string[][] = [];
    const r = await embedPending(db.embedding, fake(calls), () => t0);
    expect(r).toEqual({ kind: "embedded", groupId: g, asked: 2, saved: 2 });
    expect(calls).toEqual([
      ["Поставка\nБерём у Сидорова\nСидоров, цемент", "Поставка: Цемент у Сидорова"],
    ]);
    expect(await embedPending(db.embedding, fake(calls), () => t0)).toEqual({ kind: "idle" });
    const [u] = await db.sql`select calls::int, cost_usd from usage where group_id = ${g}`;
    expect(u).toMatchObject({ calls: 1, cost_usd: 0.001 });
  });

  it("does not save a vector of text that changed while it was computed", async () => {
    await addGroup(-1);
    await label(-1, [{ title: "Поставка", messages: ["берём"] }]);
    const slow: Embedder = {
      model: MODEL,
      async embed(texts) {
        await db.sql`update topics set summary = 'Передумали'`;
        return fake([]).embed(texts);
      },
    };
    const r = await embedPending(db.embedding, slow, () => t0);
    expect(r).toMatchObject({ kind: "embedded", asked: 1, saved: 0 });
    const [t] = await db.sql`select embedding is null as empty from topics`;
    expect(t?.empty).toBe(true);
  });

  it("embeds again a topic a later window continued, with its cards", async () => {
    const g = await addGroup(-1);
    await label(-1, [{ title: "Поставка", messages: ["берём"], cards: ["Цемент у Сидорова"] }]);
    await embedPending(db.embedding, fake([]), () => t0);
    const [topic] = await db.sql`select id::int from topics where group_id = ${g}`;
    await label(-1, [{ title: "Поставка цемента", messages: ["везут"], existingId: topic?.id }]);
    const empty = await db.sql`
      select (select count(*)::int from topics where embedding is null) as topics,
        (select count(*)::int from cards where embedding is null) as cards`;
    expect(empty[0]).toEqual({ topics: 1, cards: 1 });
  });

  it("embeds again what another model embedded", async () => {
    const g = await addGroup(-1);
    await label(-1, [{ title: "Поставка", messages: ["берём"] }]);
    await setVectors(g, {}, "old-embedder");
    const r = await embedPending(db.embedding, fake([]), () => t0);
    expect(r).toMatchObject({ kind: "embedded", saved: 1 });
  });
});
