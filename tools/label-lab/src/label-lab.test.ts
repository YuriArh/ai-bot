import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestDb } from "@ai-chat/db/testing";
import { ingestUpdate } from "@ai-chat/domain";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { estimate, parsePrices } from "./estimate.ts";
import { renderCompare } from "./report.ts";
import {
  botApiChatId,
  ChatExport,
  lastDays,
  plainText,
  readExport,
  sentAt,
  talk,
  toUpdates,
  voiceShare,
} from "./telegram-export.ts";
import { TEST_DATABASE } from "./test-setup.ts";

const db = openTestDb(TEST_DATABASE);
afterAll(() => db.close());
beforeEach(() => db.reset());

const unix = (iso: string) => String(new Date(iso).getTime() / 1000);
// A made-up export in the shape Telegram Desktop writes (no real chat).
const exported = ChatExport.parse({
  name: "Завод",
  type: "private_supergroup",
  id: 1234567890,
  messages: [
    { id: 1, type: "service", date_unixtime: unix("2026-11-01T09:00:00Z"), action: "create_group" },
    {
      id: 2,
      type: "message",
      date_unixtime: unix("2026-11-01T10:00:00Z"),
      from: "Аня",
      from_id: "user11",
      text: "Берём у Сидорова?",
    },
    {
      id: 3,
      type: "message",
      date_unixtime: unix("2026-11-20T10:00:00Z"),
      from: "Петя",
      from_id: "user12",
      text: ["Да, ", { type: "bold", text: "берём" }],
      reply_to_message_id: 2,
    },
    {
      id: 4,
      type: "message",
      date_unixtime: unix("2026-11-20T10:05:00Z"),
      from: "Петя",
      from_id: "user12",
      text: "",
      media_type: "voice_message",
    },
    {
      id: 5,
      type: "message",
      date_unixtime: unix("2026-11-20T10:06:00Z"),
      from: "Новости",
      from_id: "channel77",
      text: "Анонс",
    },
  ],
});

describe("a Telegram Desktop export", () => {
  it("reads the talk: plain text from formatted parts, no service messages", () => {
    const messages = talk(exported);
    expect(messages.map((m) => [m.id, plainText(m.text)])).toEqual([
      [2, "Берём у Сидорова?"],
      [3, "Да, берём"],
      [4, ""],
      [5, "Анонс"],
    ]);
    expect(botApiChatId(exported)).toBe(-1001234567890);
    expect(lastDays(messages, 14).map((m) => m.id)).toEqual([3, 4, 5]);
    expect(voiceShare(messages)).toBe(0.25);
  });

  it("replays into a sleeping group through the ingestion code", async () => {
    const messages = talk(exported);
    const addedAt = sentAt(messages[0] as (typeof messages)[number]);
    for (const u of toUpdates(exported, messages, addedAt))
      await ingestUpdate(db.system, u, addedAt);
    const rows = await db.sql`select msg_id::int, text, tg_user_id::int, sender_chat_title,
      reply_to_msg_id::int from messages order by msg_id`;
    expect(rows).toEqual([
      {
        msg_id: 2,
        text: "Берём у Сидорова?",
        tg_user_id: 11,
        sender_chat_title: null,
        reply_to_msg_id: null,
      },
      { msg_id: 3, text: "Да, берём", tg_user_id: 12, sender_chat_title: null, reply_to_msg_id: 2 },
      {
        msg_id: 5,
        text: "Анонс",
        tg_user_id: null,
        sender_chat_title: "Новости",
        reply_to_msg_id: null,
      },
    ]);
    // Added at its first message, more than 14 days ago: the labeling timer leaves it alone.
    expect(await db.labeling.claimNextWindow(new Date("2026-12-21T10:00:00Z"))).toBeUndefined();
  });

  it("estimates the price per model from OpenRouter's prices", () => {
    const prices = new Map([["a/cheap", { prompt: 1e-7, completion: 5e-7 }]]);
    const est = estimate(talk(exported), ["a/cheap", "b/missing"], prices);
    expect(est).toMatchObject({ messages: 3, windows: 1, outputTokens: 3000 });
    expect(est.perModel[0]?.usd).toBeCloseTo(est.inputTokens * 1e-7 + 3000 * 5e-7);
    expect(est.perModel[1]?.usd).toBeNull();
  });

  it("picks each model's lowest reasoning effort, never none where reasoning is mandatory", () => {
    const m = parsePrices({
      data: [
        {
          id: "a/optional",
          pricing: {},
          reasoning: { mandatory: false, supported_efforts: ["high", "low", "none"] },
        },
        {
          id: "b/mandatory",
          pricing: {},
          reasoning: { mandatory: true, supported_efforts: ["max", "high", "low"] },
        },
        { id: "c/plain", pricing: {} },
      ],
    });
    expect(m.get("a/optional")?.reasoning).toBe("none");
    expect(m.get("b/mandatory")?.reasoning).toBe("low");
    expect(m.get("c/plain")?.reasoning).toBeUndefined();
  });

  it("renders compare.html with the chat's text escaped", () => {
    const html = renderCompare({
      chat: "Завод",
      from: new Date("2026-11-20T00:00:00Z"),
      to: new Date("2026-11-21T00:00:00Z"),
      messages: 1,
      voiceShare: 0.25,
      promptVersion: "labeling-1",
      runs: [
        {
          model: "a/cheap",
          seconds: 3,
          report: {
            windows: { done: 1, failed: 0, errors: [] },
            usage: { calls: 1, inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0.0001 },
            topics: [
              {
                id: 1,
                title: "Поставка",
                summary: "решили",
                section: "Поставки",
                entities: [],
                messages: [],
              },
            ],
            cards: [
              {
                topicId: 1,
                type: "decision",
                summary: "<script>alert(1)</script>",
                due: null,
                sharpness: null,
                taskStatus: null,
                replaced: false,
                quotes: [],
              },
            ],
          },
        },
      ],
    });
    expect(html).toContain("a/cheap");
    expect(html).toContain("Голосовых и видео-кружков: 25%");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
});

describe("readExport", () => {
  it("says an HTML export is not the JSON one", () => {
    const dir = mkdtempSync(join(tmpdir(), "export-"));
    writeFileSync(join(dir, "messages.html"), "<html></html>");
    expect(() => readExport(dir)).toThrow(/HTML export.*Machine-readable JSON/);
    expect(() => readExport(join(dir, "none"))).toThrow(/No folder/);
  });
});
