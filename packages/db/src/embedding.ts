import { type EmbeddingStore, GroupId, type ToEmbed } from "@ai-chat/domain";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { addUsage } from "./labeling.ts";
import type * as schema from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;

/** pgvector's text form, sent as a parameter and cast with `::vector`. */
export const vectorParam = (v: number[]) => `[${v.join(",")}]`;

// Like labeling, a `system` job: it picks the next group with rows to embed, then works inside it.
// A row's version is its `xmin`: any update of the row (a new summary, a topic renamed under a
// card, which clears the card's vector) changes it, so a vector of the old text is not saved.
export function embeddingStore(db: Db): EmbeddingStore {
  return {
    async nextToEmbed(model, limit) {
      const [next] = await db.execute<{ group_id: number }>(sql`
        select group_id from (
          select group_id from topics where embedding_model is distinct from ${model}
          union all
          select group_id from cards where embedding_model is distinct from ${model}
        ) p
        group by group_id order by group_id limit 1`);
      if (!next) return undefined;
      const groupId = GroupId.parse(Number(next.group_id));
      const rows = await db.execute<{
        kind: "topic" | "card";
        id: number;
        version: string;
        title: string;
        summary: string;
        entities: string[];
      }>(sql`
        (select 'topic' as kind, id, xmin::text as version, title, summary, entities
          from topics
          where group_id = ${groupId} and embedding_model is distinct from ${model}
          order by id limit ${limit})
        union all
        (select 'card', k.id, k.xmin::text, t.title, k.summary, '{}'::text[]
          from cards k join topics t on t.id = k.topic_id
          where k.group_id = ${groupId} and k.embedding_model is distinct from ${model}
          order by k.id limit ${limit})
        order by kind desc, id
        limit ${limit}`);
      const items = rows.map(
        (r): ToEmbed =>
          r.kind === "topic"
            ? {
                kind: "topic",
                id: Number(r.id),
                version: r.version,
                title: r.title,
                summary: r.summary,
                entities: r.entities,
              }
            : {
                kind: "card",
                id: Number(r.id),
                version: r.version,
                summary: r.summary,
                topicTitle: r.title,
              },
      );
      return { groupId, items };
    },

    async saveEmbeddings(groupId, model, vectors) {
      let saved = 0;
      for (const { item, vector } of vectors) {
        const set = sql`embedding = ${vectorParam(vector)}::vector, embedding_model = ${model}`;
        const where = sql`id = ${item.id} and group_id = ${groupId} and xmin::text = ${item.version}`;
        const rows =
          item.kind === "topic"
            ? await db.execute(sql`update topics set ${set} where ${where} returning id`)
            : await db.execute(sql`update cards set ${set} where ${where} returning id`);
        saved += rows.length;
      }
      return saved;
    },

    async recordUsage(groupId, u, now) {
      await addUsage(db, groupId, now, {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cachedTokens: u.cachedTokens,
        costUsd: u.costUsd ?? 0,
        calls: 1,
      });
    },
  };
}
