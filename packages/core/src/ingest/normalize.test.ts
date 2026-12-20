import { describe, expect, it } from "vitest";
import {
  botMembership,
  editedMessage,
  GROUP_ANONYMOUS_BOT,
  migration,
  TELEGRAM_SERVICE,
  textMessage,
} from "../testing/updates.ts";
import { normalize } from "./normalize.ts";

const at = new Date("2026-12-20T10:00:00Z");
const group = { id: -4001 };
const ann = { id: 11, first_name: "Аня" };
const bot = { id: 99 };

describe("normalize", () => {
  it("keeps the text of a group message with its author", () => {
    const d = normalize(textMessage({ chat: group, from: ann, msgId: 5, text: "Решили", at }));
    expect(d).toMatchObject({
      kind: "save",
      message: {
        chatId: -4001,
        msgId: 5,
        text: "Решили",
        sentAt: at,
        author: { kind: "user", user: { tgUserId: 11, firstName: "Аня" } },
      },
    });
  });

  it("keeps a caption, skips media without one", () => {
    const withCaption = textMessage({ chat: group, from: ann, msgId: 6, caption: "Схема", at });
    expect(normalize(withCaption)).toMatchObject({ kind: "save", message: { text: "Схема" } });
    const photoOnly = textMessage({ chat: group, from: ann, msgId: 7, at, extra: { photo: [] } });
    expect(normalize(photoOnly)).toMatchObject({ kind: "skip", reason: "no-text" });
  });

  it("skips private chats and channels", () => {
    for (const type of ["private", "channel"] as const) {
      const u = textMessage({ chat: { id: 11, type }, from: ann, msgId: 1, text: "привет", at });
      expect(normalize(u)).toMatchObject({ kind: "skip", reason: "not-a-group" });
    }
  });

  it("attributes an anonymous admin and a channel forward to the sender chat", () => {
    const anon = textMessage({
      chat: group,
      from: { id: GROUP_ANONYMOUS_BOT, is_bot: true },
      msgId: 8,
      text: "Объявление",
      at,
      extra: { sender_chat: { id: -4001, type: "group", title: "Группа" } },
    });
    expect(normalize(anon)).toMatchObject({
      kind: "save",
      message: { author: { kind: "chat", senderChatId: -4001, title: "Группа" } },
    });
    const forward = textMessage({
      chat: { id: -1009, type: "supergroup" },
      from: { id: TELEGRAM_SERVICE },
      msgId: 9,
      text: "Пост канала",
      at,
      extra: {
        sender_chat: { id: -1007, type: "channel", title: "Канал" },
        is_automatic_forward: true,
      },
    });
    expect(normalize(forward)).toMatchObject({
      kind: "save",
      message: { isAutomaticForward: true, author: { kind: "chat", senderChatId: -1007 } },
    });
  });

  it("reads an edit with its edit time", () => {
    const editedAt = new Date("2026-12-20T10:05:00Z");
    const u = editedMessage({ chat: group, from: ann, msgId: 5, text: "Отменили", at, editedAt });
    expect(normalize(u)).toMatchObject({ kind: "edit", message: { text: "Отменили", editedAt } });
  });

  it("reads the migration from either service message", () => {
    const m = migration({ fromChatId: -4001, toChatId: -1004001, by: ann, at });
    const expected = { kind: "migrate", fromChatId: -4001, toChatId: -1004001 };
    expect(normalize(m.inOldGroup)).toEqual(expected);
    expect(normalize(m.inSupergroup)).toEqual(expected);
  });

  it("treats membership as transitions, not as the current status", () => {
    const added = botMembership({ chat: group, by: ann, bot, from: "left", to: "member", at });
    expect(normalize(added)).toMatchObject({ kind: "joined", addedBy: { tgUserId: 11 } });
    const promoted = botMembership({
      chat: group,
      by: ann,
      bot,
      from: "member",
      to: "administrator",
      at,
    });
    expect(normalize(promoted)).toMatchObject({ kind: "skip", reason: "membership-unchanged" });
    const kicked = botMembership({ chat: group, by: ann, bot, from: "member", to: "kicked", at });
    expect(normalize(kicked)).toEqual({ kind: "left", chatId: -4001, at });
  });

  it("skips what it cannot parse instead of throwing", () => {
    expect(normalize({ update_id: 3, message: { chat: "oops" } })).toEqual({
      kind: "skip",
      reason: "unparsable",
      updateId: 3,
      chatId: null,
    });
    expect(normalize(null)).toMatchObject({ kind: "skip", reason: "unparsable", updateId: null });
  });
});
