// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import type { ToastItem } from "../../lib/toast";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === "string" ? err : "Something went wrong";
}

interface ItemProps {
  toast: ToastItem;
  dismiss: (id: number) => void;
  toError: (id: number, message: string, retry: () => unknown) => void;
}

function Toast({ toast, dismiss, toError }: ItemProps) {
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const remaining = useRef(toast.ms);
  const kindRef = useRef(toast.kind);

  // A toast that changed kind (undo → error) starts its own timing.
  if (kindRef.current !== toast.kind) {
    kindRef.current = toast.kind;
    remaining.current = toast.ms;
  }

  // Paused on hover and focus, and while its Undo or Retry request runs.
  useEffect(() => {
    if (paused || busy || remaining.current === undefined) return;
    const started = Date.now();
    const kind = toast.kind;
    const timer = setTimeout(() => dismiss(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      if (kindRef.current === kind && remaining.current !== undefined) remaining.current -= Date.now() - started;
    };
  }, [paused, busy, toast.id, toast.kind, dismiss]);

  /** Runs an async step once per press: a second press while it runs is ignored. */
  const runOnce = async (fn: () => unknown, onFail: (err: unknown) => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
      dismiss(toast.id);
    } catch (err) {
      onFail(err);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const undo = () => {
    const onUndo = toast.onUndo!;
    void runOnce(onUndo, (err) => toError(toast.id, `Undo failed: ${errorText(err)}`, onUndo));
  };

  const retry = () => {
    const fn = toast.retry!;
    void runOnce(fn, (err) => toError(toast.id, errorText(err), fn));
  };

  const isError = toast.kind === "error";
  const btn =
    "hit-target rounded-md px-2 text-caption font-semibold text-accent hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div
      role={isError ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setPaused(false);
      }}
      className={`pointer-events-auto flex w-full items-center gap-2 rounded-xl border bg-raised py-1.5 pl-3.5 pr-1.5 text-caption text-fg shadow-2xl animate-pop sm:w-auto sm:max-w-md ${
        isError ? "border-danger/50" : "border-line"
      }`}
    >
      {isError && <AlertTriangle className="h-4 w-4 shrink-0 text-danger" aria-hidden />}
      <span className="min-w-0 flex-1 break-words py-1">{toast.message}</span>
      {toast.actions.map((a) => (
        <button
          key={a.label}
          type="button"
          className={btn}
          onClick={() => {
            a.onClick();
            dismiss(toast.id);
          }}
        >
          {a.label}
        </button>
      ))}
      {toast.kind === "undo" && (
        <button type="button" className={btn} disabled={busy} onClick={undo}>
          Undo
        </button>
      )}
      {isError && toast.retry && (
        <button type="button" className={btn} disabled={busy} onClick={retry}>
          Retry
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismiss(toast.id)}
        className="hit-target inline-flex shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-line hover:text-fg"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}

/** Bottom-right stack, above the phone bottom nav, outside #root (never inert). */
export function ToastRegion({
  toasts,
  dismiss,
  toError,
}: {
  toasts: ToastItem[];
  dismiss: (id: number) => void;
  toError: (id: number, message: string, retry: () => unknown) => void;
}) {
  return createPortal(
    <div
      data-toast-region=""
      className="pointer-events-none fixed inset-x-4 bottom-20 z-[1200] flex flex-col items-end gap-2 md:bottom-5 md:left-auto md:right-4"
    >
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} dismiss={dismiss} toError={toError} />
      ))}
    </div>,
    document.body,
  );
}
