import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { ToastRegion } from "../components/ui/Toast";

/** Info toasts close after this long (the old App toast's timing). */
export const INFO_MS = 3200;
/** Undo toasts stay this long by default (FR-8). */
export const UNDO_MS = 8000;
/** Toasts on screen at once; the rest wait in order. */
export const MAX_VISIBLE = 3;

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export type ToastKind = "info" | "error" | "undo";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  actions: ToastAction[];
  /** Error toasts: Retry runs this. */
  retry?: () => unknown;
  /** Undo toasts: the Undo button runs this. */
  onUndo?: () => unknown;
  /** Auto-dismiss after this many ms; undefined stays until dismissed. */
  ms?: number;
}

export interface ToastApi {
  info: (message: string, action?: ToastAction | ToastAction[], opts?: { ms?: number }) => number;
  error: (message: string, retry?: () => unknown) => number;
  undo: (opts: { message: string; onUndo: () => unknown; ms?: number }) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

/** One toast queue for the app (FR-8). Renders its region outside #root so a modal's inert leaves it usable. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const add = useCallback((t: Omit<ToastItem, "id">) => {
    const id = nextId.current++;
    setToasts((cur) => [...cur, { ...t, id }]);
    return id;
  }, []);

  const dismiss = useCallback((id: number) => setToasts((cur) => cur.filter((t) => t.id !== id)), []);

  /** Turn an existing toast into an error with Retry, in place. */
  const toError = useCallback((id: number, message: string, retry: () => unknown) => {
    setToasts((cur) =>
      cur.map((t) => (t.id === id ? { id, kind: "error", message, actions: [], retry, ms: undefined } : t)),
    );
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      info: (message, action, opts) =>
        add({
          kind: "info",
          message,
          actions: action ? ([] as ToastAction[]).concat(action) : [],
          ms: opts?.ms ?? INFO_MS,
        }),
      error: (message, retry) => add({ kind: "error", message, actions: [], retry }),
      undo: ({ message, onUndo, ms = UNDO_MS }) => add({ kind: "undo", message, actions: [], onUndo, ms }),
      dismiss,
    }),
    [add, dismiss],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastRegion toasts={toasts.slice(0, MAX_VISIBLE)} dismiss={dismiss} toError={toError} />
    </ToastContext.Provider>
  );
}
