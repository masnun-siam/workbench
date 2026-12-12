import { useEffect, useRef, useState } from "react";
import { ChevronDown, Send } from "lucide-react";
import { VoiceTextarea } from "../DictationControls";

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

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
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
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex min-h-10 md:min-h-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
        title="Submit review (r)"
      >
        Review
        {queued > 0 && <span className="rounded-full bg-white/20 px-1.5 text-[10px]">{queued}</span>}
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-[min(22rem,calc(100vw-2rem))] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-h-[70vh] max-sm:overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 shadow-2xl">
          <div className="mb-2 text-xs font-semibold text-zinc-100">Finish your review</div>
          <VoiceTextarea
            autoFocus
            rows={4}
            value={body}
            onValueChange={setBody}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSubmit) submit();
            }}
            placeholder="Leave a summary (optional for approve)…"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
          />
          <div className="mt-2 space-y-1">
            {EVENTS.map((ev) => {
              const blocked = isOwnPr && ev.id !== "COMMENT";
              return (
                <label
                  key={ev.id}
                  className={`flex items-start gap-2 rounded-lg p-1.5 text-xs ${blocked ? "opacity-40" : "cursor-pointer hover:bg-zinc-900"}`}
                >
                  <input type="radio" name="review-event" disabled={blocked} checked={event === ev.id} onChange={() => setEvent(ev.id)} className="mt-0.5" />
                  <span>
                    <span className="block text-zinc-100">{ev.label}</span>
                    <span className="block text-[10px] text-zinc-500">{blocked ? "Not allowed on your own PR" : ev.hint}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-zinc-500">
              {queued} pending item{queued === 1 ? "" : "s"}
            </span>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" /> {busy ? "Submitting…" : "Submit review"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
