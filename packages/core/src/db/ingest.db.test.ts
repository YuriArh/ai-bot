// Ingestion against the real database: tests 5, 6, 7 and the update-order cases of the plan.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GroupId } from "../ingest/ids.ts";
import { ingestUpdate } from "../ingest/ingest.ts";
import { expiryCutoff } from "../ingest/lifecycle.ts";
import {
  botMembership,
  editedMessage,
  GROUP_ANONYMOUS_BOT,
  migration,
  textMessage,
} from "../testing/updates.ts";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());
beforeEach(() => db.reset());

const t0 = new Date("2026-12-01T10:00:00Z");
const later = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const days = (n: number) => later(n * 24 * 60);

const group = { id: -4001 };
const supergroup = { id: -1004001, type: "supergroup" as const };
const ann = { id: 11, first_name: "Аня" };
const bot = { id: 99 };

const ingest = (update: unknown, now = t0) => ingestUpdate(db.system, update, now);
const add = (chat = group, at = t0) =>
  ingest(botMembership({ chat, by: ann, bot, from: "left", to: "member", at }), at);
const kick = (chat = group, at = t0) =>
  ingest(botMembership({ chat, by: ann, bot, from: "member", to: "kicked", at }), at);
const say = (msgId: number, text: string, chat: { id: number } = group, at = later(1)) =>
  ingest(textMessage({ chat, from: ann, msgId, text, at }), at);

async function groupsRows() {
  return db.sql`select id::int, tg_chat_id::bigint::text as chat, previous_tg_chat_id::bigint::text as previous,
    status, welcomed_at from groups order by id`;
}
async function texts() {
  const rows = await db.sql`select text from messages order by tg_chat_id, msg_id`;
  return rows.map((r) => r.text);
}

describe("joining and leaving", () => {
  it("creates a group when the bot is added and sends the notice once", async () => {
    const first = await add();
    expect(first).toMatchObject({ kind: "joined", chatId: -4001 });
    if (first.kind !== "joined") return;
    // The same update delivered twice, then a promotion to admin: one group, one notice.
    expect(await add()).toMatchObject({ kind: "joined", groupId: first.groupId });
    await ingest(
      botMembership({ chat: group, by: ann, bot, from: "member", to: "administrator", at: t0 }),
    );
    expect(await groupsRows()).toHaveLength(1);
    expect(await db.system.claimWelcome(first.groupId, t0)).toBe(true);
    expect(await db.system.claimWelcome(first.groupId, t0)).toBe(false);
  });

  it("skips messages from chats it has no active group for", async () => {
    expect(await say(1, "до добавления")).toMatchObject({
      kind: "skipped",
      reason: "no-active-group",
    });
    expect(await texts()).toEqual([]);
  });

  it("test 5: deletes a group 7 days after removal, keeps it before, restores it within 7 days", async () => {
    await add();
    await say(1, "Решили выпускать в пятницу");
    await kick(group, later(2));

    expect(await db.system.purgeRemovedBefore(expiryCutoff(days(6)))).toBe(0);
    expect(await texts()).toEqual(["Решили выпускать в пятницу"]);

    // Back after 3 days: same group, history kept, the notice is due again.
    const back = await add(group, days(3));
    expect(back).toMatchObject({ kind: "joined" });
    expect(await groupsRows()).toMatchObject([{ status: "active", welcomed_at: null }]);
    expect(await texts()).toEqual(["Решили выпускать в пятницу"]);

    await kick(group, days(4));
    expect(await db.system.purgeRemovedBefore(expiryCutoff(days(12)))).toBe(1);
    expect(await groupsRows()).toEqual([]);
    const [{ n }] = (await db.sql`select
      (select count(*) from messages) + (select count(*) from members) as n`) as unknown as [
      { n: string },
    ];
    expect(Number(n)).toBe(0);
  });

  it("replaces an expired group when the bot returns before the hourly purge", async () => {
    await add();
    await say(1, "старое");
    await kick(group, later(2));
    const back = await add(group, new Date(later(2).getTime() + 7 * 24 * 3600_000 + 30 * 60_000));
    expect(back).toMatchObject({ kind: "joined" });
    expect(await groupsRows()).toMatchObject([{ status: "active" }]);
    expect(await texts()).toEqual([]);
  });

  it("applies an edit to a message kept through a removal and restore", async () => {
    await add();
    await say(1, "в пятницу");
    await kick(group, later(2));
    await add(group, days(3));
    await ingest(
      editedMessage({
        chat: group,
        from: ann,
        msgId: 1,
        text: "в субботу",
        at: later(1),
        editedAt: days(4),
      }),
      days(4),
    );
    expect(await texts()).toEqual(["в субботу"]);
  });

  it("does not bring a removed group back when a message arrives after the removal", async () => {
    await add();
    await kick(group, later(2));
    expect(await say(5, "написано до удаления, пришло после", group, later(1))).toMatchObject({
      kind: "skipped",
      reason: "no-active-group",
    });
    expect(await groupsRows()).toMatchObject([{ status: "removed" }]);
  });
});

describe("messages", () => {
  beforeEach(async () => {
    await add();
  });

  it("test 6: the same update twice stores one message", async () => {
    const u = textMessage({ chat: group, from: ann, msgId: 1, text: "раз", at: later(1) });
    await ingest(u);
    await ingest(u);
    expect(await texts()).toEqual(["раз"]);
  });

  it("test 7: an edit updates the text and edited_at", async () => {
    await say(1, "в пятницу");
    await ingest(
      editedMessage({
        chat: group,
        from: ann,
        msgId: 1,
        text: "в субботу",
        at: later(1),
        editedAt: later(5),
      }),
    );
    const [row] = await db.sql`select text, edited_at from messages`;
    expect(row).toEqual({ text: "в субботу", edited_at: later(5) });
  });

  it("stores an edit whose original never arrived, skips edits of messages before the bot", async () => {
    const edit = (msgId: number, sentAt: Date) =>
      editedMessage({
        chat: group,
        from: ann,
        msgId,
        text: `правка ${msgId}`,
        at: sentAt,
        editedAt: later(9),
      });
    await ingest(edit(2, later(1)));
    expect(await ingest(edit(3, later(-60)))).toMatchObject({ reason: "edit-before-join" });
    expect(await texts()).toEqual(["правка 2"]);
  });

  it("keeps members, but not the service account of an anonymous admin", async () => {
    await say(1, "привет");
    await ingest(
      textMessage({
        chat: group,
        from: { id: GROUP_ANONYMOUS_BOT, is_bot: true },
        msgId: 2,
        text: "объявление",
        at: later(2),
        extra: { sender_chat: { id: group.id, type: "group", title: "Группа" } },
      }),
    );
    const people = await db.sql`select tg_user_id::int from members`;
    expect(people).toEqual([{ tg_user_id: 11 }]);
    const [anon] = await db.sql`select tg_user_id, sender_chat_id::bigint::text as sender
      from messages where msg_id = 2`;
    expect(anon).toEqual({ tg_user_id: null, sender: "-4001" });
  });
});

describe("supergroup migration", () => {
  const m = migration({ fromChatId: group.id, toChatId: supergroup.id, by: ann, at: later(10) });

  async function expectMigrated() {
    expect(await groupsRows()).toMatchObject([
      { chat: "-1004001", previous: "-4001", status: "active" },
    ]);
  }

  beforeEach(async () => {
    await add();
    await say(1, "в обычной группе");
  });

  it("moves the group to the new chat id from either service message, in either order", async () => {
    await ingest(m.inSupergroup);
    await ingest(m.inOldGroup);
    await expectMigrated();
    await say(1, "в супергруппе", supergroup, later(11));
    // Message id 1 exists in both chats: both are kept.
    expect(await texts()).toEqual(["в супергруппе", "в обычной группе"]);
  });

  it("works with the old-group message first", async () => {
    await ingest(m.inOldGroup);
    await ingest(m.inSupergroup);
    await expectMigrated();
  });

  it("keeps the notice mark when the supergroup's own row was welcomed first", async () => {
    // Seen live 2026-12-20: Telegram reports the bot added to the supergroup before the
    // migration. That row gets its notice; after the merge the group must stay welcomed.
    const joined = await add(supergroup, later(10));
    if (joined.kind !== "joined") throw new Error("expected joined");
    expect(await db.system.claimWelcome(joined.groupId, later(10))).toBe(true);
    await ingest(m.inOldGroup);
    await expectMigrated();
    const [only] = await groupsRows();
    expect(only?.welcomed_at).not.toBeNull();
    expect(await db.system.claimWelcome(GroupId.parse(only?.id), later(12))).toBe(false);
  });

  it("merges a group already made for the supergroup", async () => {
    // The bot heard about the supergroup (membership) before either service message.
    await add(supergroup, later(10));
    await say(2, "в супергруппе", supergroup, later(11));
    await ingest(m.inOldGroup);
    await expectMigrated();
    const [only] = await groupsRows();
    const owners = await db.sql`select distinct group_id::int from messages`;
    expect(owners).toEqual([{ group_id: GroupId.parse(only?.id) }]);
    expect(await texts()).toEqual(["в супергруппе", "в обычной группе"]);
  });

  it("skips a supergroup message that arrives before both service messages, keeps one group", async () => {
    // Known limit: without the migration there is no group for the new chat id yet, so this one
    // message is lost (logged as no-active-group). Telegram sends the service message first.
    expect(await say(5, "раньше перехода", supergroup, later(10))).toMatchObject({
      kind: "skipped",
      reason: "no-active-group",
    });
    await ingest(m.inOldGroup);
    await ingest(m.inSupergroup);
    await expectMigrated();
    expect(await texts()).toEqual(["в обычной группе"]);
  });

  it("stays active when the old chat was left before the migration", async () => {
    await kick(group, later(10));
    await add(supergroup, later(10));
    await ingest(m.inOldGroup);
    await expectMigrated();
    expect(await say(2, "после перехода", supergroup, later(11))).toMatchObject({ kind: "stored" });
  });

  it("ignores the old chat being left after the migration", async () => {
    await ingest(m.inOldGroup);
    await kick(group, later(12));
    await expectMigrated();
  });
});
