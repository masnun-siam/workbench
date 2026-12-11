import { api } from "../api";
import type { QuickNoteColor, QuickNoteContext } from "../types";

const CAPTURE_DRAFT_KEY = "wb.quick_note.capture_draft";
const OFFLINE_QUEUE_KEY = "wb.quick_note.offline_queue";

export interface CaptureDraft {
  title: string;
  body: string;
  tags: string[];
  color: QuickNoteColor;
  pinned: boolean;
}

export interface OfflineQueuedNote {
  localId: string;
  title: string;
  body: string;
  tags: string[];
  color: QuickNoteColor;
  pinned: boolean;
  context?: QuickNoteContext | null;
  queuedAt: string;
}

export interface OpenQuickCaptureDetail {
  title?: string;
  body?: string;
  tags?: string[];
  context?: QuickNoteContext | null;
}

const CAPTURE_EVENT = "workbench:open-quick-capture";
const FRONTDOOR_PROMPT_EVENT = "workbench:frontdoor-prompt";

export function openQuickCapture(detail?: OpenQuickCaptureDetail) {
  window.dispatchEvent(new CustomEvent(CAPTURE_EVENT, { detail }));
}

export function onQuickCapture(cb: (detail?: OpenQuickCaptureDetail) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<OpenQuickCaptureDetail | undefined>).detail);
  window.addEventListener(CAPTURE_EVENT, handler);
  return () => window.removeEventListener(CAPTURE_EVENT, handler);
}

let pendingFrontdoorPrompt: string | null = null;

export function sendToFrontdoorAI(prompt: string) {
  pendingFrontdoorPrompt = prompt;
  window.dispatchEvent(new CustomEvent(FRONTDOOR_PROMPT_EVENT, { detail: prompt }));
}

export function takeFrontdoorPrompt(): string | null {
  const p = pendingFrontdoorPrompt;
  pendingFrontdoorPrompt = null;
  return p;
}

export function onFrontdoorPrompt(cb: (prompt: string) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(FRONTDOOR_PROMPT_EVENT, handler);
  return () => window.removeEventListener(FRONTDOOR_PROMPT_EVENT, handler);
}

export function loadCaptureDraft(): CaptureDraft | null {
  try {
    const raw = localStorage.getItem(CAPTURE_DRAFT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CaptureDraft;
  } catch {
    return null;
  }
}

export function saveCaptureDraft(draft: CaptureDraft) {
  try {
    if (!draft.title.trim() && !draft.body.trim() && draft.tags.length === 0) {
      localStorage.removeItem(CAPTURE_DRAFT_KEY);
    } else {
      localStorage.setItem(CAPTURE_DRAFT_KEY, JSON.stringify(draft));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearCaptureDraft() {
  try {
    localStorage.removeItem(CAPTURE_DRAFT_KEY);
  } catch {
    // ignore
  }
}

export function getOfflineQueue(): OfflineQueuedNote[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedNote[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineNote(item: Omit<OfflineQueuedNote, "localId" | "queuedAt">): OfflineQueuedNote {
  const full: OfflineQueuedNote = {
    ...item,
    localId: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    queuedAt: new Date().toISOString(),
  };
  const next = [...getOfflineQueue(), full];
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return full;
}

export async function flushOfflineQueue(): Promise<number> {
  const queue = getOfflineQueue();
  if (queue.length === 0) return 0;
  const remaining: OfflineQueuedNote[] = [];
  let synced = 0;
  for (const item of queue) {
    try {
      await api.createQuickNote({
        title: item.title,
        body: item.body,
        tags: item.tags,
        color: item.color,
        pinned: item.pinned,
        context: item.context,
      });
      synced += 1;
    } catch {
      remaining.push(item);
    }
  }
  try {
    if (remaining.length === 0) {
      localStorage.removeItem(OFFLINE_QUEUE_KEY);
    } else {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
    }
  } catch {
    // ignore
  }
  return synced;
}

export function formatRelativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function countCheckboxes(body: string): { total: number; done: number } {
  let total = 0;
  let done = 0;
  let inFence = false;
  for (const line of body.split("\n")) {
    const t = line.trimStart();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^[-*]\s+\[\s\](\s|$)/.test(t)) {
      total += 1;
    } else if (/^[-*]\s+\[[xX]\](\s|$)/.test(t)) {
      total += 1;
      done += 1;
    }
  }
  return { total, done };
}

export const NOTE_COLOR_STYLES: Record<
  QuickNoteColor,
  { label: string; dot: string; border: string; ring: string }
> = {
  none: {
    label: "None",
    dot: "bg-zinc-600",
    border: "border-l-transparent",
    ring: "ring-zinc-600",
  },
  indigo: {
    label: "Indigo",
    dot: "bg-indigo-400",
    border: "border-l-indigo-400",
    ring: "ring-indigo-400",
  },
  amber: {
    label: "Amber",
    dot: "bg-amber-400",
    border: "border-l-amber-400",
    ring: "ring-amber-400",
  },
  emerald: {
    label: "Emerald",
    dot: "bg-emerald-400",
    border: "border-l-emerald-400",
    ring: "ring-emerald-400",
  },
  rose: {
    label: "Rose",
    dot: "bg-rose-400",
    border: "border-l-rose-400",
    ring: "ring-rose-400",
  },
};
