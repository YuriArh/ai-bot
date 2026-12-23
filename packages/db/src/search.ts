import {
  type CardType,
  type GroupId,
  RRF_K,
  SEARCH_TOP,
  type SearchHit,
  type SearchQuery,
  type SearchStore,
} from "@ai-chat/domain";
import { type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { vectorParam } from "./embedding.ts";
import { cardFilter, messageFilter, topicFilter } from "./filters.ts";
import type * as schema from "./schema.ts";

type Db = PostgresJsDatabase<typeof schema>;

// Any of the query's words, not all of them: a question rarely repeats every word of the answer,
// and the rank puts rows with more of them first.
const anyWord = (text: string) =>
  sql`replace(plainto_tsquery('russian', ${text})::text, ' & ', ' | ')::tsquery`;

/** One group's search (D50, ADR-0016); every statement is scoped by `groupId`. */
export function searchStore(db: Db, groupId: GroupId): SearchStore {
  return {
    async search(q) {
      if (q.target === "messages") return searchMessages(db, groupId, q);
      return q.target === "topics" ? searchTopics(db, groupId, q) : searchCards(db, groupId, q);
    },
  };
}

/**
 * Full-text top-20 and exact vector top-20 (only vectors of the query's model, D31), merged by
 * reciprocal rank fusion. `rows` must select `id`, `tsv` and `embedding`/`embedding_model` of the
 * group's searchable rows.
 */
function fused(rows: SQL, q: SearchQuery): SQL {
  const vector = q.vector
    ? sql`select id, row_number() over (order by d) as r from (
        select id, embedding <=> ${vectorParam(q.vector.values)}::vector as d from (${rows}) s
        where embedding_model = ${q.vector.model}
        order by d limit ${SEARCH_TOP}) v`
    : sql`select null::bigint as id, null::bigint as r where false`;
  return sql`
    with fts as (
      select id, row_number() over (order by rank desc, id desc) as r from (
        select id, ts_rank(tsv, ${anyWord(q.text)}) as rank from (${rows}) s
        where tsv @@ ${anyWord(q.text)}
        order by rank desc, id desc limit ${SEARCH_TOP}) f
    ),
    vec as (${vector})
    select id, sum(1.0 / (${RRF_K} + r)) as score from (
      select * from fts union all select * from vec) x
    group by id order by score desc, id desc limit ${SEARCH_TOP}`;
}

async function searchTopics(db: Db, groupId: GroupId, q: SearchQuery): Promise<SearchHit[]> {
  const rows = sql`select t.id, t.tsv, t.embedding, t.embedding_model from topics t
    where t.group_id = ${groupId} and ${topicFilter(q.filters ?? {})}`;
  const found = await db.execute<{
    id: number;
    title: string;
    summary: string;
    section: string;
    last_message_at: string;
  }>(sql`
    select t.id, t.title, t.summary, s.name as section, t.last_message_at
    from (${fused(rows, q)}) h
    join topics t on t.id = h.id and t.group_id = ${groupId}
    join sections s on s.id = t.section_id
    order by h.score desc, h.id desc`);
  return found.map((r) => ({
    kind: "topic",
    id: Number(r.id),
    title: r.title,
    summary: r.summary,
    section: r.section,
    lastMessageAt: new Date(r.last_message_at),
  }));
}

async function searchCards(db: Db, groupId: GroupId, q: SearchQuery): Promise<SearchHit[]> {
  const rows = sql`select k.id, k.tsv, k.embedding, k.embedding_model from cards k
    where k.group_id = ${groupId} and k.replaced_by is null and ${cardFilter(q.filters ?? {})}`;
  const found = await db.execute<{
    id: number;
    type: CardType;
    summary: string;
    msg_ids: number[];
    topic_id: number;
    task_status: "open" | "done" | null;
    due: string | null;
    created_at: string;
  }>(sql`
    select k.id, k.type, k.summary, k.msg_ids, k.topic_id, k.task_status, k.due::text as due, k.created_at
    from (${fused(rows, q)}) h
    join cards k on k.id = h.id and k.group_id = ${groupId}
    order by h.score desc, h.id desc`);
  return found.map((r) => ({
    kind: "card",
    id: Number(r.id),
    type: r.type,
    summary: r.summary,
    messageIds: r.msg_ids.map(Number),
    topicId: Number(r.topic_id),
    taskStatus: r.task_status,
    due: r.due,
    createdAt: new Date(r.created_at),
  }));
}

/**
 * Messages by words, with their topic's words as context (D50): a short reply ("ок, беру") is
 * found through the topic it belongs to. The message's own words weigh most (A), the topic's
 * less (C); candidates come from both indexes.
 */
async function searchMessages(db: Db, groupId: GroupId, q: SearchQuery): Promise<SearchHit[]> {
  const text = q.text;
  const found = await db.execute<{
    id: number;
    author_id: number | null;
    author_name: string;
    sent_at: string;
    text: string;
    topic_id: number | null;
  }>(sql`
    with q as (select ${anyWord(text)} as q),
    candidates as (
      select m.id from messages m, q where m.group_id = ${groupId} and m.tsv @@ q.q
      union
      select mt.message_id from topics t join message_topics mt on mt.topic_id = t.id, q
      where t.group_id = ${groupId} and mt.group_id = ${groupId} and t.tsv @@ q.q
    )
    select m.id, m.tg_user_id as author_id, m.sent_at, m.text, t.id as topic_id,
      coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
        m.sender_chat_title, '?') as author_name
    from candidates c
    join messages m on m.id = c.id and m.group_id = ${groupId}
    left join message_topics mt on mt.message_id = m.id
    left join topics t on t.id = mt.topic_id
    left join members p on p.group_id = m.group_id and p.tg_user_id = m.tg_user_id
    cross join q
    where ${messageFilter(q.filters ?? {})}
    order by ts_rank(setweight(m.tsv, 'A') || setweight(coalesce(t.tsv, ''::tsvector), 'C'), q.q)
      desc, m.sent_at desc, m.id desc
    limit ${SEARCH_TOP}`);
  return found.map((r) => ({
    kind: "message",
    id: Number(r.id),
    authorId: r.author_id === null ? null : Number(r.author_id),
    authorName: r.author_name,
    sentAt: new Date(r.sent_at),
    text: r.text,
    topicId: r.topic_id === null ? null : Number(r.topic_id),
  }));
}
