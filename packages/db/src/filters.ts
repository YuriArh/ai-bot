import type { Filters } from "@ai-chat/domain";
import { type SQL, sql } from "drizzle-orm";

const and = (parts: (SQL | false | undefined)[]): SQL => {
  const kept = parts.filter((p): p is SQL => p !== false && p !== undefined);
  return kept.length === 0 ? sql`true` : sql.join(kept, sql` and `);
};

const period = (column: SQL, f: Filters) =>
  and([
    f.since && sql`${column} >= ${f.since.toISOString()}::timestamptz`,
    f.until && sql`${column} <= ${f.until.toISOString()}::timestamptz`,
  ]);

/** A message `m` (of the group) by its author, time and its topic's section. */
export const messageFilter = (f: Filters): SQL =>
  and([
    f.person !== undefined && sql`m.tg_user_id = ${f.person}`,
    period(sql`m.sent_at`, f),
    f.section !== undefined &&
      sql`exists (select 1 from message_topics fmt join topics ft on ft.id = fmt.topic_id
        join sections fs on fs.id = ft.section_id
        where fmt.message_id = m.id and fs.name = ${f.section})`,
  ]);

const withoutSection = ({ section: _, ...rest }: Filters): Filters => rest;

/** A topic `t` by its section and by having messages of the person in the period. */
export const topicFilter = (f: Filters): SQL =>
  and([
    f.section !== undefined &&
      sql`exists (select 1 from sections fs where fs.id = t.section_id and fs.name = ${f.section})`,
    (f.person !== undefined || f.since || f.until) &&
      sql`exists (select 1 from message_topics fmt join messages m on m.id = fmt.message_id
        where fmt.topic_id = t.id and ${messageFilter(withoutSection(f))})`,
  ]);

/** A card `k` by the people it names, its topic's section and the time of its messages. */
export const cardFilter = (f: Filters): SQL =>
  and([
    f.person !== undefined && sql`${f.person} = any(k.people)`,
    f.section !== undefined &&
      sql`exists (select 1 from topics ft join sections fs on fs.id = ft.section_id
        where ft.id = k.topic_id and fs.name = ${f.section})`,
    (f.since || f.until) &&
      sql`exists (select 1 from messages m where m.id = any(k.msg_ids) and ${period(sql`m.sent_at`, f)})`,
  ]);
