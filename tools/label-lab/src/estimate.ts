import { LABELING_INSTRUCTIONS, MESSAGE_CHARS, WINDOW_NEW } from "@ai-chat/domain";
import { type ExportMessage, plainText } from "./telegram-export.ts";

// A price estimate before anything is sent: one call per window, prices from OpenRouter's public
// model list. Russian text runs about 3 characters a token; the window's memory (open topics,
// cards, 8 context messages) adds about 4 000 characters; an answer is at most ~3 000 tokens.

const CHARS_PER_TOKEN = 3;
const MEMORY_CHARS = 4_000;
const LINE_CHARS = 40;
const ANSWER_TOKENS = 3_000;

export type Price = { prompt: number; completion: number };

export type Estimate = {
  messages: number;
  windows: number;
  inputTokens: number;
  outputTokens: number;
  perModel: { model: string; usd: number | null }[];
};

export function estimate(
  messages: ExportMessage[],
  models: string[],
  prices: Map<string, Price>,
): Estimate {
  const texts = messages.map((m) => plainText(m.text)).filter((t) => t !== "");
  const windows = Math.ceil(texts.length / WINDOW_NEW);
  const messageChars = texts.reduce(
    (sum, t) => sum + Math.min(t.length, MESSAGE_CHARS) + LINE_CHARS,
    0,
  );
  const inputChars = windows * (LABELING_INSTRUCTIONS.length + MEMORY_CHARS) + messageChars;
  const inputTokens = Math.ceil(inputChars / CHARS_PER_TOKEN);
  const outputTokens = windows * ANSWER_TOKENS;
  return {
    messages: texts.length,
    windows,
    inputTokens,
    outputTokens,
    perModel: models.map((model) => {
      const p = prices.get(model);
      return {
        model,
        usd: p ? inputTokens * p.prompt + outputTokens * p.completion : null,
      };
    }),
  };
}

/** Prices per token from OpenRouter's public model list (no key, nothing of ours is sent). */
export function parsePrices(list: unknown): Map<string, Price> {
  const rows = (list as { data?: { id: string; pricing?: Record<string, string> }[] }).data ?? [];
  return new Map(
    rows.map((r) => [
      r.id,
      {
        prompt: Number(r.pricing?.prompt ?? Number.NaN),
        completion: Number(r.pricing?.completion ?? Number.NaN),
      },
    ]),
  );
}
