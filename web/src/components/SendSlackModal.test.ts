import { describe, expect, it } from "vitest";
import { toLocalInput, tomorrowNine } from "./SendSlackModal";

describe("send-later time helpers", () => {
  it("formats a datetime-local value in local time", () => {
    expect(toLocalInput(new Date(2026, 0, 5, 7, 3))).toBe("2026-01-05T07:03");
  });
  it("tomorrow 9:00 rolls over month ends", () => {
    const d = tomorrowNine(new Date(2026, 11, 31, 22, 15));
    expect(toLocalInput(d)).toBe("2027-01-01T09:00");
  });
});
