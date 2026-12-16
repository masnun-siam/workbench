import { afterEach, describe, expect, it } from "vitest";
import { formatDuration, formatFullTime, formatLongDate, formatNumber, formatTime, shortPath } from "./format";

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = ORIGINAL_TZ;
});

/** A local wall-clock time in the current TZ. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);

describe.each(["Asia/Dhaka", "America/New_York", "UTC"])("formatTime in %s", (tz) => {
  // Set before each case: Node re-reads TZ when process.env.TZ is assigned.
  const withTz = () => {
    process.env.TZ = tz;
  };

  it("past times", () => {
    withTz();
    const now = at(2026, 12, 13, 20, 0);
    expect(formatTime(at(2026, 12, 13, 19, 59, 30), now)).toBe("just now");
    expect(formatTime(at(2026, 12, 13, 19, 55), now)).toBe("5m ago");
    expect(formatTime(at(2026, 12, 13, 17, 0), now)).toBe("3h ago");
    expect(formatTime(at(2026, 12, 12, 18, 29), now)).toBe("Yesterday 18:29");
    expect(formatTime(at(2026, 12, 11, 9, 0), now)).toBe("2 days ago");
    expect(formatTime(at(2026, 12, 7, 23, 59), now)).toBe("6 days ago");
    expect(formatTime(at(2026, 12, 6, 18, 29), now)).toBe("6 Dec 18:29");
    expect(formatTime(at(2026, 11, 13, 18, 29), now)).toBe("13 Nov 18:29");
  });

  it("day boundaries use the local calendar day, not 24-hour spans", () => {
    withTz();
    const now = at(2026, 12, 13, 0, 30);
    expect(formatTime(at(2026, 12, 13, 0, 10), now)).toBe("20m ago");
    expect(formatTime(at(2026, 12, 12, 22, 0), now)).toBe("Yesterday 22:00");
    expect(formatTime(at(2026, 12, 11, 23, 59), now)).toBe("2 days ago");
  });

  it("future times mirror the past", () => {
    withTz();
    const now = at(2026, 12, 13, 8, 0);
    expect(formatTime(at(2026, 12, 13, 8, 0, 20), now)).toBe("just now");
    expect(formatTime(at(2026, 12, 13, 8, 5), now)).toBe("in 5m");
    expect(formatTime(at(2026, 12, 13, 11, 0), now)).toBe("in 3h");
    expect(formatTime(at(2026, 12, 14, 9, 0), now)).toBe("Tomorrow 09:00");
    expect(formatTime(at(2026, 12, 16, 9, 0), now)).toBe("in 3 days");
  });

  it("adds the year when it is not the current year; 24-hour clock, no AM/PM", () => {
    withTz();
    expect(formatTime(at(2026, 12, 13, 18, 29), at(2027, 1, 2, 12, 0))).toBe("13 Dec 2026 18:29");
    expect(formatTime(at(2025, 12, 31, 23, 59), at(2026, 12, 13, 12, 0))).toBe("31 Dec 2025 23:59");
    expect(formatTime(at(2026, 10, 1, 21, 5), at(2026, 12, 13))).toBe("1 Oct 21:05");
    expect(formatTime(at(2026, 10, 1, 21, 5), at(2026, 12, 13))).not.toMatch(/AM|PM/i);
  });
});

describe("formatFullTime", () => {
  it('gives "13 Dec 2026, 18:29:07 (Asia/Dhaka)" under TZ=Asia/Dhaka', () => {
    process.env.TZ = "Asia/Dhaka";
    expect(formatFullTime(new Date(2026, 11, 13, 18, 29, 7))).toBe("13 Dec 2026, 18:29:07 (Asia/Dhaka)");
    expect(formatFullTime("2026-12-13T12:29:07Z")).toBe("13 Dec 2026, 18:29:07 (Asia/Dhaka)");
  });
});

describe("formatDuration", () => {
  it.each([
    [7 * 86_400_000, "7 days"],
    [86_400_000 + 5 * 3_600_000, "1 day"],
    [90 * 60_000, "1h 30m"],
    [2 * 3_600_000, "2h"],
    [12 * 60_000 + 5_000, "12m"],
    [45_000, "45s"],
    [0, "0s"],
    [-1, "—"],
    [Number.NaN, "—"],
    [Number.POSITIVE_INFINITY, "—"],
  ])("%s ms → %s", (ms, want) => {
    expect(formatDuration(ms)).toBe(want);
  });
});

describe("formatLongDate", () => {
  it('gives "13 December 2026" in the local time zone, "—" when invalid', () => {
    process.env.TZ = "Asia/Dhaka";
    expect(formatLongDate(new Date(2026, 11, 13, 23, 59))).toBe("13 December 2026");
    expect(formatLongDate("2026-12-13T20:00:00Z")).toBe("14 December 2026");
    expect(formatLongDate("not a date")).toBe("—");
  });
});

describe("formatNumber", () => {
  it("groups digits", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(Number.NaN)).toBe("—");
  });
});

describe("invalid input", () => {
  it.each([null, undefined, "", "garbage", Number.NaN, new Date("x")])("%s renders — and never throws", (v) => {
    expect(formatTime(v as never, new Date(2026, 11, 13))).toBe("—");
    expect(formatFullTime(v as never)).toBe("—");
    expect(formatLongDate(v as never)).toBe("—");
  });
});

describe("shortPath", () => {
  it("keeps short paths and swaps the home folder for ~", () => {
    expect(shortPath("/Users/sam/work")).toBe("~/work");
    expect(shortPath("/home/sam")).toBe("~");
    expect(shortPath("/opt/app")).toBe("/opt/app");
  });
  it("keeps only the last two folders of a long path", () => {
    expect(shortPath("/Users/sam/Documents/Projects/BluBird/api")).toBe("…/BluBird/api");
  });
  it("shows a dash for no path", () => {
    expect(shortPath(null)).toBe("—");
  });
});
