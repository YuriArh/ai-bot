import { describe, expect, it } from "vitest";
import { questionOf } from "./questions.ts";

describe("what is addressed to the bot", () => {
  const bot = "dev_bot";
  it("takes a mention or a reply to the bot as a question, without the mention", () => {
    expect(questionOf({ text: "@dev_bot что решили?", replyToBot: false }, bot)).toBe(
      "что решили?",
    );
    expect(questionOf({ text: "а ты @Dev_Bot знаешь?", replyToBot: false }, bot)).toBe(
      "а ты знаешь?",
    );
    expect(questionOf({ text: "а почему?", replyToBot: true }, bot)).toBe("а почему?");
  });

  it("ignores other messages, other bots, an empty mention and commands (D57)", () => {
    expect(questionOf({ text: "что решили?", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "@dev_bot_2 что?", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "@dev_bot", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "/решения", replyToBot: false }, bot)).toBeUndefined();
    expect(questionOf({ text: "/решения@dev_bot", replyToBot: false }, bot)).toBeUndefined();
  });
});
