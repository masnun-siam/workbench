import { useEffect, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { api } from "../api";
import type { EndDonePreviewItem } from "../types";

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
            on ? "border-emerald-700/60 bg-emerald-950/30 hover:bg-emerald-950/50" : "border-zinc-800 bg-zinc-900/60 hover:bg-zinc-900"
          }`}
        >
          <span
            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
              on ? "border-emerald-500 bg-emerald-600 text-white" : "border-zinc-600"
            }`}
          >
            {on && <Check className="h-3 w-3" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-xs font-medium text-zinc-100">{i.title}</span>
              {isOverride && (
                <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                  {on ? "you: end" : "you: keep"}
                </span>
              )}
            </span>
            <span className="block text-[11px] text-zinc-400" title={`jev ${i.confidence.toFixed(2)}`}>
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
            className="text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            {allOn ? "Keep all" : "End all"}
          </button>
        </div>
        <ul className="space-y-1.5">{list.map(row)}</ul>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-xl flex-col rounded-t-2xl border border-zinc-800 bg-zinc-950 sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            {items ? `End ${willEnd.length} of ${items.length} sessions?` : "End done sessions"}
          </div>
          <button onClick={onClose} className="rounded p-1 text-zinc-400 hover:bg-zinc-800">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3 text-xs">
          {!items && !error && (
            <div className="flex items-center gap-2 text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" /> jev is checking each session...
            </div>
          )}
          {error && <p className="text-rose-400">{error}</p>}
          {outcome && <p className="text-amber-300">{outcome}</p>}
          {items && items.length === 0 && <p className="text-zinc-400">No idle or done sessions.</p>}
          {jevDone.length > 0 && group("jev: done", "text-emerald-400", jevDone)}
          {jevKeep.length > 0 && group("jev: not done", "text-zinc-400", jevKeep)}
          {items && items.length > 0 && (
            <p className="text-[11px] text-zinc-500">
              Tap a session to override jev{overridden > 0 ? ` (${overridden} overridden)` : ""}. Ended sessions stay in the
              list as completed and can be resumed.
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-zinc-800 px-4 py-3">
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800">
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={ending || willEnd.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {ending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Confirm{willEnd.length > 0 ? ` (end ${willEnd.length})` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
