// Test 1: forGroup(A) never reads or changes group B.

import type { AnsweringStore, GroupStore, IncomingMessage, Person } from "@ai-chat/domain";
import { type GroupId, TgChatId, TgMessageId, TgUserId } from "@ai-chat/domain";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openTestDb } from "./testing.ts";

const db = openTestDb();
afterAll(() => db.close());

const at = new Date("2026-12-20T10:00:00Z");
const ann: Person = {
  tgUserId: TgUserId.parse(11),
  firstName: "Аня",
  lastName: null,
  username: null,
  isBot: false,
};

async function makeGroup(chatId: number): Promise<GroupId> {
  return db.system.createGroup(
    { chatId: TgChatId.parse(chatId), type: "group", title: `Группа ${chatId}`, isForum: false },
    ann,
    at,
  );
}

function msg(chatId: number, msgId: number, text: string): IncomingMessage {
  return {
    chatId: TgChatId.parse(chatId),
    msgId: TgMessageId.parse(msgId),
    sentAt: at,
    editedAt: null,
    text,
    author: { kind: "user", user: ann },
    replyToMsgId: null,
    threadId: null,
    isTopicMessage: false,
    isAutomaticForward: false,
  };
}

/** Everything stored for one group, to compare before and after. */
async function snapshot(groupId: GroupId) {
  const [group] = await db.sql`select title, last_message_at from groups where id = ${groupId}`;
  const people = await db.sql`select tg_user_id::int, first_name, last_seen_at from members
    where group_id = ${groupId} order by tg_user_id`;
  const texts = await db.sql`select tg_chat_id::bigint::text, msg_id::int, text, edited_at
    from messages where group_id = ${groupId} order by tg_chat_id, msg_id`;
  return { group, people, texts };
}

// One call per method of GroupStore, made on group A with the same chat and message ids that
// group B has. A new method without a case here fails the coverage check below.
const calls: Record<
  keyof (GroupStore & AnsweringStore),
  (a: GroupStore & AnsweringStore) => Promise<unknown>
> = {
  rename: (a) => a.rename("Новое имя"),
  upsertMember: (a) => a.upsertMember({ ...ann, firstName: "Чужая" }, new Date("2027-01-01")),
  saveMessage: (a) => a.saveMessage(msg(-2, 1, "чужое сообщение")),
  // Reads only: that they find nothing of group B is checked in search.db.test.ts and
  // answering.db.test.ts.
  cards: (a) => a.cards({ limit: 10 }),
  messages: async (a) => {
    await a.messages({ limit: 10 });
    await a.messages({ around: 1, before: 5, after: 5 });
  },
  members: (a) => a.members(),
  title: (a) => a.title(),
  // Group B labeled 500 messages this month; group A labeled none.
  labeledThisMonth: async (a) => expect(await a.labeledThisMonth(at)).toBe(0),
  timeline: (a) => a.timeline({ limit: 10 }),
  sources: (a) => a.sources([1, 2, 3]),
  search: async (a) => {
    for (const target of ["topics", "cards", "messages"] as const) {
      await a.search({ target, text: "сообщение группы B", vector: null });
    }
  },
  applyEdit: async (a) => {
    const edit = { ...msg(-2, 1, "чужая правка"), editedAt: new Date("2027-01-01") };
    await a.applyEdit(edit, { insertIfMissing: false });
    await a.applyEdit(edit, { insertIfMissing: true });
  },
};

describe("forGroup isolation", () => {
  let groupA: GroupId;
  let groupB: GroupId;

  beforeEach(async () => {
    await db.reset();
    groupA = await makeGroup(-1);
    groupB = await makeGroup(-2);
    const b = db.forGroup(groupB);
    await b.upsertMember(ann, at);
    await b.saveMessage(msg(-2, 1, "сообщение группы B"));
    await db.sql`insert into usage (group_id, day, labeled_messages) values (${groupB}, '2026-12-20', 500)`;
  });

  it("has a case for every method", () => {
    expect(Object.keys(calls).sort()).toEqual(Object.keys(db.forGroup(groupA)).sort());
  });

  for (const [name, call] of Object.entries(calls)) {
    it(`${name} on group A leaves group B unchanged`, async () => {
      const before = await snapshot(groupB);
      await call(db.forGroup(groupA));
      expect(await snapshot(groupB)).toEqual(before);
    });
  }
});
