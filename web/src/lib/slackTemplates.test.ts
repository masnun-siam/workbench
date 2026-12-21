import { describe, expect, it } from "vitest";
import {
  formatElapsedSince,
  formatFollowUpLabel,
  hasAnyRules,
  isTemplateFollowUp,
  isTemplateVisible,
  summarizeRules,
} from "./slackTemplates";
import type { SlackTemplate } from "../types";

const baseTpl: SlackTemplate = {
  id: "tpl-1",
  name: "Back to Desk",
  category: "custom",
  recipient_id: "C1",
  recipient_label: "#engineers",
  body_template: "Back to desk",
  sort_order: 1,
  updated_at: "2026-12-21T00:00:00Z",
};

describe("slackTemplates helpers", () => {
  it("treats templates without suggestion metadata as visible", () => {
    expect(isTemplateVisible(baseTpl)).toBe(true);
    expect(isTemplateFollowUp(baseTpl)).toBe(false);
  });

  it("formats follow-up elapsed time cleanly", () => {
    const start = Date.parse("2026-12-21T13:00:00Z");
    expect(formatElapsedSince("2026-12-21T13:00:00Z", start + 30_000)).toBe("just now");
    expect(formatElapsedSince("2026-12-21T13:00:00Z", start + 22 * 60_000)).toBe("22m");
    expect(formatElapsedSince("2026-12-21T13:00:00Z", start + 75 * 60_000)).toBe("1h 15m");

    const fu: SlackTemplate = {
      ...baseTpl,
      suggestion: {
        state: "follow_up",
        visible: true,
        sends_today: 0,
        triggered_by_name: "Prayer Break",
        triggered_at: "2026-12-21T13:00:00Z",
      },
    };
    expect(formatFollowUpLabel(fu, start + 22 * 60_000)).toBe("Away 22m · Prayer Break");
  });

  it("summarizes configured rules", () => {
    const names = new Map([
      ["gm", "Good Morning"],
      ["back", "Back to Desk"],
    ]);
    const rules = {
      days_of_week: ["fri"],
      time_windows: [{ start: "12:30", end: "15:00" }],
      max_per_day: 1,
      requires_template_ids: ["gm"],
      follow_up_template_id: "back",
    };
    expect(hasAnyRules(rules)).toBe(true);
    expect(hasAnyRules({})).toBe(false);
    expect(summarizeRules(rules, names)).toEqual([
      "Fri",
      "12:30–15:00",
      "Max 1/day",
      "After Good Morning",
      "→ Back to Desk",
    ]);
  });
});
