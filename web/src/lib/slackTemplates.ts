import type { SlackTemplate, SlackTemplateRules } from "../types";

export const WEEKDAY_OPTIONS = [
  { key: "sun", label: "Sun" },
  { key: "mon", label: "Mon" },
  { key: "tue", label: "Tue" },
  { key: "wed", label: "Wed" },
  { key: "thu", label: "Thu" },
  { key: "fri", label: "Fri" },
  { key: "sat", label: "Sat" },
] as const;

export function isTemplateVisible(tpl: SlackTemplate): boolean {
  return tpl.suggestion ? tpl.suggestion.visible : true;
}

export function isTemplateFollowUp(tpl: SlackTemplate): boolean {
  return tpl.suggestion?.state === "follow_up";
}

export function formatElapsedSince(iso: string | null | undefined, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const diffMin = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function formatFollowUpLabel(tpl: SlackTemplate, nowMs = Date.now()): string | null {
  if (!isTemplateFollowUp(tpl)) return null;
  const src = tpl.suggestion?.triggered_by_name;
  const elapsed = formatElapsedSince(tpl.suggestion?.triggered_at, nowMs);
  if (elapsed && src) return `Away ${elapsed} · ${src}`;
  if (src) return `Follow-up · ${src}`;
  return "Follow-up";
}

export function hasAnyRules(rules: SlackTemplateRules | null | undefined): boolean {
  if (!rules) return false;
  return Boolean(
    rules.follow_up_only ||
      (rules.time_windows && rules.time_windows.length > 0) ||
      (rules.days_of_week && rules.days_of_week.length > 0) ||
      (rules.max_per_day != null && rules.max_per_day > 0) ||
      (rules.requires_template_ids && rules.requires_template_ids.length > 0) ||
      (rules.hide_after_template_ids && rules.hide_after_template_ids.length > 0) ||
      Boolean(rules.follow_up_template_id?.trim())
  );
}

export function summarizeRules(
  rules: SlackTemplateRules | null | undefined,
  nameById: Map<string, string>
): string[] {
  if (!rules) return [];
  const tags: string[] = [];
  if (rules.follow_up_only) {
    tags.push("Follow-up only");
  }
  if (rules.days_of_week && rules.days_of_week.length > 0) {
    const labels = WEEKDAY_OPTIONS.filter((d) => rules.days_of_week!.includes(d.key)).map((d) => d.label);
    if (labels.length > 0) tags.push(labels.join(", "));
  }
  if (rules.time_windows && rules.time_windows.length > 0) {
    tags.push(rules.time_windows.map((w) => `${w.start}–${w.end}`).join(", "));
  }
  if (rules.max_per_day != null && rules.max_per_day > 0) {
    tags.push(`Max ${rules.max_per_day}/day`);
  }
  if (rules.requires_template_ids && rules.requires_template_ids.length > 0) {
    const names = rules.requires_template_ids.map((id) => nameById.get(id) || id);
    tags.push(`After ${names.join(", ")}`);
  }
  if (rules.hide_after_template_ids && rules.hide_after_template_ids.length > 0) {
    const names = rules.hide_after_template_ids.map((id) => nameById.get(id) || id);
    tags.push(`Hide after ${names.join(", ")}`);
  }
  if (rules.follow_up_template_id?.trim()) {
    const target = nameById.get(rules.follow_up_template_id) || rules.follow_up_template_id;
    tags.push(`→ ${target}`);
  }
  return tags;
}
