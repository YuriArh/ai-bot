import { type EmbeddingStore, GroupId, type ToEmbed } from "@ai-chat/domain";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import { recordModelUsage } from "./usage.ts";

type Db = PostgresJsDatabase<typeof schema>;

export const vectorParam = (v: number[]) => `[${v.join(",")}]`;

type Pending = {
  kind: "topic" | "card";
  id: number;
  version: string;
  title: string;
  summary: string;
  entities: string[];
};

// A `system` job: it picks the next group with rows to embed, then works inside it. A row's
// version is its `xmin`, which any update changes, so a vector of the old text is not saved.
export function embeddingStore(db: Db): EmbeddingStore {
  return {
    nextToEmbed: (model, limit) => nextToEmbed(db, model, limit),
    saveEmbeddings: (groupId, model, vectors) => saveEmbeddings(db, groupId, model, vectors),
    recordUsage: (groupId, u, now) => recordModelUsage(db, groupId, u, now),
  };
}

async function nextToEmbed(db: Db, model: string, limit: number) {
  const [next] = await db.execute<{ group_id: number }>(sql`
    select group_id from (
      select group_id from topics where embedding_model is distinct from ${model}
      union all
      select group_id from cards where embedding_model is distinct from ${model}
    ) p
    group by group_id order by group_id limit 1`);
  if (!next) return undefined;
  const groupId = GroupId.parse(Number(next.group_id));
  const rows = await db.execute<Pending>(sql`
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
  return { groupId, items: rows.map(toEmbed) };
}

function toEmbed(r: Pending): ToEmbed {
  const base = { id: Number(r.id), version: r.version, summary: r.summary };
  return r.kind === "topic"
    ? { kind: "topic", ...base, title: r.title, entities: r.entities }
    : { kind: "card", ...base, topicTitle: r.title };
}

async function saveEmbeddings(
  db: Db,
  groupId: GroupId,
  model: string,
  vectors: { item: ToEmbed; vector: number[] }[],
): Promise<number> {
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
}
