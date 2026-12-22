import type { MessageId } from "../ingest/ids.ts";
import type { LabelingAnswer } from "./schema.ts";
import {
  type CardType,
  TEXT_LIMITS,
  TOPIC_ENTITIES,
  type Window,
  type WindowMessage,
} from "./window.ts";

// Turns the model's answer, written in the keys it was shown, into a plan of database writes,
// and enforces the rules the model is only asked to follow (D49). A broken structure (a new message
// in no topic or in two, an unknown topic key) fails the whole answer: it is retried once with the
// error. A bad card is dropped on its own, with the reason, so one mistake does not cost the window.

export type PlannedTopic = {
  /** The open topic it continues, or null for a new topic. */
  existingId: number | null;
  title: string;
  summary: string;
  entities: string[];
  section: string;
  messageIds: MessageId[];
};

export type PlannedCard = {
  type: CardType;
  /** Index into `LabelingPlan.topics`. */
  topic: number;
  summary: string;
  people: number[];
  messageIds: MessageId[];
  due: string | null;
  sharpness: number | null;
};

export type LabelingPlan = {
  topics: PlannedTopic[];
  cards: PlannedCard[];
  closeCards: number[];
  /** An existing card replaced by a planned one (index into `cards`). */
  replaceCards: { cardId: number; by: number }[];
  dropped: string[];
};

export type CheckResult = { ok: true; plan: LabelingPlan } | { ok: false; error: string };

/** Keys the model sees for one window; `describeWindow` and `checkAnswer` share them. */
export function windowKeys(w: Window) {
  const messageByNumber = new Map<number, WindowMessage>();
  for (const [i, m] of w.messages.entries()) messageByNumber.set(i + 1, m);
  const people = new Map<string, number>();
  const personKey = new Map<number, string>();
  for (const m of w.messages) {
    if (m.authorId === null || personKey.has(m.authorId)) continue;
    const key = `p${personKey.size + 1}`;
    personKey.set(m.authorId, key);
    people.set(key, m.authorId);
  }
  const topics = new Map(w.memory.map((t, i) => [`t${i + 1}`, t]));
  const cards = new Map<string, { id: number; topicId: number }>();
  for (const t of w.memory) {
    for (const c of t.cards) cards.set(`c${cards.size + 1}`, { id: c.id, topicId: t.id });
  }
  return { messageByNumber, people, personKey, topics, cards };
}

/** A real calendar date as YYYY-MM-DD: "2026-02-30" has the shape but no such day. */
function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function checkAnswer(w: Window, answer: LabelingAnswer): CheckResult {
  const keys = windowKeys(w);
  const newNumbers = new Set(
    [...keys.messageByNumber].filter(([, m]) => !m.isContext).map(([n]) => n),
  );

  const topicIndex = new Map<string, number>();
  const topics: PlannedTopic[] = [];
  const assigned = new Map<number, number>();
  for (const t of answer.topics) {
    if (topicIndex.has(t.key)) return fail(`topic key "${t.key}" is used twice`);
    const open = keys.topics.get(t.key);
    if (!open && !t.key.startsWith("new")) {
      return fail(`topic key "${t.key}" is neither an open topic nor a new key like "new1"`);
    }
    const own = t.messages.filter((n) => newNumbers.has(n));
    // An empty new topic would be deleted on save, and the cards in it with it.
    if (!open && own.length === 0) return fail(`new topic "${t.key}" has no new messages`);
    for (const n of own) {
      if (assigned.has(n)) return fail(`message ${n} is in two topics`);
      assigned.set(n, topics.length);
    }
    const threads = new Set(own.map((n) => keys.messageByNumber.get(n)?.threadId ?? null));
    if (threads.size > 1) return fail(`topic "${t.key}" mixes messages of different forum topics`);
    topicIndex.set(t.key, topics.length);
    topics.push({
      existingId: open?.id ?? null,
      title: t.title.slice(0, TEXT_LIMITS.title),
      summary: t.summary.slice(0, TEXT_LIMITS.topicSummary),
      entities: t.entities.slice(0, TOPIC_ENTITIES).map((e) => e.slice(0, TEXT_LIMITS.entity)),
      section: t.section.slice(0, TEXT_LIMITS.section),
      messageIds: own.map((n) => idOf(keys.messageByNumber, n)),
    });
  }
  const missing = [...newNumbers].filter((n) => !assigned.has(n));
  if (missing.length > 0) return fail(`messages ${missing.join(", ")} are in no topic`);

  const dropped: string[] = [];
  const cards: PlannedCard[] = [];
  const cardIndex = new Map<number, number>();
  for (const [i, c] of answer.cards.entries()) {
    const topic = topicIndex.get(c.topic);
    if (topic === undefined) {
      dropped.push(`card ${i}: unknown topic "${c.topic}"`);
      continue;
    }
    if (c.messages.some((n) => !keys.messageByNumber.has(n))) {
      dropped.push(`card ${i}: cites a message not in the window`);
      continue;
    }
    if (!c.messages.some((n) => newNumbers.has(n))) {
      dropped.push(`card ${i}: cites only context messages`);
      continue;
    }
    // A card lives where its talk is. Otherwise a topic could hold a card and none of that
    // window's messages, and relabeling another window could empty it and delete the card.
    if (!c.messages.some((n) => assigned.get(n) === topic)) {
      dropped.push(`card ${i}: none of its new messages is in its topic`);
      continue;
    }
    cardIndex.set(i, cards.length);
    cards.push({
      type: c.type,
      topic,
      summary: c.summary.slice(0, TEXT_LIMITS.cardSummary),
      people: c.people.flatMap((k) => {
        const id = keys.people.get(k);
        return id === undefined ? [] : [id];
      }),
      messageIds: [...new Set(c.messages)].map((n) => idOf(keys.messageByNumber, n)),
      due: c.type === "task" && c.due !== null && isDate(c.due) ? c.due : null,
      sharpness: c.type === "dispute" ? c.sharpness : null,
    });
  }

  const closeCards: number[] = [];
  const replaceCards: { cardId: number; by: number }[] = [];
  for (const u of answer.updates) {
    const card = keys.cards.get(u.card);
    if (!card) {
      dropped.push(`update: unknown card "${u.card}"`);
      continue;
    }
    if (u.action === "close") {
      closeCards.push(card.id);
      continue;
    }
    const by = u.replacement === null ? undefined : cardIndex.get(u.replacement);
    const byTopic = by === undefined ? undefined : topics[(cards[by] as PlannedCard).topic];
    if (by === undefined || byTopic?.existingId !== card.topicId) {
      dropped.push(`update: card "${u.card}" can only be replaced by a new card of its topic`);
      continue;
    }
    replaceCards.push({ cardId: card.id, by });
  }

  return { ok: true, plan: { topics, cards, closeCards, replaceCards, dropped } };
}

function fail(error: string): CheckResult {
  return { ok: false, error };
}

function idOf(byNumber: Map<number, WindowMessage>, n: number): MessageId {
  const m = byNumber.get(n);
  if (!m) throw new Error(`message number ${n} is not in the window`);
  return m.id;
}
