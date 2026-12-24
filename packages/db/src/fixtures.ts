import {
  type CardType,
  EMBEDDING_DIMENSIONS,
  type GroupId,
  ingestUpdate,
  type LabelingPlan,
  type MessageId,
  type Window,
} from "@ai-chat/domain";
import { botMembership, textMessage } from "@ai-chat/domain/testing";
import type { Database } from "./index.ts";

export const t0 = new Date("2026-12-01T10:00:00Z");
export const ann = { id: 11, first_name: "Аня" };
export const ivan = { id: 12, first_name: "Иван" };
export const TEST_EMBEDDER = "test-embedder";

/** Two different axes are as far apart as vectors get. */
export function axis(i: number): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[i] = 1;
  return v;
}

type Person = { id: number; first_name: string };
export type TopicSpec = {
  title: string;
  summary?: string;
  entities?: string[];
  section?: string;
  messages: (string | { text: string; from: Person })[];
  cards?: (string | { summary: string; type?: CardType; people?: number[] })[];
  existingId?: number;
};

/** Each window an hour after the last. */
export function fixtures(db: Database) {
  const clock = { hour: 0, msgId: 1 };
  return {
    addGroup: (chatId: number) => addGroup(db, chatId),
    label: (chatId: number, specs: TopicSpec[]) => label(db, clock, chatId, specs),
    setVectors: (g: GroupId, vectors: Record<string, number[]>, model = TEST_EMBEDDER) =>
      setVectors(db, g, vectors, model),
  };
}

async function addGroup(db: Database, chatId: number): Promise<GroupId> {
  const r = await ingestUpdate(
    db.system,
    botMembership({
      chat: { id: chatId },
      by: ann,
      bot: { id: 99 },
      from: "left",
      to: "member",
      at: t0,
    }),
    t0,
  );
  if (r.kind !== "joined") throw new Error("not joined");
  return r.groupId;
}

/** One window, one topic per spec. */
async function label(
  db: Database,
  clock: { hour: number; msgId: number },
  chatId: number,
  specs: TopicSpec[],
): Promise<Window> {
  const when = new Date(t0.getTime() + ++clock.hour * 60 * 60_000);
  for (const m of specs.flatMap((s) => s.messages)) {
    const { text, from } = typeof m === "string" ? { text: m, from: ann } : m;
    const msgId = clock.msgId++;
    await ingestUpdate(
      db.system,
      textMessage({ chat: { id: chatId }, from, msgId, text, at: when }),
      when,
    );
  }
  const w = await db.labeling.claimNextWindow(new Date(when.getTime() + 31 * 60_000));
  if (!w) throw new Error("no window");
  const meta = { model: "test-model", promptVersion: "labeling-test" };
  if (!(await db.labeling.saveLabeling(w, planOf(w, specs), meta, when))) {
    throw new Error("not saved");
  }
  return w;
}

function planOf(w: Window, specs: TopicSpec[]): LabelingPlan {
  const own = w.messages.filter((m) => !m.isContext);
  const plan: LabelingPlan = {
    topics: [],
    cards: [],
    closeCards: [],
    replaceCards: [],
    dropped: [],
  };
  let next = 0;
  specs.forEach((s, i) => {
    const ids = own.slice(next, next + s.messages.length).map((m) => m.id);
    next += s.messages.length;
    plan.topics.push({
      existingId: s.existingId ?? null,
      title: s.title,
      summary: s.summary ?? s.title,
      entities: s.entities ?? [],
      section: s.section ?? "Общее",
      messageIds: ids,
    });
    plan.cards.push(...(s.cards ?? []).map((c) => plannedCard(c, i, ids)));
  });
  return plan;
}

function plannedCard(c: NonNullable<TopicSpec["cards"]>[number], topic: number, ids: MessageId[]) {
  const card = typeof c === "string" ? { summary: c } : c;
  const type = card.type ?? "fact";
  return {
    type,
    topic,
    summary: card.summary,
    people: card.people ?? [],
    messageIds: ids.slice(0, 1),
    due: null,
    sharpness: type === "dispute" ? 1 : null,
  };
}

async function setVectors(
  db: Database,
  g: GroupId,
  vectors: Record<string, number[]>,
  model: string,
): Promise<void> {
  const batch = await db.embedding.nextToEmbed(model, 100);
  if (!batch || batch.groupId !== g) throw new Error("nothing to embed in the group");
  await db.embedding.saveEmbeddings(
    g,
    model,
    batch.items.map((item) => {
      const key = item.kind === "topic" ? item.title : item.summary;
      return { item, vector: vectors[key] ?? axis(1000) };
    }),
  );
}
