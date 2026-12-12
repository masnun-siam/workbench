import { useSyncExternalStore } from "react";
import type { ActiveAudioSession } from "./dictationAudio";

export type DictationPhase = "idle" | "connecting" | "recording" | "transcribing";

export interface DictationSnapshot {
  activeId: string | null;
  phase: DictationPhase;
  mode: "streaming" | "batch";
  interimText: string;
  elapsedSec: number;
  error: string | null;
  errorTargetId: string | null;
}

const INITIAL_SNAPSHOT: DictationSnapshot = {
  activeId: null,
  phase: "idle",
  mode: "streaming",
  interimText: "",
  elapsedSec: 0,
  error: null,
  errorTargetId: null,
};

class DictationManager {
  private snap: DictationSnapshot = INITIAL_SNAPSHOT;
  private listeners = new Set<() => void>();
  private session: ActiveAudioSession | null = null;
  private timerHandle: number | null = null;
  private errorClearHandle: number | null = null;
  private onFinalCallback: ((text: string) => void) | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snap;

  private emit(patch: Partial<DictationSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }

  private clearTimer() {
    if (this.timerHandle !== null) {
      window.clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  showNotice(targetId: string, message: string, durationMs = 6000) {
    if (this.errorClearHandle !== null) {
      window.clearTimeout(this.errorClearHandle);
      this.errorClearHandle = null;
    }
    this.emit({ error: message, errorTargetId: targetId });
    if (durationMs > 0) {
      this.errorClearHandle = window.setTimeout(() => {
        if (this.snap.errorTargetId === targetId && this.snap.error === message) {
          this.emit({ error: null, errorTargetId: null });
        }
      }, durationMs);
    }
  }

  clearError(targetId?: string) {
    if (!targetId || this.snap.errorTargetId === targetId) {
      this.emit({ error: null, errorTargetId: null });
    }
  }

  async start(id: string, onFinal: (text: string) => void) {
    // Enforce single active session: finalize any previously active session first.
    if (this.snap.activeId && this.snap.activeId !== id) {
      this.stop();
    } else if (this.snap.activeId === id && this.snap.phase !== "idle") {
      this.stop();
      return;
    }

    this.onFinalCallback = onFinal;
    this.clearTimer();
    this.emit({
      activeId: id,
      phase: "connecting",
      mode: "streaming",
      interimText: "",
      elapsedSec: 0,
      error: null,
      errorTargetId: null,
    });

    try {
      // Lazy-load WebAudio/AudioWorklet capture module to keep initial bundle lean.
      const { startDictationAudioSession } = await import("./dictationAudio");
      if (this.snap.activeId !== id) return;

      const session = await startDictationAudioSession({
        onReady: ({ mode }) => {
          if (this.snap.activeId !== id) return;
          const startedAt = Date.now();
          this.clearTimer();
          this.timerHandle = window.setInterval(() => {
            if (this.snap.activeId !== id) return;
            this.emit({ elapsedSec: Math.floor((Date.now() - startedAt) / 1000) });
          }, 500);
          this.emit({ phase: "recording", mode, elapsedSec: 0 });
        },
        onInterim: (text) => {
          if (this.snap.activeId !== id) return;
          this.emit({ interimText: text });
        },
        onFinal: (text) => {
          if (this.snap.activeId !== id) return;
          this.emit({ interimText: "" });
          this.onFinalCallback?.(text);
        },
        onError: (message) => {
          if (this.snap.activeId !== id) return;
          this.clearTimer();
          this.session = null;
          this.onFinalCallback = null;
          this.emit({
            activeId: null,
            phase: "idle",
            interimText: "",
            elapsedSec: 0,
          });
          this.showNotice(id, message, 8000);
        },
        onDone: () => {
          if (this.snap.activeId !== id) return;
          this.clearTimer();
          this.session = null;
          this.onFinalCallback = null;
          this.emit({
            activeId: null,
            phase: "idle",
            interimText: "",
            elapsedSec: 0,
          });
        },
      });

      if (this.snap.activeId !== id) {
        session.cancel();
        return;
      }
      this.session = session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start dictation";
      this.clearTimer();
      this.session = null;
      this.onFinalCallback = null;
      this.emit({
        activeId: null,
        phase: "idle",
        interimText: "",
        elapsedSec: 0,
      });
      this.showNotice(id, msg, 8000);
    }
  }

  stop(id?: string) {
    if (id && this.snap.activeId !== id) return;
    if (!this.session) {
      this.clearTimer();
      this.emit({ activeId: null, phase: "idle", interimText: "", elapsedSec: 0 });
      return;
    }
    this.clearTimer();
    if (this.snap.mode === "batch") {
      this.emit({ phase: "transcribing", interimText: "" });
    } else {
      this.emit({ phase: "transcribing" });
    }
    this.session.stop();
  }

  cancel(id?: string) {
    if (id && this.snap.activeId !== id) return;
    this.clearTimer();
    const s = this.session;
    this.session = null;
    this.onFinalCallback = null;
    this.emit({ activeId: null, phase: "idle", interimText: "", elapsedSec: 0 });
    s?.cancel();
  }
}

export const dictationManager = new DictationManager();

export function useDictationSnapshot(): DictationSnapshot {
  return useSyncExternalStore(
    dictationManager.subscribe,
    dictationManager.getSnapshot
  );
}

/**
 * Insert dictated text at the element's current cursor position (or append with a
 * smart space if unfocused / non-empty), returning the updated string and next cursor offset.
 */
export function insertDictatedText(
  currentValue: string,
  snippet: string,
  el?: HTMLTextAreaElement | HTMLInputElement | null
): { nextValue: string; nextCursor: number } {
  const clean = snippet.trim();
  if (!clean) {
    return { nextValue: currentValue, nextCursor: currentValue.length };
  }

  const isFocused = el && document.activeElement === el;
  const start =
    isFocused && typeof el.selectionStart === "number"
      ? el.selectionStart
      : currentValue.length;
  const end =
    isFocused && typeof el.selectionEnd === "number"
      ? el.selectionEnd
      : currentValue.length;

  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);

  const needsLeadingSpace =
    before.length > 0 && !/[\s(\[{'"`]$/.test(before);
  const needsTrailingSpace =
    after.length > 0 && !/^[\s.,!?;:)\]}'"`]/.test(after);

  const inserted = `${needsLeadingSpace ? " " : ""}${clean}${needsTrailingSpace ? " " : ""}`;
  const nextValue = `${before}${inserted}${after}`;
  const nextCursor = before.length + inserted.length;
  return { nextValue, nextCursor };
}

export function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}
