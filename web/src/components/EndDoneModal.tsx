// @ui-tokens
import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { api } from "../api";
import type { EndDonePreviewItem } from "../types";
import { Dialog } from "./ui/Dialog";

/** "End done sessions": jev judges every idle/done session first; the user can override any verdict; nothing ends until Confirm. */
export function EndDoneModal({ onClose, onEnded }: { onClose: () => void; onEnded: () => void }) {
  const [items, setItems] = useState<EndDonePreviewItem[] | null>(null);
  const [error, setError] = useState("");
  const [ending, setEnding] = useState(false);
  const [outcome, setOutcome] = useState("");
  /** Runs the user will end: starts as jev's "done" set, then each row can be toggled. */
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    api
      .endDonePreview()
      .then((r) => {
        if (cancelled) return;
        setItems(r.runs);
        setSelected(new Set(r.runs.filter((i) => i.done).map((i) => i.run_id)));
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);

  const jevDone = (items ?? []).filter((i) => i.done);
  const jevKeep = (items ?? []).filter((i) => !i.done);
  const willEnd = (items ?? []).filter((i) => selected.has(i.run_id));
  const overridden = (items ?? []).filter((i) => selected.has(i.run_id) !== i.done).length;

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const setGroup = (group: EndDonePreviewItem[], on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      group.forEach((i) => (on ? next.add(i.run_id) : next.delete(i.run_id)));
      return next;
    });

  const confirm = async () => {
    setEnding(true);
    setError("");
    try {
      const r = await api.endDone(
        willEnd.map((i) => ({ id: i.run_id, reason: i.done ? i.reason : "ended manually (overrode jev)" })),
      );
      const failed = r.results.filter((x) => !x.ended);
      onEnded();
      if (failed.length === 0) {
        onClose();
      } else {
        setOutcome(`Ended ${r.ended}; ${failed.length} skipped: ${failed.map((f) => f.message).join("; ")}`);
        const keep = (i: EndDonePreviewItem) => failed.some((f) => f.run_id === i.run_id) || !selected.has(i.run_id);
        setItems((cur) => (cur ?? []).filter(keep));
        setSelected(new Set(failed.map((f) => f.run_id)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setEnding(false);
    }
  };

  const row = (i: EndDonePreviewItem) => {
    const on = selected.has(i.run_id);
    const isOverride = on !== i.done;
    return (
      <li key={i.run_id}>
        <button
          type="button"
          onClick={() => toggle(i.run_id)}
          aria-pressed={on}
          className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
            on ? "border-success/60 bg-success/10 hover:bg-success/20" : "border-line bg-surface hover:bg-line/40"
          }`}
        >
          <span
            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
              on ? "border-success bg-success text-white" : "border-fg-muted"
            }`}
          >
            {on && <Check className="h-3 w-3" aria-hidden />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-caption font-medium text-fg">{i.title}</span>
              {isOverride && (
                <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-caption font-medium text-warning">
                  {on ? "you: end" : "you: keep"}
                </span>
              )}
            </span>
            <span className="block text-caption text-fg-muted" title={`jev ${i.confidence.toFixed(2)}`}>
              {i.reason}
            </span>
          </span>
        </button>
      </li>
    );
  };

  const group = (label: string, tone: string, list: EndDonePreviewItem[]) => {
    const allOn = list.every((i) => selected.has(i.run_id));
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <div className={`font-semibold uppercase tracking-wider ${tone}`}>
            {label} ({list.length})
          </div>
          <button
            type="button"
            onClick={() => setGroup(list, !allOn)}
            className="hit-target text-caption text-fg-muted hover:text-fg"
          >
            {allOn ? "Keep all" : "End all"}
          </button>
        </div>
        <ul className="space-y-1.5">{list.map(row)}</ul>
      </div>
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      variant="modal"
      label={items ? `End ${willEnd.length} of ${items.length} sessions?` : "End done sessions"}
      footer={
        <>
          <button onClick={onClose} className="hit-target rounded-lg px-3 text-caption text-fg hover:bg-line">
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={ending || willEnd.length === 0}
            className="hit-target inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-medium text-surface hover:opacity-90 disabled:opacity-50"
          >
            {ending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            Confirm{willEnd.length > 0 ? ` (end ${willEnd.length})` : ""}
          </button>
        </>
      }
    >
      <div className="space-y-4 px-4 py-3 text-caption">
        {!items && !error && (
          <div className="flex items-center gap-2 text-fg-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> jev is checking each session...
          </div>
        )}
        {error && <p className="text-danger">{error}</p>}
        {outcome && <p className="text-warning">{outcome}</p>}
        {items && items.length === 0 && <p className="text-fg-muted">No idle or done sessions.</p>}
        {jevDone.length > 0 && group("jev: done", "text-success", jevDone)}
        {jevKeep.length > 0 && group("jev: not done", "text-fg-muted", jevKeep)}
        {items && items.length > 0 && (
          <p className="text-caption text-fg-muted">
            Tap a session to override jev{overridden > 0 ? ` (${overridden} overridden)` : ""}. Ended sessions stay in the
            list as completed and can be resumed.
          </p>
        )}
      </div>
    </Dialog>
  );
}
