import type { MessageId } from "../ingest/ids.ts";
import type { LabelingAnswer } from "./schema.ts";
import {
  type CardType,
  TEXT_LIMITS,
  TOPIC_ENTITIES,
  type Window,
  type WindowMessage,
} from "./window.ts";

// D49: a broken structure fails the window, which the retry schedule tries later; a bad card is
// only dropped, so one mistake does not cost the window.

export type PlannedTopic = {
  /** Null for a new topic. */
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

type Keys = ReturnType<typeof windowKeys>;
type AnswerTopic = LabelingAnswer["topics"][number];
type AnswerCard = LabelingAnswer["cards"][number];
type TopicsPlan = {
  topics: PlannedTopic[];
  topicIndex: Map<string, number>;
  assigned: Map<number, number>;
};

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
  const planned = planTopics(keys, newNumbers, answer.topics);
  if (typeof planned === "string") return fail(planned);
  const dropped: string[] = [];
  const { cards, cardIndex } = planCards(keys, newNumbers, planned, answer.cards, dropped);
  const updates = planUpdates(keys, planned.topics, cards, cardIndex, answer.updates, dropped);
  return { ok: true, plan: { topics: planned.topics, cards, ...updates, dropped } };
}

function planTopics(
  keys: Keys,
  newNumbers: Set<number>,
  answerTopics: AnswerTopic[],
): TopicsPlan | string {
  const plan: TopicsPlan = { topics: [], topicIndex: new Map(), assigned: new Map() };
  for (const t of answerTopics) {
    const error = addTopic(keys, newNumbers, plan, t);
    if (error) return error;
  }
  const missing = [...newNumbers].filter((n) => !plan.assigned.has(n));
  if (missing.length > 0) return `messages ${missing.join(", ")} are in no topic`;
  return plan;
}

function addTopic(
  keys: Keys,
  newNumbers: Set<number>,
  plan: TopicsPlan,
  t: AnswerTopic,
): string | undefined {
  if (plan.topicIndex.has(t.key)) return `topic key "${t.key}" is used twice`;
  // Any key that is not an open topic ("new1", or a made-up "t4") starts a new topic.
  const open = keys.topics.get(t.key);
  const own = t.messages.filter((n) => newNumbers.has(n));
  // Saving deletes an empty new topic, and the cards in it with it.
  if (!open && own.length === 0) return `new topic "${t.key}" has no new messages`;
  for (const n of own) {
    if (plan.assigned.has(n)) return `message ${n} is in two topics`;
    plan.assigned.set(n, plan.topics.length);
  }
  const threads = new Set(own.map((n) => keys.messageByNumber.get(n)?.threadId ?? null));
  if (threads.size > 1) return `topic "${t.key}" mixes messages of different forum topics`;
  plan.topicIndex.set(t.key, plan.topics.length);
  plan.topics.push({
    existingId: open?.id ?? null,
    title: t.title.slice(0, TEXT_LIMITS.title),
    summary: t.summary.slice(0, TEXT_LIMITS.topicSummary),
    entities: t.entities.slice(0, TOPIC_ENTITIES).map((e) => e.slice(0, TEXT_LIMITS.entity)),
    section: t.section.slice(0, TEXT_LIMITS.section),
    messageIds: own.map((n) => idOf(keys.messageByNumber, n)),
  });
  return undefined;
}

function planCards(
  keys: Keys,
  newNumbers: Set<number>,
  topics: TopicsPlan,
  answerCards: AnswerCard[],
  dropped: string[],
) {
  const cards: PlannedCard[] = [];
  const cardIndex = new Map<number, number>();
  for (const [i, c] of answerCards.entries()) {
    const topic = topics.topicIndex.get(c.topic);
    const problem =
      topic === undefined
        ? `unknown topic "${c.topic}"`
        : cardProblem(keys, newNumbers, topics.assigned, c, topic);
    if (problem || topic === undefined) {
      dropped.push(`card ${i}: ${problem}`);
      continue;
    }
    cardIndex.set(i, cards.length);
    cards.push(plannedCard(keys, c, topic));
  }
  return { cards, cardIndex };
}

function cardProblem(
  keys: Keys,
  newNumbers: Set<number>,
  assigned: Map<number, number>,
  c: AnswerCard,
  topic: number,
): string | undefined {
  if (c.messages.some((n) => !keys.messageByNumber.has(n))) {
    return "cites a message not in the window";
  }
  if (!c.messages.some((n) => newNumbers.has(n))) return "cites only context messages";
  // Otherwise relabeling another window could empty the topic and delete the card with it.
  if (!c.messages.some((n) => assigned.get(n) === topic)) {
    return "none of its new messages is in its topic";
  }
  return undefined;
}

function plannedCard(keys: Keys, c: AnswerCard, topic: number): PlannedCard {
  return {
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
  };
}

type CardUpdate =
  | { kind: "close"; cardId: number }
  | { kind: "replace"; cardId: number; by: number }
  | { kind: "drop"; reason: string };

function planUpdates(
  keys: Keys,
  topics: PlannedTopic[],
  cards: PlannedCard[],
  cardIndex: Map<number, number>,
  updates: LabelingAnswer["updates"],
  dropped: string[],
): Pick<LabelingPlan, "closeCards" | "replaceCards"> {
  const closeCards: number[] = [];
  const replaceCards: { cardId: number; by: number }[] = [];
  for (const u of updates) {
    const update = cardUpdate(keys, topics, cards, cardIndex, u);
    if (update.kind === "drop") dropped.push(update.reason);
    else if (update.kind === "close") closeCards.push(update.cardId);
    else replaceCards.push({ cardId: update.cardId, by: update.by });
  }
  return { closeCards, replaceCards };
}

function cardUpdate(
  keys: Keys,
  topics: PlannedTopic[],
  cards: PlannedCard[],
  cardIndex: Map<number, number>,
  u: LabelingAnswer["updates"][number],
): CardUpdate {
  const card = keys.cards.get(u.card);
  if (!card) return { kind: "drop", reason: `update: unknown card "${u.card}"` };
  if (u.action === "close") return { kind: "close", cardId: card.id };
  const by = u.replacement === null ? undefined : cardIndex.get(u.replacement);
  const byCard = by === undefined ? undefined : cards[by];
  if (by === undefined || !byCard || topics[byCard.topic]?.existingId !== card.topicId) {
    return {
      kind: "drop",
      reason: `update: card "${u.card}" can only be replaced by a new card of its topic`,
    };
  }
  return { kind: "replace", cardId: card.id, by };
}

function fail(error: string): CheckResult {
  return { ok: false, error };
}

function idOf(byNumber: Map<number, WindowMessage>, n: number): MessageId {
  const m = byNumber.get(n);
  if (!m) throw new Error(`message number ${n} is not in the window`);
  return m.id;
}
