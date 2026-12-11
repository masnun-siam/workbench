import { useState } from "react";
import { AlertTriangle, GitMerge, X } from "lucide-react";
import type { PrDetailResponse } from "../../types";

export type MergeMethod = "merge" | "squash" | "rebase";

interface Props {
  detail: PrDetailResponse["detail"];
  repo: string;
  warnings: string[];
  onCancel: () => void;
  onConfirm: (method: MergeMethod, deleteBranch: boolean) => Promise<void>;
}

const METHODS: { id: MergeMethod; label: string; hint: string }[] = [
  { id: "squash", label: "Squash and merge", hint: "One commit on the base branch" },
  { id: "merge", label: "Create a merge commit", hint: "Keep every commit plus a merge commit" },
  { id: "rebase", label: "Rebase and merge", hint: "Replay commits onto the base branch" },
];

const METHOD_KEY = "wb.pr.mergeMethod";

export function MergeDialog({ detail, repo, warnings, onCancel, onConfirm }: Props) {
  const [method, setMethod] = useState<MergeMethod>(() => {
    try {
      const m = localStorage.getItem(METHOD_KEY);
      return m === "merge" || m === "rebase" || m === "squash" ? m : "squash";
    } catch {
      return "squash";
    }
  });
  const [deleteBranch, setDeleteBranch] = useState(!detail.isCrossRepository);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      try {
        localStorage.setItem(METHOD_KEY, method);
      } catch {
        /* ignore */
      }
      await onConfirm(method, deleteBranch);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Merge failed");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-title"
        className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id="merge-title" className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <GitMerge className="h-4 w-4 text-violet-400" /> Merge pull request
          </h2>
          <button onClick={onCancel} className="p-1 text-zinc-500 hover:text-zinc-200" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5 text-xs">
          <div className="font-mono text-zinc-400">
            {repo}#{detail.number}
          </div>
          <div className="mt-0.5 text-zinc-100 break-words">{detail.title}</div>
          <div className="mt-1.5 font-mono text-[11px] text-zinc-400 break-all">
            {detail.headRefName} → <span className="font-semibold text-zinc-100">{detail.baseRefName}</span>
          </div>
        </div>

        {warnings.length > 0 && (
          <ul className="mt-3 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
            {warnings.map((w) => (
              <li key={w} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {w}
              </li>
            ))}
          </ul>
        )}

        <fieldset className="mt-3 space-y-1.5">
          <legend className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-500">Method</legend>
          {METHODS.map((m) => (
            <label
              key={m.id}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-xs ${
                method === m.id ? "border-indigo-500/50 bg-indigo-500/10" : "border-zinc-800 hover:bg-zinc-900"
              }`}
            >
              <input type="radio" name="merge-method" checked={method === m.id} onChange={() => setMethod(m.id)} className="mt-0.5" />
              <span>
                <span className="block text-zinc-100">{m.label}</span>
                <span className="block text-[11px] text-zinc-500">{m.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <label className={`mt-3 flex items-center gap-2 text-xs ${detail.isCrossRepository ? "text-zinc-600" : "text-zinc-300"}`}>
          <input
            type="checkbox"
            checked={deleteBranch}
            disabled={detail.isCrossRepository}
            onChange={(e) => setDeleteBranch(e.target.checked)}
          />
          Delete branch <span className="font-mono">{detail.headRefName}</span> after merge
          {detail.isCrossRepository && " (fork: not possible)"}
        </label>

        {error && <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-200 break-words">{error}</p>}

        <div className="mt-4 flex flex-col-reverse sm:flex-row justify-end gap-2">
          <button onClick={onCancel} className="min-h-10 rounded-lg border border-zinc-700 px-3 text-xs text-zinc-300">
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={busy}
            className="min-h-10 rounded-lg bg-violet-600 px-4 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            {busy ? "Merging…" : `Confirm ${METHODS.find((m) => m.id === method)!.label.toLowerCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
}
