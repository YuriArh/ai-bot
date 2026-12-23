// Labeled groups for database tests (search, answering). Never used by the app.
import {
  type CardType,
  EMBEDDING_DIMENSIONS,
  type GroupId,
  ingestUpdate,
  type LabelingPlan,
  type Window,
} from "@ai-chat/domain";
import { botMembership, textMessage } from "@ai-chat/domain/testing";
import type { Database } from "./index.ts";

export const t0 = new Date("2026-12-01T10:00:00Z");
export const ann = { id: 11, first_name: "Аня" };
export const ivan = { id: 12, first_name: "Иван" };
export const TEST_EMBEDDER = "test-embedder";

/** A unit vector along axis `i`: two of them are as far apart as vectors get. */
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

/** Groups, messages and labeled windows in a test database; each window an hour after the last. */
export function fixtures(db: Database) {
  let hour = 0;
  let msgId = 1;
  const meta = { model: "test-model", promptVersion: "labeling-test" };

  return {
    async addGroup(chatId: number): Promise<GroupId> {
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
    },

    /** Says the topics' messages, then labels them as one window: one topic per spec. */
    async label(chatId: number, specs: TopicSpec[]): Promise<Window> {
      const when = new Date(t0.getTime() + ++hour * 60 * 60_000);
      for (const s of specs) {
        for (const m of s.messages) {
          const { text, from } = typeof m === "string" ? { text: m, from: ann } : m;
          await ingestUpdate(
            db.system,
            textMessage({ chat: { id: chatId }, from, msgId: msgId++, text, at: when }),
            when,
          );
        }
      }
      const w = await db.labeling.claimNextWindow(new Date(when.getTime() + 31 * 60_000));
      if (!w) throw new Error("no window");
      const own = w.messages.filter((m) => !m.isContext);
      let next = 0;
      const plan: LabelingPlan = {
        topics: [],
        cards: [],
        closeCards: [],
        replaceCards: [],
        dropped: [],
      };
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
        for (const c of s.cards ?? []) {
          const card = typeof c === "string" ? { summary: c } : c;
          const type = card.type ?? "fact";
          plan.cards.push({
            type,
            topic: i,
            summary: card.summary,
            people: card.people ?? [],
            messageIds: [ids[0] as Window["messages"][number]["id"]],
            due: null,
            sharpness: type === "dispute" ? 1 : null,
          });
        }
      });
      if (!(await db.labeling.saveLabeling(w, plan, meta, when))) throw new Error("not saved");
      return w;
    },

    /** Gives each row of the group the vector `vectors` names by title (cards: by summary). */
    async setVectors(g: GroupId, vectors: Record<string, number[]>, model = TEST_EMBEDDER) {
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
    },
  };
}
