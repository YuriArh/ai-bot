import { describe, expect, it } from "vitest";
import { decideJoin, editIsTracked, expiryCutoff, isExpired } from "./lifecycle.ts";

const removedAt = new Date("2026-12-01T00:00:00Z");
const days = (n: number) => new Date(removedAt.getTime() + n * 24 * 60 * 60 * 1000);
const removed = { status: "removed" as const, removedAt };

describe("group lifecycle", () => {
  it("expires a removed group after exactly 7 days", () => {
    expect(isExpired(removed, days(6.99))).toBe(false);
    expect(isExpired(removed, days(7))).toBe(true);
    expect(isExpired({ status: "active" }, days(30))).toBe(false);
    expect(expiryCutoff(days(7))).toEqual(removedAt);
  });

  it("restores a group returned within 7 days and replaces an expired one", () => {
    expect(decideJoin(removed, days(3))).toBe("restore");
    expect(decideJoin(removed, days(7 + 1 / 48))).toBe("replace-expired");
    expect(decideJoin({ status: "active" }, days(1))).toBe("keep-active");
  });

  it("tracks edits only of messages sent after the bot joined", () => {
    expect(editIsTracked(days(1), days(2))).toBe(false);
    expect(editIsTracked(days(2), days(2))).toBe(true);
  });
});
