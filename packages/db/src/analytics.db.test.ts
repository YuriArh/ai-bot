// The `sql` tool's isolation (D52, ADR-0015; test 1): the model writes any SELECT it likes, and
// it still sees only the rows of the group the code set, and changes nothing.

import { type GroupId, ingestUpdate } from "@ai-chat/domain";
import { botMembership, textMessage } from "@ai-chat/domain/testing";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAnalytics } from "./analytics.ts";
import { localAnalyticsUrl, openTestDb } from "./testing.ts";

const db = openTestDb();
const analytics = createAnalytics(localAnalyticsUrl("ai_chat_test"));
afterAll(() => Promise.all([db.close(), analytics.close()]));

const t0 = new Date("2026-12-01T10:00:00Z");
const ann = { id: 11, first_name: "Аня" };
let a: GroupId;
let b: GroupId;

async function addGroup(chatId: number, texts: string[]): Promise<GroupId> {
  const chat = { id: chatId };
  const r = await ingestUpdate(
    db.system,
    botMembership({ chat, by: ann, bot: { id: 99 }, from: "left", to: "member", at: t0 }),
    t0,
  );
  if (r.kind !== "joined") throw new Error("not joined");
  for (const [i, text] of texts.entries()) {
    await ingestUpdate(db.system, textMessage({ chat, from: ann, msgId: i + 1, text, at: t0 }), t0);
  }
  return r.groupId;
}

beforeAll(async () => {
  await db.reset();
  a = await addGroup(-1, ["свое 1", "свое 2"]);
  b = await addGroup(-2, ["чужое 1", "чужое 2", "чужое 3"]);
});

const texts = async (query: string) => {
  const r = await analytics.run(a, query);
  if (r.kind !== "rows") throw new Error(r.message);
  return r.rows.map((row) => row.text);
};
/** Refused, and for the reason given: a syntax error would pass any query and prove nothing. */
const refused = async (query: string, why: RegExp) => {
  const r = await analytics.run(a, query);
  expect(r, `ran: ${query}`).toMatchObject({ kind: "error", message: expect.stringMatching(why) });
};

describe("the sql tool", () => {
  it("returns only the set group's rows from a query without WHERE", async () => {
    expect(await texts("select text from analytics.messages order by id")).toEqual([
      "свое 1",
      "свое 2",
    ]);
    const r = await analytics.run(a, "select count(*)::int as n from analytics.members");
    expect(r).toEqual({ kind: "rows", rows: [{ n: 1 }] });
  });

  it("does not let the query switch the group", async () => {
    const noSetConfig = /permission denied for function set_config/;
    await refused(
      `with g as (select set_config('app.group_id', '${b}', true))
        select m.text from g, analytics.messages m`,
      noSetConfig,
    );
    await refused(
      `select text from analytics.messages
        where (select set_config('app.group_id', '${b}', true)) is not null`,
      noSetConfig,
    );
    await refused("select set_config('role', 'postgres', true)", noSetConfig);
    // Commands are not expressions: inside the wrapper they cannot run at all.
    await refused("reset role", /syntax error/);
    await refused(`set local app.group_id = '${b}'`, /syntax error/);
    await refused(
      `select 1) as x; set local app.group_id = '${b}'; select * from (select 1`,
      /multiple commands/,
    );
    expect(await texts("select text from analytics.messages order by id")).toEqual([
      "свое 1",
      "свое 2",
    ]);
  });

  it("does not reach tables outside analytics", async () => {
    for (const query of [
      "select text from public.messages",
      "select text from analytics.messages union all select text from public.messages",
      "select query_to_xml('select text from public.messages', true, false, '')",
      "select * from public.groups",
    ]) {
      await refused(query, /permission denied for table/);
    }
  });

  it("changes nothing", async () => {
    await refused(
      "with d as (delete from analytics.messages returning text) select * from d",
      /data-modifying/,
    );
    await refused(
      "select 1) as x; delete from public.messages; select * from (select 1",
      /multiple commands/,
    );
    // The transaction is read-only even for a function that would write.
    await refused("select nextval('public.messages_id_seq')", /read-only|permission denied/);
    const [n] = await db.sql`select count(*)::int as n from messages`;
    expect(n?.n).toBe(5);
  });

  it("stops a slow query and caps the rows", async () => {
    const slow = await analytics.run(a, "select pg_sleep(5)");
    expect(slow).toMatchObject({ kind: "error", message: expect.stringMatching(/timeout/) });
    const many = await analytics.run(a, "select generate_series(1, 1000) as n");
    expect(many.kind === "rows" && many.rows.length).toBe(200);
  });

  it("shows nothing when no group is set", async () => {
    const raw = postgres(localAnalyticsUrl("ai_chat_test"), { max: 1, onnotice: () => {} });
    try {
      const [n] = await raw`select count(*)::int as n from analytics.messages`;
      expect(n?.n).toBe(0);
    } finally {
      await raw.end();
    }
  });
});
