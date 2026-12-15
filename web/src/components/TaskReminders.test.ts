import { describe, expect, it } from "vitest";
import { inRounded, nextReminderByTask, reminderWhen } from "./TaskReminders";
import type { TskReminder } from "../types";

describe("reminderWhen", () => {
  const now = new Date(2026, 11, 15, 14, 0);
  it("labels today, tomorrow and later days in local time", () => {
    expect(reminderWhen(new Date(2026, 11, 15, 18, 0).toISOString(), now)).toBe("Today 18:00");
    expect(reminderWhen(new Date(2026, 11, 16, 9, 5).toISOString(), now)).toBe("Tomorrow 09:05");
    expect(reminderWhen(new Date(2026, 11, 21, 9, 0).toISOString(), now)).toBe("Mon 21 Dec, 09:00");
  });
});

describe("inRounded", () => {
  it("rounds up to the next quarter hour", () => {
    const base = new Date(2026, 11, 15, 21, 31).getTime();
    const d = inRounded(3 * 60 * 60 * 1000, base);
    expect([d.getHours(), d.getMinutes()]).toEqual([0, 45]);
  });
});

describe("nextReminderByTask", () => {
  const r = (n: number, at: string, state: TskReminder["state"]): TskReminder => ({
    id: `${n}${at}`, task_id: "u", task_number: n, task_title: "", project: null, remind_at: at,
    note: "", created_at: at, state, snoozed_until: null,
  });
  it("prefers due over scheduled, then the soonest, and skips done", () => {
    const m = nextReminderByTask([
      r(1, "2026-12-16T00:00:00Z", "scheduled"),
      r(1, "2026-12-17T00:00:00Z", "due"),
      r(2, "2026-12-18T00:00:00Z", "scheduled"),
      r(2, "2026-12-17T00:00:00Z", "scheduled"),
      r(3, "2026-12-17T00:00:00Z", "done"),
    ]);
    expect(m.get(1)?.state).toBe("due");
    expect(m.get(2)?.remind_at).toBe("2026-12-17T00:00:00Z");
    expect(m.has(3)).toBe(false);
  });
});
