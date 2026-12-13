import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Check, Loader2, Mic, RotateCcw, Square, X } from "lucide-react";
import { api } from "../api";
import {
  dictationManager,
  formatElapsed,
  insertDictatedText,
  useDictationSnapshot,
  type DictationPhase,
} from "../lib/dictationManager";

export function useDictationStatus() {
  return useQuery({
    queryKey: ["dictation-status"],
    queryFn: api.getDictationStatus,
    staleTime: 60_000,
    retry: false,
  });
}

export interface UseDictationInputOptions {
  value: string;
  onChange: (nextValue: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  disabled?: boolean;
}

export interface DictationInputController {
  id: string;
  phase: DictationPhase;
  isActive: boolean;
  isRecording: boolean;
  isBusy: boolean;
  configured: boolean;
  mode: "streaming" | "batch";
  interimText: string;
  elapsedSec: number;
  error: string | null;
  isUnconfiguredError: boolean;
  canRetry: boolean;
  toggle: () => void;
  stop: () => void;
  cancel: () => void;
  retry: () => void;
  clearError: () => void;
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => boolean;
}

export function useDictationInput({
  value,
  onChange,
  inputRef,
  disabled = false,
}: UseDictationInputOptions): DictationInputController {
  const id = useId();
  const snap = useDictationSnapshot();
  const { data: status } = useDictationStatus();

  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const isActive = snap.activeId === id;
  const phase: DictationPhase = isActive ? snap.phase : "idle";
  const isRecording = phase === "recording";
  const isBusy = phase === "connecting" || phase === "transcribing";
  const error = snap.errorTargetId === id ? snap.error : null;
  const canRetry = snap.retryableTargetId === id;
  const configured = status?.configured ?? true;

  // Keep DictationManager's cached mode in sync with the latest server status
  useEffect(() => {
    if (status?.mode) {
      dictationManager.setCachedMode(status.mode);
    }
  }, [status?.mode]);

  // Cancel if component unmounts while actively recording
  useEffect(() => {
    return () => {
      if (dictationManager.getSnapshot().activeId === id) {
        dictationManager.cancel(id);
      }
    };
  }, [id]);

  const toggle = useCallback(() => {
    if (disabled) return;
    if (isActive && phase !== "idle") {
      dictationManager.stop(id);
      return;
    }

    if (typeof window !== "undefined" && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
      dictationManager.showNotice(
        id,
        "Microphone access requires localhost or Tailscale HTTPS.",
        7000
      );
      return;
    }

    if (status && !status.configured) {
      dictationManager.showNotice(
        id,
        "Voice dictation is not configured yet. Add an API key in Settings.",
        7000
      );
      return;
    }

    void dictationManager.start(
      id,
      (finalText) => {
        const el = inputRef?.current ?? null;
        const { nextValue, nextCursor } = insertDictatedText(
          valueRef.current,
          finalText,
          el
        );
        valueRef.current = nextValue;
        onChangeRef.current(nextValue);
        if (el && document.activeElement === el) {
          requestAnimationFrame(() => {
            try {
              el.setSelectionRange(nextCursor, nextCursor);
            } catch {
              // ignore
            }
          });
        }
      },
      status?.mode
    );
  }, [disabled, id, inputRef, isActive, phase, status]);

  const stop = useCallback(() => dictationManager.stop(id), [id]);
  const cancel = useCallback(() => dictationManager.cancel(id), [id]);
  const retry = useCallback(() => {
    void dictationManager.retry(id);
  }, [id]);
  const clearError = useCallback(() => dictationManager.clearError(id), [id]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): boolean => {
      // Match on e.code: on macOS Option+M types "µ", so e.key is never "m".
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyM") {
        e.preventDefault();
        toggle();
        return true;
      }
      if (e.key === "Escape" && isActive && phase !== "idle") {
        e.preventDefault();
        cancel();
        return true;
      }
      return false;
    },
    [cancel, isActive, phase, toggle]
  );

  return {
    id,
    phase,
    isActive,
    isRecording,
    isBusy,
    configured,
    mode: isActive ? snap.mode : status?.mode ?? "streaming",
    interimText: isActive ? snap.interimText : "",
    elapsedSec: isActive ? snap.elapsedSec : 0,
    error,
    isUnconfiguredError: Boolean(error && error.toLowerCase().includes("settings")),
    canRetry,
    toggle,
    stop,
    cancel,
    retry,
    clearError,
    handleKeyDown,
  };
}

interface DictateButtonProps {
  dictation: DictationInputController;
  disabled?: boolean;
  size?: "sm" | "md";
  variant?: "embedded" | "standalone";
  className?: string;
}

export function DictateButton({
  dictation,
  disabled = false,
  size = "md",
  variant = "embedded",
  className = "",
}: DictateButtonProps) {
  const iconCls = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4";
  const boxCls = size === "sm" ? "h-7 w-7" : "h-9 w-9";

  const title = dictation.isRecording
    ? "Stop dictation (Alt+M)"
    : dictation.isBusy
      ? dictation.phase === "connecting"
        ? "Connecting microphone…"
        : "Transcribing…"
      : dictation.configured
        ? "Dictate with voice (Alt+M)"
        : "Voice dictation (configure API key in Settings)";

  const stateCls = dictation.isRecording
    ? "!border-rose-500/80 !bg-rose-600 !text-white shadow-sm shadow-rose-500/30 ring-2 ring-rose-500/30 hover:!bg-rose-500"
    : dictation.isBusy
      ? "!border-amber-500/40 !bg-amber-500/15 !text-amber-300"
      : variant === "standalone"
        ? dictation.configured
          ? "border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
          : "border border-zinc-800/70 bg-zinc-900/60 text-zinc-600 hover:border-zinc-700 hover:bg-zinc-800/80 hover:text-zinc-400"
        : dictation.configured
          ? "border border-zinc-800/80 bg-zinc-900/85 text-zinc-400 backdrop-blur-xs hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
          : "border border-transparent bg-transparent text-zinc-600 hover:border-zinc-800 hover:bg-zinc-900/80 hover:text-zinc-400";

  return (
    <button
      type="button"
      onClick={dictation.toggle}
      disabled={disabled || dictation.phase === "transcribing"}
      title={title}
      aria-label={title}
      aria-pressed={dictation.isRecording}
      className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg transition-all duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-not-allowed disabled:opacity-40 ${boxCls} ${stateCls} ${className}`}
    >
      {dictation.isBusy ? (
        <Loader2 className={`${iconCls} animate-spin`} />
      ) : dictation.isRecording ? (
        <Square className={`${size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5"} fill-current`} />
      ) : (
        <Mic className={iconCls} />
      )}
    </button>
  );
}

interface DictationBannerProps {
  dictation: DictationInputController;
  className?: string;
}

export function DictationBanner({ dictation, className = "" }: DictationBannerProps) {
  if (dictation.error) {
    return (
      <div
        role="status"
        className={`animate-fade flex items-center justify-between gap-2.5 rounded-lg border border-amber-500/30 bg-amber-950/35 px-3 py-2 text-xs text-amber-200 shadow-xs ${className}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="min-w-0 flex-1 break-words leading-snug">{dictation.error}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {dictation.canRetry && (
            <button
              type="button"
              onClick={dictation.retry}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 transition hover:bg-amber-500/30"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          )}
          {dictation.isUnconfiguredError && (
            <button
              type="button"
              onClick={() => {
                dictation.clearError();
                window.dispatchEvent(new CustomEvent("workbench:open-tab", { detail: "settings" }));
              }}
              className="cursor-pointer rounded-md border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 transition hover:bg-amber-500/25"
            >
              Open Settings
            </button>
          )}
          <button
            type="button"
            onClick={dictation.clearError}
            className="cursor-pointer rounded-md p-1 text-amber-300/70 transition hover:bg-amber-500/15 hover:text-amber-100"
            aria-label="Dismiss dictation notice"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  if (!dictation.isActive || dictation.phase === "idle") {
    return null;
  }

  const isBusy = dictation.isBusy;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`animate-fade flex items-center justify-between gap-2.5 rounded-lg border px-3 py-1.5 text-xs shadow-sm ${
        isBusy
          ? "border-amber-500/30 bg-amber-950/30 text-amber-100"
          : "border-rose-500/35 bg-gradient-to-r from-rose-950/60 via-rose-950/35 to-zinc-900/80 text-zinc-100"
      } ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {dictation.isRecording ? (
          <span className="inline-flex h-3.5 items-center gap-[2px] shrink-0" aria-hidden="true">
            <span
              className="animate-voice-bar h-3 w-[2.5px] rounded-full bg-rose-400"
              style={{ animationDelay: "0ms" }}
            />
            <span
              className="animate-voice-bar h-3.5 w-[2.5px] rounded-full bg-rose-500"
              style={{ animationDelay: "160ms" }}
            />
            <span
              className="animate-voice-bar h-2.5 w-[2.5px] rounded-full bg-rose-400"
              style={{ animationDelay: "320ms" }}
            />
          </span>
        ) : (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
        )}
        <span
          className={`shrink-0 font-mono text-[11px] font-medium tabular-nums ${
            isBusy ? "text-amber-300" : "text-rose-300"
          }`}
        >
          {dictation.phase === "connecting"
            ? "Connecting…"
            : dictation.phase === "transcribing"
              ? "Transcribing…"
              : formatElapsed(dictation.elapsedSec)}
        </span>
        {dictation.interimText ? (
          <span className="min-w-0 flex-1 truncate italic text-zinc-200">
            {dictation.interimText}
          </span>
        ) : dictation.isRecording ? (
          <span className="truncate text-zinc-400">
            {dictation.mode === "streaming" ? "Listening…" : "Recording audio…"}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {dictation.isRecording && (
          <button
            type="button"
            onClick={dictation.stop}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-xs transition hover:bg-rose-500"
          >
            <Check className="h-3 w-3" />
            Done
          </button>
        )}
        <button
          type="button"
          onClick={dictation.cancel}
          title="Cancel dictation (Esc)"
          className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          Esc
        </button>
      </div>
    </div>
  );
}

export interface VoiceTextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> {
  value: string;
  onValueChange: (nextValue: string) => void;
  autoGrow?: boolean;
  maxAutoGrowHeight?: number;
  wrapperClassName?: string;
  buttonSize?: "sm" | "md";
  buttonAlign?: "top" | "bottom";
  /** Rendered inside the textarea's own relative container, below DictationBanner. */
  textareaOverlay?: ReactNode;
}

export const VoiceTextarea = forwardRef<HTMLTextAreaElement, VoiceTextareaProps>(
  function VoiceTextarea(
    {
      value,
      onValueChange,
      autoGrow = false,
      maxAutoGrowHeight = 160,
      wrapperClassName = "",
      buttonSize = "sm",
      buttonAlign,
      textareaOverlay,
      className = "",
      onKeyDown,
      disabled,
      rows,
      ...rest
    },
    forwardedRef
  ) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef]
    );

    const dictation = useDictationInput({
      value,
      onChange: onValueChange,
      inputRef: innerRef,
      disabled,
    });

    useEffect(() => {
      if (!autoGrow || !innerRef.current) return;
      const el = innerRef.current;
      if (!value) {
        el.style.height = "";
        return;
      }
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, maxAutoGrowHeight)}px`;
    }, [autoGrow, maxAutoGrowHeight, value]);

    const resolvedAlign = buttonAlign ?? (autoGrow && rows === 1 ? "bottom" : "top");
    const recordingRingCls = dictation.isRecording
      ? "!border-rose-500/60 ring-2 ring-rose-500/15"
      : dictation.isBusy
        ? "!border-amber-500/50 ring-2 ring-amber-500/10"
        : "";
    const posCls =
      resolvedAlign === "bottom"
        ? buttonSize === "md"
          ? "bottom-1.5 right-1.5"
          : "bottom-2 right-2"
        : "right-2 top-2";

    return (
      <div className={`flex flex-col gap-1.5 ${wrapperClassName}`}>
        <DictationBanner dictation={dictation} />
        <div className="relative flex min-h-0 flex-1 flex-col">
          <textarea
            ref={setRefs}
            rows={rows}
            value={value}
            disabled={disabled}
            onChange={(e) => onValueChange(e.target.value)}
            onKeyDown={(e) => {
              if (dictation.handleKeyDown(e)) return;
              onKeyDown?.(e);
            }}
            className={`block transition-shadow ${className} ${buttonSize === "md" ? "pr-12" : "pr-11"} ${recordingRingCls}`}
            {...rest}
          />
          {textareaOverlay}
          <div className={`pointer-events-auto absolute z-10 ${posCls}`}>
            <DictateButton dictation={dictation} disabled={disabled} size={buttonSize} />
          </div>
        </div>
      </div>
    );
  }
);
