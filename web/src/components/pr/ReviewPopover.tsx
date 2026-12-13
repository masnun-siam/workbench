// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Send } from "lucide-react";
import { VoiceTextarea } from "../DictationControls";
import { useDialogLayer } from "../ui/Dialog";
import { Tooltip } from "../ui/Tooltip";

export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

interface Props {
  queued: number;
  disabled?: boolean;
  /** PR author can't approve / request changes on their own PR */
  isOwnPr: boolean;
  onSubmit: (event: ReviewEvent, body: string) => Promise<boolean>;
  openSignal?: number;
}

const EVENTS: { id: ReviewEvent; label: string; hint: string }[] = [
  { id: "COMMENT", label: "Comment", hint: "General feedback without explicit approval" },
  { id: "APPROVE", label: "Approve", hint: "Approve merging these changes" },
  { id: "REQUEST_CHANGES", label: "Request changes", hint: "Feedback that must be addressed before merging" },
];

export function ReviewPopover({ queued, disabled, isOwnPr, onSubmit, openSignal }: Props) {
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState<ReviewEvent>("COMMENT");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  // Escape closes only the innermost layer; focus returns to the Review button.
  useDialogLayer(open, { onEscape: () => close(true), modal: false });

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  const needsBody = event === "REQUEST_CHANGES" || (event === "COMMENT" && queued === 0);
  const canSubmit = !busy && (!needsBody || body.trim().length > 0);

  const submit = async () => {
    setBusy(true);
    try {
      const ok = await onSubmit(event, body.trim());
      if (ok) {
        setBody("");
        setEvent("COMMENT");
        close(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={ref} className="relative">
      <Tooltip content="Submit review (r)">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="inline-flex hit-target items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
        >
          Review
          {queued > 0 && <span className="rounded-full bg-surface/20 px-1.5 text-caption">{queued}</span>}
          <ChevronDown className="h-3 w-3" aria-hidden />
        </button>
      </Tooltip>
      {open && (
        <div role="dialog" aria-label="Finish your review" className="absolute right-0 top-full z-30 mt-1 w-[min(22rem,calc(100vw-2rem))] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-h-[70vh] max-sm:overflow-y-auto rounded-xl border border-line bg-surface p-3 shadow-2xl">
          <div className="mb-2 text-caption font-semibold text-fg">Finish your review</div>
          <VoiceTextarea
            autoFocus
            rows={4}
            value={body}
            onValueChange={setBody}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSubmit) submit();
            }}
            placeholder="Leave a summary (optional for approve)…"
            className="w-full rounded-lg border border-line bg-raised p-2 text-caption text-fg placeholder:text-fg-muted focus:border-accent"
          />
          <div className="mt-2 space-y-1">
            {EVENTS.map((ev) => {
              const blocked = isOwnPr && ev.id !== "COMMENT";
              return (
                <label
                  key={ev.id}
                  className={`flex items-start gap-2 rounded-lg p-1.5 text-caption ${blocked ? "opacity-40" : "cursor-pointer hover:bg-raised"}`}
                >
                  <input type="radio" name="review-event" disabled={blocked} checked={event === ev.id} onChange={() => setEvent(ev.id)} className="mt-0.5" />
                  <span>
                    <span className="block text-fg">{ev.label}</span>
                    <span className="block text-caption text-fg-muted">{blocked ? "Not allowed on your own PR" : ev.hint}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-caption text-fg-muted">
              {queued} pending item{queued === 1 ? "" : "s"}
            </span>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="inline-flex hit-target items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-caption font-semibold text-surface disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden /> {busy ? "Submitting…" : "Submit review"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
