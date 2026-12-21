import type { SkillSummary } from "../types";

export interface PagePromptContext {
  kind: "pr" | "note" | "run";
  label: string;
  contextLine: string;
}

export interface QuickPromptDraft {
  prompt: string;
  skill: SkillSummary | null;
  homeDir: boolean;
  /** Undefined means follow the global project; string/null is a one-off override. */
  projectIdOverride?: string | null;
  attachContext?: boolean;
}

export interface RecentPromptRecord {
  id: string;
  prompt: string;
  skill: SkillSummary | null;
  label: string;
  projectId: string | null;
  homeDir: boolean;
  createdAt: number;
}

const DRAFT_KEY = "wb.quickprompt.draft";
const RECENT_KEY = "wb.quickprompt.recent";
const MAX_RECENT = 5;
const OPEN_EVENT = "workbench:open-quick-prompt";

export function loadQuickPromptDraft(): QuickPromptDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<QuickPromptDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    const prompt = typeof parsed.prompt === "string" ? parsed.prompt : "";
    const skill = parsed.skill && typeof parsed.skill.id === "string" ? parsed.skill : null;
    if (!prompt.trim() && !skill) return null;
    return {
      prompt,
      skill,
      homeDir: Boolean(parsed.homeDir),
      projectIdOverride: parsed.projectIdOverride,
      attachContext: Boolean(parsed.attachContext),
    };
  } catch {
    return null;
  }
}

export function saveQuickPromptDraft(draft: QuickPromptDraft): void {
  try {
    if (!draft.prompt.trim() && !draft.skill) {
      localStorage.removeItem(DRAFT_KEY);
      return;
    }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // storage unavailable
  }
}

export function clearQuickPromptDraft(): void {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // storage unavailable
  }
}

export function loadRecentPrompts(): RecentPromptRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as RecentPromptRecord[])
      .filter((r) => r && typeof r.id === "string" && typeof r.label === "string")
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export function saveRecentPrompt(rec: Omit<RecentPromptRecord, "id" | "createdAt">): RecentPromptRecord[] {
  const key = `${rec.skill?.command ?? ""}::${rec.prompt.trim()}`;
  const entry: RecentPromptRecord = {
    ...rec,
    id: key,
    createdAt: Date.now(),
  };
  const next = [entry, ...loadRecentPrompts().filter((r) => r.id !== key)].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable
  }
  return next;
}

/**
 * Combines the user's prompt text with an optional page context header.
 * Kept separate from the `/skill` prefix so `composeSkillPrompt(skill, body)`
 * always keeps `/skill` at position 0.
 */
export function buildPromptBodyWithContext(
  prompt: string,
  context: PagePromptContext | null,
  attachContext: boolean,
): string {
  const trimmed = prompt.trim();
  if (!attachContext || !context) return trimmed;
  return trimmed ? `${context.contextLine}\n\n${trimmed}` : context.contextLine;
}

/** What the agent composer starts with when opened from elsewhere (a page action, a link). */
export interface QuickPromptOpenDetail {
  prompt?: string;
  skill?: SkillSummary | null;
  attachContext?: boolean;
  projectId?: string | null;
}

/** Opens the command palette in its agent composer. */
export function openQuickPrompt(detail?: QuickPromptOpenDetail): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail }));
}

export function onQuickPrompt(handler: (detail?: QuickPromptOpenDetail) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<QuickPromptOpenDetail | undefined>).detail);
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}
