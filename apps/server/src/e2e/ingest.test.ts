import { botMembership, editedMessage, textMessage } from "@ai-chat/domain/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { noticeText } from "../telegram/notice.ts";
import { botInfo } from "../testing/bot-info.ts";
import { startWorld, testDb, type World } from "../testing/world.ts";

const t0 = new Date("2026-12-20T10:00:00Z");
const group = { id: -4001 };
const ann = { id: 11, first_name: "Аня" };
const bot = { id: botInfo.id };

let world: World;
afterAll(() => testDb.close());
beforeEach(() => testDb.reset());
afterEach(() => world.stop());

const added = () =>
  botMembership({ chat: group, by: ann, bot, from: "left", to: "member", at: t0 });
const removed = () =>
  botMembership({ chat: group, by: ann, bot, from: "member", to: "left", at: t0 });
const said = (msgId: number, text = "привет") =>
  textMessage({ chat: group, from: ann, msgId, text, at: t0 });

async function count(table: "groups" | "messages") {
  const [row] = await testDb.sql`select count(*)::int as n from ${testDb.sql(table)}`;
  return row?.n;
}

const forbidden = () =>
  Response.json(
    { ok: false, error_code: 403, description: "Forbidden: bot is not a member of the group chat" },
    { status: 403 },
  );

describe("updates from Telegram", () => {
  it("test 4: rejects a missing or wrong secret and stores nothing", async () => {
    world = await startWorld({ at: t0 });
    expect((await world.post(added(), null)).status).toBe(401);
    expect((await world.post(added(), "x".repeat(40))).status).toBe(401);
    expect(await count("groups")).toBe(0);
  });

  it("test 8: sends the notice once, after the webhook answer, naming the bot and not the private chat", async () => {
    world = await startWorld({ at: t0 });
    const res = await world.deliver(added());
    expect(res.status).toBe(200);
    expect(world.telegram).toEqual([]);
    await world.server.idle();
    expect((await world.post(added())).status).toBe(200);
    expect(world.telegram).toEqual([
      { method: "sendMessage", payload: { chat_id: -4001, text: noticeText("dev_bot") } },
    ]);
    expect(noticeText("dev_bot")).toContain("@dev_bot");
    expect(noticeText("dev_bot")).toContain("я Эхо");
    expect(noticeText("dev_bot")).not.toMatch(/личк/);
  });

  it("stores group messages and their edits", async () => {
    world = await startWorld({ at: t0 });
    await world.post(added());
    await world.post(said(1, "берём у Петрова"));
    const edit = editedMessage({
      chat: group,
      from: ann,
      msgId: 1,
      text: "берём у Сидорова",
      at: t0,
      editedAt: new Date(t0.getTime() + 60_000),
    });
    expect((await world.post(edit)).status).toBe(200);
    const rows = await testDb.sql`select text, edited_at from messages`;
    expect(rows).toEqual([
      { text: "берём у Сидорова", edited_at: new Date(t0.getTime() + 60_000) },
    ]);
  });

  it("stores nothing from a group the bot was removed from", async () => {
    world = await startWorld({ at: t0 });
    await world.post(added());
    await world.post(removed());
    await world.post(said(1));
    expect(await count("messages")).toBe(0);
  });

  it("answers 200 when the notice cannot be sent, logs it without text, and does not send it again", async () => {
    world = await startWorld({ at: t0, telegram: forbidden });
    expect((await world.post(added())).status).toBe(200);
    await world.post(added());
    expect(world.telegram).toHaveLength(1);
    expect(world.logs).toContainEqual({ event: "notice.failed", error: "GrammyError" });
    expect(JSON.stringify(world.logs)).not.toContain("Forbidden");
  });

  it("answers 200 to an update it cannot parse, and logs the skip", async () => {
    world = await startWorld({ at: t0 });
    expect((await world.post({ update_id: 7, message: { chat: "oops" } })).status).toBe(200);
    expect(world.logs).toContainEqual({
      event: "update.skipped",
      updateId: 7,
      chatId: null,
      reason: "unparsable",
    });
  });
});
