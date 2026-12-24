import type {
  AnsweringStore,
  CardRow,
  CardType,
  GroupId,
  MessageRow,
  TimelineRow,
} from "@ai-chat/domain";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { cardFilter, messageFilter, topicFilter } from "./filters.ts";
import { labeledInMonth } from "./labeling.ts";
import type * as schema from "./schema.ts";
import { searchStore } from "./search.ts";

type Db = PostgresJsDatabase<typeof schema>;

const authorName = sql`coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
  m.sender_chat_title, '?')`;

type MessageDbRow = {
  id: number;
  author_id: number | null;
  author_name: string;
  sent_at: string;
  text: string;
  topic_id: number | null;
};
const toMessage = (r: MessageDbRow): MessageRow => ({
  id: Number(r.id),
  authorId: r.author_id === null ? null : Number(r.author_id),
  authorName: r.author_name,
  sentAt: new Date(r.sent_at),
  text: r.text,
  topicId: r.topic_id === null ? null : Number(r.topic_id),
});
const messageColumns = sql`m.id, m.tg_user_id as author_id, ${authorName} as author_name,
  m.sent_at, m.text, mt.topic_id`;
const messageJoins = sql`left join message_topics mt on mt.message_id = m.id
  left join members p on p.group_id = m.group_id and p.tg_user_id = m.tg_user_id`;

/** One group's reads for the answering agent (D51); every statement is scoped by `groupId`. */
export function answeringStore(db: Db, groupId: GroupId): AnsweringStore {
  return {
    ...searchStore(db, groupId),

    async cards(q) {
      const where = sql`k.group_id = ${groupId} and k.replaced_by is null
        and ${q.type ? sql`k.type = ${q.type}` : sql`true`}
        and ${q.taskStatus ? sql`k.task_status = ${q.taskStatus}` : sql`true`}
        and ${cardFilter(q)}`;
      const [count] = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from cards k where ${where}`,
      );
      const rows =
        q.limit === 0
          ? []
          : await db.execute<{
              id: number;
              type: CardType;
              summary: string;
              people: number[];
              msg_ids: number[];
              due: string | null;
              task_status: "open" | "done" | null;
              topic_id: number;
              section: string;
              created_at: string;
            }>(sql`
              select k.id, k.type, k.summary, k.people, k.msg_ids, k.due::text as due,
                k.task_status, k.topic_id, s.name as section, k.created_at
              from cards k join topics t on t.id = k.topic_id join sections s on s.id = t.section_id
              where ${where}
              order by k.created_at ${q.oldest ? sql`asc` : sql`desc`}, k.id ${q.oldest ? sql`asc` : sql`desc`}
              limit ${q.limit}`);
      return {
        total: Number(count?.n ?? 0),
        rows: rows.map(
          (r): CardRow => ({
            id: Number(r.id),
            type: r.type,
            summary: r.summary,
            people: r.people.map(Number),
            messageIds: r.msg_ids.map(Number),
            due: r.due,
            taskStatus: r.task_status,
            topicId: Number(r.topic_id),
            section: r.section,
            createdAt: new Date(r.created_at),
          }),
        ),
      };
    },

    async messages(q) {
      if ("around" in q) {
        const person = q.person === undefined ? sql`true` : sql`m.tg_user_id = ${q.person}`;
        const rows = await db.execute<MessageDbRow>(sql`
          with c as (select sent_at, id from messages where group_id = ${groupId} and id = ${q.around})
          (select ${messageColumns} from messages m ${messageJoins}, c
            where m.group_id = ${groupId} and ${person} and (m.sent_at, m.id) <= (c.sent_at, c.id)
            order by m.sent_at desc, m.id desc limit ${q.before + 1})
          union all
          (select ${messageColumns} from messages m ${messageJoins}, c
            where m.group_id = ${groupId} and ${person} and (m.sent_at, m.id) > (c.sent_at, c.id)
            order by m.sent_at, m.id limit ${q.after})
          order by sent_at, id`);
        return rows.map(toMessage);
      }
      const rows = await db.execute<MessageDbRow>(sql`
        select * from (
          select ${messageColumns} from messages m ${messageJoins}
          where m.group_id = ${groupId} and ${messageFilter(q)}
          order by m.sent_at ${q.newest ? sql`desc` : sql`asc`}, m.id ${q.newest ? sql`desc` : sql`asc`}
          limit ${q.limit}) x
        order by sent_at, id`);
      return rows.map(toMessage);
    },

    async title() {
      const [row] = await db.execute<{ title: string | null }>(
        sql`select title from groups where id = ${groupId}`,
      );
      return row?.title ?? null;
    },

    async labeledThisMonth(now) {
      const [row] = await db.execute<{ n: string }>(
        sql`select ${labeledInMonth(groupId, now)} as n`,
      );
      return Number(row?.n ?? 0);
    },

    async members() {
      const rows = await db.execute<{
        id: number;
        name: string;
        username: string | null;
        is_bot: boolean;
      }>(sql`
        select tg_user_id as id, trim(concat_ws(' ', first_name, last_name)) as name, username, is_bot
        from members where group_id = ${groupId} order by last_seen_at desc`);
      return rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        username: r.username,
        isBot: r.is_bot,
      }));
    },

    async timeline(q) {
      const rows = await db.execute<{
        id: number;
        title: string;
        summary: string;
        section: string;
        first_at: string;
        last_at: string;
      }>(sql`
        select t.id, t.title, t.summary, s.name as section,
          (select min(m.sent_at) from message_topics mt join messages m on m.id = mt.message_id
            where mt.topic_id = t.id) as first_at,
          t.last_message_at as last_at
        from topics t join sections s on s.id = t.section_id
        where t.group_id = ${groupId} and ${topicFilter(q)}
        order by first_at, t.id
        limit ${q.limit}`);
      return rows.map(
        (r): TimelineRow => ({
          topicId: Number(r.id),
          title: r.title,
          summary: r.summary,
          section: r.section,
          firstMessageAt: new Date(r.first_at),
          lastMessageAt: new Date(r.last_at),
        }),
      );
    },

    async sources(ids) {
      if (ids.length === 0) return [];
      const rows = await db.execute<{
        id: number;
        author_name: string;
        sent_at: string;
        text: string;
        tg_chat_id: number;
        msg_id: number;
      }>(sql`
        select m.id, ${authorName} as author_name, m.sent_at, m.text, m.tg_chat_id, m.msg_id
        from messages m
        left join members p on p.group_id = m.group_id and p.tg_user_id = m.tg_user_id
        where m.group_id = ${groupId} and m.id in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`);
      return rows.map((r) => ({
        id: Number(r.id),
        authorName: r.author_name,
        sentAt: new Date(r.sent_at),
        text: r.text,
        tgChatId: Number(r.tg_chat_id),
        msgId: Number(r.msg_id),
      }));
    },
  };
}
