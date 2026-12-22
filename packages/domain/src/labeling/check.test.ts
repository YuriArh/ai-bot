import { describe, expect, it } from "vitest";
import { MessageId } from "../ingest/ids.ts";
import { checkAnswer } from "./check.ts";
import { LabelingAnswer } from "./schema.ts";
import { TEXT_LIMITS, TOPIC_ENTITIES, type Window, type WindowMessage } from "./window.ts";

const at = new Date("2026-12-21T10:00:00Z");
const msg = (id: number, opts: Partial<WindowMessage> = {}): WindowMessage => ({
  id: MessageId.parse(id),
  isContext: false,
  sentAt: at,
  authorId: 11,
  authorName: "Аня",
  text: `сообщение ${id}`,
  replyTo: null,
  threadId: null,
  ...opts,
});

// Messages 1-2 are context, 3-5 are new. One open topic t1 (id 70) with card c1 (id 700).
const window: Window = {
  groupId: 1 as Window["groupId"],
  chunkId: 5,
  lease: "lease",
  attempts: 0,
  messages: [
    msg(101, { isContext: true }),
    msg(102, { isContext: true, authorId: 12, authorName: "Петя" }),
    msg(103),
    msg(104, { authorId: 12, authorName: "Петя" }),
    msg(105),
  ],
  memory: [
    {
      id: 70,
      title: "Поставка",
      summary: "обсуждают цену",
      section: "Поставки",
      lastMessageAt: at,
      cards: [{ id: 700, type: "decision", summary: "берём у Сидорова", status: null }],
    },
  ],
  sections: ["Поставки"],
};

const topic = (key: string, messages: number[]) => ({
  key,
  title: "т",
  summary: "с",
  entities: [],
  section: "Поставки",
  messages,
});
const card = (over: Partial<LabelingAnswer["cards"][number]> = {}) => ({
  type: "decision" as const,
  topic: "t1",
  summary: "решили",
  people: ["p1"],
  messages: [3],
  due: null,
  sharpness: null,
  ...over,
});
const answer = (over: Partial<LabelingAnswer> = {}): LabelingAnswer => ({
  topics: [topic("t1", [3, 4]), topic("new1", [5])],
  cards: [],
  updates: [],
  ...over,
});

describe("checking the labeling answer", () => {
  it("cuts text longer than its limit, rather than refusing the paid answer", () => {
    const long = (n: number) => "я".repeat(n + 5);
    const a = answer({
      topics: [
        {
          ...topic("t1", [3, 4, 5]),
          title: long(TEXT_LIMITS.title),
          summary: long(TEXT_LIMITS.topicSummary),
          entities: [long(TEXT_LIMITS.entity)],
          section: long(TEXT_LIMITS.section),
        },
      ],
      cards: [card({ summary: long(TEXT_LIMITS.cardSummary) })],
    });
    expect(LabelingAnswer.safeParse(a).success).toBe(true);
    const r = checkAnswer(window, a);
    if (!r.ok) throw new Error(r.error);
    const t = r.plan.topics[0];
    expect([t?.title.length, t?.summary.length, t?.entities[0]?.length, t?.section.length]).toEqual(
      [TEXT_LIMITS.title, TEXT_LIMITS.topicSummary, TEXT_LIMITS.entity, TEXT_LIMITS.section],
    );
    expect(r.plan.cards[0]?.summary.length).toBe(TEXT_LIMITS.cardSummary);
  });

  it("keeps the first entities of a topic that lists too many, rather than refusing the paid answer", () => {
    const many = Array.from({ length: TOPIC_ENTITIES + 3 }, (_, i) => `e${i}`);
    const r = checkAnswer(
      window,
      answer({ topics: [{ ...topic("t1", [3, 4, 5]), entities: many }] }),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.topics[0]?.entities).toEqual(many.slice(0, TOPIC_ENTITIES));
    expect(
      LabelingAnswer.safeParse(answer({ topics: [{ ...topic("t1", [3]), entities: many }] }))
        .success,
    ).toBe(true);
  });

  it("maps window numbers and keys back to ids", () => {
    const r = checkAnswer(
      window,
      answer({ cards: [card({ people: ["p1", "p2"], messages: [2, 3] })] }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.topics.map((t) => [t.existingId, t.messageIds])).toEqual([
      [70, [103, 104]],
      [null, [105]],
    ]);
    expect(r.plan.cards[0]).toMatchObject({ topic: 0, people: [11, 12], messageIds: [102, 103] });
  });

  it("fails when a new message is in no topic, or in two", () => {
    expect(checkAnswer(window, answer({ topics: [topic("t1", [3, 4])] }))).toEqual({
      ok: false,
      error: "messages 5 are in no topic",
    });
    expect(
      checkAnswer(window, answer({ topics: [topic("t1", [3, 4, 5]), topic("new1", [5])] })),
    ).toEqual({
      ok: false,
      error: "message 5 is in two topics",
    });
  });

  it("fails on a new topic without new messages: it would be deleted with its cards", () => {
    const r = checkAnswer(window, answer({ topics: [topic("t1", [3, 4, 5]), topic("new1", [1])] }));
    expect(r).toEqual({ ok: false, error: 'new topic "new1" has no new messages' });
  });

  it("takes a topic key that is not an open topic as a new topic, with its cards", () => {
    const r = checkAnswer(
      window,
      answer({ topics: [topic("t9", [3, 4, 5])], cards: [card({ topic: "t9" })] }),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.topics[0]?.existingId).toBeNull();
    expect(r.plan.cards).toHaveLength(1);
  });

  it("drops a card whose topic is not a key at all, rather than refusing the answer", () => {
    const title = "Поставка цемента от Сидорова";
    const a = answer({ cards: [card({ topic: title })] });
    expect(LabelingAnswer.safeParse(a).success).toBe(true);
    const r = checkAnswer(window, a);
    expect(r.ok && r.plan.dropped).toEqual([`card 0: unknown topic "${title}"`]);
  });

  it("ignores context messages put into a topic: they keep their earlier topic", () => {
    const r = checkAnswer(window, answer({ topics: [topic("t1", [1, 3, 4]), topic("new1", [5])] }));
    expect(r.ok && r.plan.topics[0]?.messageIds).toEqual([103, 104]);
  });

  it("fails when a topic mixes forum threads", () => {
    const w = {
      ...window,
      messages: window.messages.map((m, i) => ({ ...m, threadId: i === 4 ? 9 : null })),
    };
    expect(checkAnswer(w, answer({ topics: [topic("t1", [3, 4, 5])] })).ok).toBe(false);
  });

  it("drops a card that cites only context messages, a message outside the window or an unknown topic", () => {
    const r = checkAnswer(
      window,
      answer({
        cards: [
          card({ messages: [1, 2] }),
          card({ messages: [3, 99] }),
          card({ topic: "new7" }),
          card(),
        ],
      }),
    );
    expect(r.ok && r.plan.cards).toHaveLength(1);
    expect(r.ok && r.plan.dropped).toHaveLength(3);
  });

  it("drops a card put in a topic none of its new messages is in", () => {
    // Message 5 is in new1; a card citing only 5 cannot sit in t1.
    const r = checkAnswer(window, answer({ cards: [card({ topic: "t1", messages: [5] })] }));
    expect(r.ok && r.plan.cards).toHaveLength(0);
    expect(r.ok && r.plan.dropped).toEqual(["card 0: none of its new messages is in its topic"]);
  });

  it("keeps a due date only on tasks and sharpness only on disputes", () => {
    const r = checkAnswer(
      window,
      answer({
        cards: [
          card({ type: "task", due: "2026-12-25" }),
          card({ type: "task", due: "к пятнице" }),
          card({ type: "task", due: "2026-02-30" }),
          card({ type: "decision", due: "2026-12-25", sharpness: 3 }),
          card({ type: "dispute", sharpness: 3 }),
        ],
      }),
    );
    expect(r.ok && r.plan.cards.map((c) => [c.due, c.sharpness])).toEqual([
      ["2026-12-25", null],
      [null, null],
      [null, null],
      [null, null],
      [null, 3],
    ]);
  });

  it("closes and replaces only cards of open topics, replacing by a card of the same topic", () => {
    const r = checkAnswer(
      window,
      answer({
        cards: [card({ topic: "t1" }), card({ topic: "new1", messages: [5] })],
        updates: [
          { card: "c1", action: "replace", replacement: 1 },
          { card: "c1", action: "replace", replacement: 0 },
          { card: "c1", action: "close", replacement: null },
          { card: "c9", action: "close", replacement: null },
        ],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.replaceCards).toEqual([{ cardId: 700, by: 0 }]);
    expect(r.plan.closeCards).toEqual([700]);
    expect(r.plan.dropped).toHaveLength(2);
  });
});
