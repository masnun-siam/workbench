import { useSyncExternalStore } from "react";
import { api } from "../api";
import type { DictationMode, DictationProviderId } from "../types";
import type { ActiveAudioSession } from "./dictationAudio";

export type DictationPhase = "idle" | "connecting" | "recording" | "transcribing";

export interface DictationSnapshot {
  activeId: string | null;
  phase: DictationPhase;
  mode: DictationMode;
  interimText: string;
  elapsedSec: number;
  error: string | null;
  errorTargetId: string | null;
  retryableTargetId: string | null;
}

const INITIAL_SNAPSHOT: DictationSnapshot = {
  activeId: null,
  phase: "idle",
  mode: "streaming",
  interimText: "",
  elapsedSec: 0,
  error: null,
  errorTargetId: null,
  retryableTargetId: null,
};

interface FailedBatchAudio {
  targetId: string;
  wav: ArrayBuffer;
  onFinal: (text: string) => void;
}

class DictationManager {
  private snap: DictationSnapshot = INITIAL_SNAPSHOT;
  private listeners = new Set<() => void>();
  private session: ActiveAudioSession | null = null;
  private timerHandle: number | null = null;
  private errorClearHandle: number | null = null;
  private onFinalCallback: ((text: string) => void) | null = null;
  private cachedMode: DictationMode | null = null;
  private cachedProvider: DictationProviderId | null = null;
  /** Local provider: lease opened when recording starts so the model loads while the user speaks. */
  private localSession: Promise<string | null> | null = null;
  private failedAudio: FailedBatchAudio | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snap;

  setCachedMode(mode: DictationMode, provider?: DictationProviderId) {
    this.cachedMode = mode;
    if (provider) this.cachedProvider = provider;
  }

  /** Start loading the local model in parallel with recording. Failures surface at transcribe time. */
  private warmLocalModel() {
    this.localSession = api
      .warmLocalDictation()
      .then((r) => r.session_id)
      .catch(() => null);
  }

  /** Give the local model lease back (cancel / failure). Harmless if the upload already consumed it. */
  private releaseLocalModel() {
    const pending = this.localSession;
    this.localSession = null;
    if (!pending) return;
    void pending.then((sid) => {
      if (sid) void api.releaseLocalDictation(sid).catch(() => {});
    });
  }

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

  private clearFailedAudio(targetId?: string) {
    if (!targetId || this.failedAudio?.targetId === targetId) {
      this.failedAudio = null;
      if (this.snap.retryableTargetId) {
        this.emit({ retryableTargetId: null });
      }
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
      if (this.errorClearHandle !== null) {
        window.clearTimeout(this.errorClearHandle);
        this.errorClearHandle = null;
      }
      this.failedAudio = null;
      this.emit({ error: null, errorTargetId: null, retryableTargetId: null });
    }
  }

  async start(id: string, onFinal: (text: string) => void, preferredMode?: DictationMode) {
    // Enforce single active session: finalize any previously active session first.
    if (this.snap.activeId && this.snap.activeId !== id) {
      this.stop();
    } else if (this.snap.activeId === id && this.snap.phase !== "idle") {
      this.stop();
      return;
    }

    this.failedAudio = null;
    this.releaseLocalModel();
    this.onFinalCallback = onFinal;
    this.clearTimer();
    const initialMode: DictationMode = preferredMode ?? this.cachedMode ?? "streaming";
    this.emit({
      activeId: id,
      phase: "connecting",
      mode: initialMode,
      interimText: "",
      elapsedSec: 0,
      error: null,
      errorTargetId: null,
      retryableTargetId: null,
    });

    try {
      let mode: DictationMode | null = preferredMode ?? this.cachedMode;
      if (!mode) {
        const status = await api.getDictationStatus();
        if (this.snap.activeId !== id) return;
        this.cachedMode = status.mode;
        this.cachedProvider = status.provider;
        if (!status.configured) {
          this.onFinalCallback = null;
          this.emit({ activeId: null, phase: "idle", interimText: "", elapsedSec: 0 });
          this.showNotice(
            id,
            status.provider === "local"
              ? "Local model not downloaded. Download it in Settings or switch to Deepgram."
              : "Voice dictation is not configured yet. Add an API key in Settings.",
            7000
          );
          return;
        }
        mode = status.mode;
      }

      if (mode === "batch" && this.cachedProvider === "local") {
        this.warmLocalModel();
      }

      // Lazy-load WebAudio/AudioWorklet capture module to keep initial bundle lean.
      const { startDictationAudioSession, startDictationBatchSession } = await import(
        "./dictationAudio"
      );
      if (this.snap.activeId !== id) return;

      const callbacks = {
        onReady: ({ mode: resolvedMode }: { mode: DictationMode; provider: string; model: string }) => {
          if (this.snap.activeId !== id) return;
          const startedAt = Date.now();
          this.clearTimer();
          this.timerHandle = window.setInterval(() => {
            if (this.snap.activeId !== id) return;
            this.emit({ elapsedSec: Math.floor((Date.now() - startedAt) / 1000) });
          }, 500);
          this.emit({ phase: "recording", mode: resolvedMode, elapsedSec: 0 });
        },
        onInterim: (text: string) => {
          if (this.snap.activeId !== id) return;
          this.emit({ interimText: text });
        },
        onFinal: (text: string) => {
          if (this.snap.activeId !== id) return;
          this.emit({ interimText: "" });
          this.onFinalCallback?.(text);
        },
        onTranscribing: () => {
          if (this.snap.activeId !== id) return;
          this.clearTimer();
          this.emit({ phase: "transcribing", interimText: "" });
        },
        onError: (message: string, retryWav?: ArrayBuffer) => {
          if (this.snap.activeId !== id) return;
          this.clearTimer();
          this.session = null;
          this.releaseLocalModel();
          const savedCallback = this.onFinalCallback;
          this.onFinalCallback = null;
          if (retryWav && savedCallback) {
            this.failedAudio = { targetId: id, wav: retryWav, onFinal: savedCallback };
            this.emit({
              activeId: null,
              phase: "idle",
              interimText: "",
              elapsedSec: 0,
              retryableTargetId: id,
            });
            // Keep error visible until user retries, dismisses, or starts a new recording.
            this.showNotice(id, message, 0);
          } else {
            this.emit({
              activeId: null,
              phase: "idle",
              interimText: "",
              elapsedSec: 0,
              retryableTargetId: null,
            });
            this.showNotice(id, message, 8000);
          }
        },
        onDone: () => {
          if (this.snap.activeId !== id) return;
          this.clearTimer();
          this.session = null;
          this.releaseLocalModel();
          this.onFinalCallback = null;
          this.emit({
            activeId: null,
            phase: "idle",
            interimText: "",
            elapsedSec: 0,
          });
        },
      };

      const session =
        mode === "batch"
          ? await startDictationBatchSession(callbacks, this.localSession)
          : await startDictationAudioSession(callbacks);

      if (this.snap.activeId !== id) {
        session.cancel();
        return;
      }
      this.session = session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start dictation";
      this.clearTimer();
      this.session = null;
      this.releaseLocalModel();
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

  async retry(id: string) {
    const failed = this.failedAudio;
    if (!failed || failed.targetId !== id) return;
    if (this.snap.activeId && this.snap.activeId !== id) {
      this.stop();
    }

    if (this.errorClearHandle !== null) {
      window.clearTimeout(this.errorClearHandle);
      this.errorClearHandle = null;
    }

    const ctrl = new AbortController();
    let cancelled = false;
    this.session = {
      stop: () => {},
      cancel: () => {
        cancelled = true;
        ctrl.abort();
      },
    };
    this.emit({
      activeId: id,
      phase: "transcribing",
      mode: "batch",
      interimText: "",
      elapsedSec: 0,
      error: null,
      errorTargetId: null,
      retryableTargetId: null,
    });

    try {
      const { uploadDictationWav } = await import("./dictationAudio");
      const text = await uploadDictationWav(failed.wav, ctrl.signal);
      if (cancelled || this.snap.activeId !== id) return;
      this.failedAudio = null;
      this.session = null;
      this.emit({
        activeId: null,
        phase: "idle",
        interimText: "",
        elapsedSec: 0,
        retryableTargetId: null,
      });
      if (text.trim()) {
        failed.onFinal(text);
      }
    } catch (err) {
      if (cancelled || this.snap.activeId !== id) return;
      this.session = null;
      const msg = err instanceof Error ? err.message : "Failed to transcribe recorded audio.";
      this.emit({
        activeId: null,
        phase: "idle",
        interimText: "",
        elapsedSec: 0,
        retryableTargetId: id,
      });
      this.showNotice(id, msg, 0);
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
    this.clearFailedAudio(id);
    this.releaseLocalModel();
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
