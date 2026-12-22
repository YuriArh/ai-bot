import { z } from "zod";
import { CARD_TYPES } from "./window.ts";

// The answer the labeling model must return. Every field is required and nullable where it may be
// absent: strict JSON schema output (OpenRouter `strict: true`) accepts no optional fields.
// Keys refer to what the model was shown: message numbers, people ("p1"), open topics ("t1"),
// their cards ("c1"); new topics get keys the model makes up ("new1"). Lengths are cut by the check
// (`TEXT_LIMITS`), not refused here.

// No length limit: a key the model mistypes (a topic's title instead of "t1") is not a key the
// check knows, and only what refers to it is dropped.
const Key = z.string().min(1);

export const LabelingAnswer = z.object({
  topics: z.array(
    z.object({
      key: Key.describe('An open topic\'s key ("t1") to continue it, or a new key ("new1")'),
      title: z.string().min(1),
      summary: z.string().min(1),
      entities: z.array(z.string().min(1)),
      section: z.string().min(1),
      messages: z.array(z.number().int()).describe("Numbers of this window's new messages"),
    }),
  ),
  cards: z.array(
    z.object({
      type: z.enum(CARD_TYPES),
      topic: Key,
      summary: z.string().min(1),
      people: z.array(Key),
      messages: z.array(z.number().int()).min(1),
      due: z.string().nullable().describe("Task deadline as YYYY-MM-DD, if one was named"),
      sharpness: z
        .number()
        .int()
        .min(1)
        .max(3)
        .nullable()
        .describe("Disputes only: 1 calm, 3 sharp"),
    }),
  ),
  updates: z.array(
    z.object({
      card: Key.describe('Key of an existing card ("c1")'),
      action: z.enum(["close", "replace"]),
      replacement: z
        .number()
        .int()
        .nullable()
        .describe("For replace: index in `cards` of the card that replaces it"),
    }),
  ),
});
export type LabelingAnswer = z.infer<typeof LabelingAnswer>;
