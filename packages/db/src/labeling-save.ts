import type { GroupId, LabelingPlan, PlannedCard, PlannedTopic, Window } from "@ai-chat/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "./schema.ts";
import { cards, chunks, messageTopics, sections, topics } from "./schema.ts";
import { addUsage } from "./usage.ts";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

type Meta = { model: string; promptVersion: string };

export async function saveLabeling(
  db: Db,
  w: Window,
  plan: LabelingPlan,
  meta: Meta,
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const chunk = await lockLeasedWindow(tx, w);
    if (!chunk) return false;
    await forgetEarlierRun(tx, w);
    const topicIds = await saveTopics(tx, w, plan.topics, meta, now);
    const cardIds = await saveCards(tx, w, plan.cards, topicIds, meta, now);
    await closeCards(tx, w, plan.closeCards);
    await replaceCards(tx, w, plan.replaceCards, cardIds);
    await deleteEmptyTopics(tx, w.groupId);
    await finishWindow(tx, w, now);
    if (chunk.labeledAt === null) {
      const labeled = w.messages.filter((m) => !m.isContext).length;
      await addUsage(tx, w.groupId, now, { labeledMessages: labeled });
    }
    return true;
  });
}

async function lockLeasedWindow(tx: Tx, w: Window) {
  const [chunk] = await tx
    .select({ labeledAt: chunks.labeledAt })
    .from(chunks)
    .where(
      and(
        eq(chunks.id, w.chunkId),
        eq(chunks.groupId, w.groupId),
        eq(chunks.status, "running"),
        eq(chunks.lease, w.lease),
      ),
    )
    .for("update");
  return chunk;
}

// Labeling a window again replaces what it made before, and only that. A later window that closed
// or replaced one of those cards loses its target, so it is labeled again and decides on the new
// cards: a card cannot be matched to its remade self reliably.
async function forgetEarlierRun(tx: Tx, w: Window): Promise<void> {
  await tx.execute(sql`
    update chunks set stale = true
    where group_id = ${w.groupId} and id in (
      select k.closed_by_chunk_id from cards k
      where k.chunk_id = ${w.chunkId} and k.closed_by_chunk_id > ${w.chunkId}
      union
      select r.chunk_id from cards k join cards r on r.id = k.replaced_by
      where k.chunk_id = ${w.chunkId} and r.chunk_id > ${w.chunkId})`);
  await tx.delete(cards).where(eq(cards.chunkId, w.chunkId));
  await tx
    .update(cards)
    .set({ taskStatus: "open", closedByChunkId: null })
    .where(and(eq(cards.groupId, w.groupId), eq(cards.closedByChunkId, w.chunkId)));
  await tx.update(messageTopics).set({ topicId: null }).where(eq(messageTopics.chunkId, w.chunkId));
}

async function saveTopics(
  tx: Tx,
  w: Window,
  planned: PlannedTopic[],
  meta: Meta,
  now: Date,
): Promise<number[]> {
  const sectionIds = await upsertSections(tx, w.groupId, [
    ...new Set(planned.map((t) => t.section)),
  ]);
  const sentAt = new Map(w.messages.map((m) => [m.id, m.sentAt]));
  const topicIds: number[] = [];
  for (const t of planned) {
    const fields = topicFields(t, sectionIds.get(t.section) as number, meta);
    const last = latest(t.messageIds.map((id) => sentAt.get(id)));
    const id =
      (t.existingId === null ? undefined : await updateTopic(tx, w, t.existingId, fields, last)) ??
      (await insertTopic(tx, w, fields, last ?? now));
    topicIds.push(id);
    if (t.messageIds.length > 0) {
      await tx
        .update(messageTopics)
        .set({ topicId: id })
        .where(
          and(eq(messageTopics.chunkId, w.chunkId), inArray(messageTopics.messageId, t.messageIds)),
        );
    }
  }
  return topicIds;
}

function latest(dates: (Date | undefined)[]): Date | null {
  return dates.reduce<Date | null>((acc, at) => (at && (!acc || at > acc) ? at : acc), null);
}

function topicFields(t: PlannedTopic, sectionId: number, meta: Meta) {
  return {
    embedding: null,
    embeddingModel: null,
    sectionId,
    title: t.title,
    summary: t.summary,
    entities: t.entities,
    model: meta.model,
    promptVersion: meta.promptVersion,
    tsv: sql`setweight(to_tsvector('russian', ${t.title}), 'A')
      || setweight(to_tsvector('russian', ${t.summary}), 'B')
      || to_tsvector('russian', ${t.entities.join(" ")})`,
  };
}

type TopicFields = ReturnType<typeof topicFields>;

async function updateTopic(
  tx: Tx,
  w: Window,
  topicId: number,
  fields: TopicFields,
  last: Date | null,
): Promise<number | undefined> {
  const [row] = await tx
    .update(topics)
    .set({
      ...fields,
      ...(last && {
        lastMessageAt: sql`greatest(${topics.lastMessageAt}, ${last.toISOString()}::timestamptz)`,
      }),
    })
    .where(and(eq(topics.id, topicId), eq(topics.groupId, w.groupId)))
    .returning({ id: topics.id });
  if (row === undefined) return undefined;
  // A card's vector carries its topic's title, so the embedding job computes it again.
  await tx
    .update(cards)
    .set({ embedding: null, embeddingModel: null })
    .where(and(eq(cards.topicId, row.id), eq(cards.groupId, w.groupId)));
  return row.id;
}

async function insertTopic(tx: Tx, w: Window, fields: TopicFields, last: Date): Promise<number> {
  const [row] = await tx
    .insert(topics)
    .values({ groupId: w.groupId, ...fields, lastMessageAt: last })
    .returning({ id: topics.id });
  if (!row) throw new Error("topic insert returned no row");
  return row.id;
}

async function saveCards(
  tx: Tx,
  w: Window,
  planned: PlannedCard[],
  topicIds: number[],
  meta: Meta,
  now: Date,
): Promise<number[]> {
  const cardIds: number[] = [];
  for (const c of planned) {
    const [row] = await tx
      .insert(cards)
      .values({
        groupId: w.groupId,
        topicId: topicIds[c.topic] as number,
        chunkId: w.chunkId,
        type: c.type,
        summary: c.summary,
        people: c.people,
        msgIds: c.messageIds,
        due: c.due,
        taskStatus: c.type === "task" ? "open" : null,
        sharpness: c.sharpness,
        model: meta.model,
        promptVersion: meta.promptVersion,
        createdAt: now,
      })
      .returning({ id: cards.id });
    if (!row) throw new Error("card insert returned no row");
    cardIds.push(row.id);
  }
  return cardIds;
}

async function closeCards(tx: Tx, w: Window, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(cards)
    .set({ taskStatus: "done", closedByChunkId: w.chunkId })
    .where(and(eq(cards.groupId, w.groupId), inArray(cards.id, ids), eq(cards.taskStatus, "open")));
}

// Only a card nobody replaced yet: when an earlier window is labeled again, a later window's
// replacement of the same card stands, as a later close does.
async function replaceCards(
  tx: Tx,
  w: Window,
  replacements: LabelingPlan["replaceCards"],
  cardIds: number[],
): Promise<void> {
  for (const r of replacements) {
    await tx
      .update(cards)
      .set({ replacedBy: cardIds[r.by] as number })
      .where(and(eq(cards.groupId, w.groupId), eq(cards.id, r.cardId), isNull(cards.replacedBy)));
  }
}

async function deleteEmptyTopics(tx: Tx, groupId: GroupId): Promise<void> {
  await tx.execute(sql`
    delete from topics t where t.group_id = ${groupId}
      and not exists (select 1 from message_topics mt where mt.topic_id = t.id)`);
}

async function finishWindow(tx: Tx, w: Window, now: Date): Promise<void> {
  await tx
    .update(chunks)
    .set({
      status: "done",
      lease: null,
      leaseUntil: null,
      labeledAt: now,
      attempts: 0,
      retryAt: null,
      error: null,
    })
    .where(eq(chunks.id, w.chunkId));
}

async function upsertSections(tx: Tx, groupId: GroupId, names: string[]) {
  if (names.length > 0) {
    await tx
      .insert(sections)
      .values(names.map((name) => ({ groupId, name })))
      .onConflictDoNothing();
  }
  const rows = await tx
    .select({ id: sections.id, name: sections.name })
    .from(sections)
    .where(and(eq(sections.groupId, groupId), inArray(sections.name, names)));
  return new Map(rows.map((r) => [r.name, r.id]));
}
