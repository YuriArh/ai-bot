// The label-lab database (tools/label-lab): a scratch database in the local container where
// candidate models label the same messages side by side, each in its own group. It is kept between
// runs, so one model can be run again while the others' results stay. Never used by the app.
import { GroupId } from "@ai-chat/domain";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createDb, type Database } from "./index.ts";
import { ensureLocalDatabase, localDatabaseUrl } from "./testing.ts";

export type LabQuote = { author: string; sentAt: Date; text: string };

export type LabReport = {
  windows: { done: number; failed: number; errors: string[] };
  /** From the first window claimed to the last one finished. */
  seconds: number;
  usage: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    costUsd: number;
  };
  topics: {
    id: number;
    title: string;
    summary: string;
    section: string;
    entities: string[];
    messages: LabQuote[];
  }[];
  cards: {
    topicId: number;
    type: string;
    summary: string;
    due: string | null;
    sharpness: number | null;
    taskStatus: string | null;
    replaced: boolean;
    quotes: LabQuote[];
  }[];
};

export type LabDatabase = Database & {
  report(groupId: GroupId): Promise<LabReport>;
  /** The group of a Telegram chat id, if that chat was replayed before. */
  groupOfChat(tgChatId: number): Promise<GroupId | undefined>;
  /** Deletes a group with everything in it, to run its model again from scratch. */
  dropGroup(groupId: GroupId): Promise<void>;
};

export async function openLabDb(): Promise<LabDatabase> {
  const url = localDatabaseUrl("ai_chat_lab");
  await ensureLocalDatabase(url);
  const db = createDb(url);
  const client = postgres(url, { max: 1, onnotice: () => {} });
  const q = drizzle({ client });
  return {
    ...db,
    async report(groupId) {
      const author = sql`coalesce(nullif(trim(mb.first_name || ' ' || coalesce(mb.last_name, '')), ''),
        m.sender_chat_title, '?')`;
      const quote = sql`json_build_object('author', ${author}, 'sentAt', m.sent_at, 'text', m.text)`;
      const [w] = await q.execute<{
        done: string;
        failed: string;
        errors: string[] | null;
        seconds: string | null;
      }>(sql`
        select count(*) filter (where status = 'done') as done,
          count(*) filter (where status = 'failed') as failed,
          array_agg(error) filter (where error is not null) as errors,
          extract(epoch from max(greatest(claimed_at, labeled_at)) - min(claimed_at)) as seconds
        from chunks where group_id = ${groupId}`);
      const [u] = await q.execute<Record<string, string | null>>(sql`
        select sum(calls) as calls, sum(input_tokens) as input, sum(output_tokens) as output,
          sum(cached_tokens) as cached, sum(cost_usd) as cost
        from usage where group_id = ${groupId}`);
      const topics = await q.execute<LabReport["topics"][number] & { messages: LabQuote[] }>(sql`
        select t.id::int as id, t.title, t.summary, s.name as section, t.entities,
          coalesce((select json_agg(${quote} order by m.sent_at, m.id)
            from message_topics mt join messages m on m.id = mt.message_id
            left join members mb on mb.group_id = m.group_id and mb.tg_user_id = m.tg_user_id
            where mt.topic_id = t.id), '[]') as messages
        from topics t join sections s on s.id = t.section_id
        where t.group_id = ${groupId}
        order by s.name, t.last_message_at`);
      const cards = await q.execute<LabReport["cards"][number]>(sql`
        select c.topic_id::int as "topicId", c.type, c.summary, c.due::text as due,
          c.sharpness::int as sharpness, c.task_status as "taskStatus",
          c.replaced_by is not null as replaced,
          coalesce((select json_agg(${quote} order by m.sent_at, m.id) from messages m
            left join members mb on mb.group_id = m.group_id and mb.tg_user_id = m.tg_user_id
            where m.id = any(c.msg_ids) and m.group_id = c.group_id), '[]') as quotes
        from cards c where c.group_id = ${groupId}
        order by c.id`);
      const n = (v: string | null | undefined) => Number(v ?? 0);
      const dated = (list: LabQuote[]) => list.map((x) => ({ ...x, sentAt: new Date(x.sentAt) }));
      return {
        windows: { done: n(w?.done), failed: n(w?.failed), errors: w?.errors ?? [] },
        seconds: n(w?.seconds),
        usage: {
          calls: n(u?.calls),
          inputTokens: n(u?.input),
          outputTokens: n(u?.output),
          cachedTokens: n(u?.cached),
          costUsd: n(u?.cost),
        },
        topics: [...topics].map((t) => ({ ...t, messages: dated(t.messages) })),
        cards: [...cards].map((c) => ({ ...c, quotes: dated(c.quotes) })),
      };
    },
    async groupOfChat(tgChatId) {
      const [g] = await q.execute<{ id: string }>(
        sql`select id from groups where tg_chat_id = ${tgChatId}`,
      );
      return g ? GroupId.parse(Number(g.id)) : undefined;
    },
    async dropGroup(groupId) {
      await q.execute(sql`delete from groups where id = ${groupId}`);
    },
    async close() {
      await Promise.all([db.close(), client.end()]);
    },
  };
}
