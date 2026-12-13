// @ui-tokens
import { useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Dialog } from "./Dialog";

export interface ConfirmOptions {
  /** Names the action, e.g. "Delete schedule". */
  title: string;
  /** What it acts on, e.g. the schedule's name or the repo. */
  target?: ReactNode;
  /** What happens if confirmed. */
  body?: ReactNode;
  /** Extra facts shown as a list (agent launches: args, engine, mode). */
  details?: { label: string; value: ReactNode }[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button with an icon; Cancel becomes the default button (D24). */
  danger?: boolean;
  /** Start on Cancel (outward actions that should not be one Enter away); `danger` implies it. */
  focusCancel?: boolean;
  /** Confirm stays disabled until this tick box is checked. */
  requireTick?: string;
  /** The mutation. Its error is shown in the dialog, which stays open for Retry. */
  onConfirm?: () => unknown;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === "string" ? err : "Something went wrong";
}

/** One confirmation (FR-8). `onDone(true)` only after `onConfirm` resolved. */
export function ConfirmDialog({ options, onDone }: { options: ConfirmOptions; onDone: (ok: boolean) => void }) {
  const { title, target, body, details, confirmLabel = "Confirm", cancelLabel = "Cancel", danger, requireTick } = options;
  const [phase, setPhase] = useState<"idle" | "pending" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState(false);
  const pending = useRef(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const tickId = useId();

  const blocked = Boolean(requireTick) && !ticked;

  const confirm = async () => {
    // Two presses in the same tick: the ref is set before any re-render.
    if (pending.current || blocked) return;
    pending.current = true;
    setPhase("pending");
    try {
      await options.onConfirm?.();
      onDone(true);
    } catch (err) {
      pending.current = false;
      setError(errorText(err));
      setPhase("error");
    }
  };

  const cancel = () => {
    if (pending.current) return;
    onDone(false);
  };

  // Enter activates the default button when focus is not on a button already.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.target instanceof HTMLButtonElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    if (danger) cancel();
    else void confirm();
  };

  const confirmText = phase === "pending" ? "Working…" : phase === "error" ? "Retry" : confirmLabel;
  const base =
    "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 text-body font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <Dialog
      open
      onClose={cancel}
      label={title}
      initialFocusRef={danger || options.focusCancel ? cancelRef : requireTick ? undefined : confirmRef}
      footer={
        <>
          <button ref={cancelRef} type="button" onClick={cancel} className={`${base} border border-line text-fg hover:bg-line`}>
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => void confirm()}
            disabled={phase === "pending" || blocked}
            className={`${base} ${danger ? "bg-danger text-surface hover:bg-danger/90" : "bg-accent text-surface hover:bg-accent/90"}`}
          >
            {danger && <AlertTriangle className="h-4 w-4" aria-hidden />}
            {confirmText}
          </button>
        </>
      }
    >
      <div className="space-y-3 px-4 py-4 text-body text-fg" onKeyDown={onKeyDown}>
        {target != null && <p className="break-words font-medium text-fg">{target}</p>}
        {body != null && <div className="text-fg-muted">{body}</div>}
        {details && details.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
            {details.map((d) => (
              <div key={d.label} className="contents">
                <dt className="text-fg-muted">{d.label}</dt>
                <dd className="min-w-0 break-words text-fg">{d.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {requireTick && (
          <label htmlFor={tickId} className="flex items-start gap-2 text-fg">
            <input
              id={tickId}
              type="checkbox"
              checked={ticked}
              onChange={(e) => setTicked(e.target.checked)}
              className="mt-1 h-4 w-4 accent-accent"
            />
            <span>{requireTick}</span>
          </label>
        )}
        {error && (
          <p role="alert" className="whitespace-pre-wrap break-words rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-caption text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
