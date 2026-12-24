import { describe, expect, it } from "vitest";
import { KEEP_MESSAGES_MONTHS, retentionCutoff } from "../ingest/lifecycle.ts";
import { isOverLabelingLimit, LABELED_PER_GROUP, labelingIsBehind } from "./limit.ts";

const now = new Date("2026-12-24T12:00:00Z");
const minutes = (n: number) => new Date(now.getTime() - n * 60_000);

describe("the labeling limit and lag", () => {
  it("stops at 20 000 labeled messages a month (D7)", () => {
    expect(isOverLabelingLimit(LABELED_PER_GROUP - 1)).toBe(false);
    expect(isOverLabelingLimit(LABELED_PER_GROUP)).toBe(true);
  });

  it("is behind only when something has waited more than an hour (test 21)", () => {
    expect(labelingIsBehind(undefined, now)).toBe(false);
    expect(labelingIsBehind(minutes(60), now)).toBe(false);
    expect(labelingIsBehind(minutes(61), now)).toBe(true);
  });
});

describe("retention", () => {
  it("keeps messages for 12 calendar months (D8)", () => {
    expect(KEEP_MESSAGES_MONTHS).toBe(12);
    expect(retentionCutoff(now).toISOString()).toBe("2025-12-24T12:00:00.000Z");
  });
});
