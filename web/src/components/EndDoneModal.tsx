import { useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { api } from "../api";
import type { EndDonePreviewItem } from "../types";

/** "End done sessions": jev judges every idle/done session first; nothing ends until Confirm. */
export function EndDoneModal({ onClose, onEnded }: { onClose: () => void; onEnded: () => void }) {
  const [items, setItems] = useState<EndDonePreviewItem[] | null>(null);
  const [error, setError] = useState("");
  const [ending, setEnding] = useState(false);
  const [outcome, setOutcome] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .endDonePreview()
      .then((r) => !cancelled && setItems(r.runs))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);

  const willEnd = (items ?? []).filter((i) => i.done);
  const willKeep = (items ?? []).filter((i) => !i.done);

  const confirm = async () => {
    setEnding(true);
    setError("");
    try {
      const r = await api.endDone(willEnd.map((i) => ({ id: i.run_id, reason: i.reason })));
      const failed = r.results.filter((x) => !x.ended);
      onEnded();
      if (failed.length === 0) {
        onClose();
      } else {
        setOutcome(`Ended ${r.ended}; ${failed.length} skipped: ${failed.map((f) => f.message).join("; ")}`);
        setItems((cur) => (cur ?? []).filter((i) => failed.some((f) => f.run_id === i.run_id)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setEnding(false);
    }
  };

  const row = (i: EndDonePreviewItem) => (
    <li key={i.run_id} className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2">
      <div className="truncate text-xs font-medium text-zinc-100">{i.title}</div>
      <div className="text-[11px] text-zinc-400">{i.reason}</div>
    </li>
  );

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
          {willEnd.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-semibold uppercase tracking-wider text-emerald-400">Will end ({willEnd.length})</div>
              <ul className="space-y-1.5">{willEnd.map(row)}</ul>
            </div>
          )}
          {willKeep.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-semibold uppercase tracking-wider text-zinc-400">Will keep ({willKeep.length})</div>
              <ul className="space-y-1.5">{willKeep.map(row)}</ul>
            </div>
          )}
          <p className="text-[11px] text-zinc-500">Ended sessions stay in the list as completed and can be resumed.</p>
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
