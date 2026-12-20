import { ingestUpdate } from "@ai-chat/core";
import { openTestDb } from "@ai-chat/core/testing";
import { botMembership } from "@ai-chat/core/testing/updates";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Background } from "./bot/bot.ts";
import { PURGE_EVERY_MS, startPurge } from "./jobs.ts";
import { formatLog, type Log } from "./log.ts";
import { TEST_DATABASE } from "./test-setup.ts";

const db = openTestDb(TEST_DATABASE);
afterAll(() => db.close());
beforeEach(() => db.reset());
afterEach(() => vi.useRealTimers());

const removedAt = new Date("2026-12-01T10:00:00Z");
const day = 24 * 60 * 60 * 1000;

describe("hourly purge", () => {
  it("deletes a removed group on the first tick after 7 days", async () => {
    const chat = { id: -4001 };
    const people = { by: { id: 11 }, bot: { id: 99 } };
    await ingestUpdate(
      db.system,
      botMembership({
        chat,
        ...people,
        from: "left",
        to: "member",
        at: new Date(removedAt.getTime() - day),
      }),
      removedAt,
    );
    await ingestUpdate(
      db.system,
      botMembership({ chat, ...people, from: "member", to: "left", at: removedAt }),
      removedAt,
    );

    let clock = new Date(removedAt.getTime() + 7 * day - PURGE_EVERY_MS / 2);
    const logs: ReturnType<typeof formatLog>[] = [];
    const log: Log = (event, fields) => logs.push(formatLog(event, fields));
    const background = new Background(log);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const stop = startPurge({ db, now: () => clock, log, background });

    await background.drain();
    const [before] = await db.sql`select count(*)::int as n from groups`;
    expect(before?.n).toBe(1);

    clock = new Date(clock.getTime() + PURGE_EVERY_MS);
    vi.advanceTimersByTime(PURGE_EVERY_MS);
    await background.drain();
    stop();
    const [after] = await db.sql`select count(*)::int as n from groups`;
    expect(after?.n).toBe(0);
    expect(logs).toEqual([{ event: "groups.purged", count: 1 }]);
  });
});
