import { describe, expect, it } from "vitest";
import { minutesUntilTomorrowNine } from "./SlackSweepPane";

describe("minutesUntilTomorrowNine", () => {
  it("counts to 9:00 local time the next day", () => {
    const now = new Date(2026, 11, 15, 21, 30, 0);
    expect(minutesUntilTomorrowNine(now)).toBe(11 * 60 + 30);
  });
  it("from just after midnight still means the next calendar day", () => {
    const now = new Date(2026, 11, 15, 0, 30, 0);
    expect(minutesUntilTomorrowNine(now)).toBe(32 * 60 + 30);
  });
});
