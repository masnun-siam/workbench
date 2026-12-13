// @ui-tokens
import { useId, useRef, useState } from "react";
import { AlertTriangle, GitMerge } from "lucide-react";
import type { PrDetailResponse } from "../../types";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Switch";
import { mergeTickLabel } from "./prUtils";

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

const btn =
  "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 text-body font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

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
  const [ticked, setTicked] = useState(false);
  const inFlight = useRef(false);
  const tickId = useId();

  // Failing or pending checks need an explicit tick (C-23); derived here so Pulse only passes a detail.
  const tick = mergeTickLabel(detail);
  const blocked = tick !== null && !ticked;

  const confirm = async () => {
    // Two presses in one tick: the ref is set before any re-render.
    if (inFlight.current || blocked) return;
    inFlight.current = true;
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
      inFlight.current = false;
      setBusy(false);
    }
  };

  const cancel = () => {
    if (inFlight.current) return;
    onCancel();
  };

  const methodLabel = METHODS.find((m) => m.id === method)!.label.toLowerCase();

  return (
    <Dialog
      open
      onClose={cancel}
      label="Merge pull request"
      footer={
        <>
          <button type="button" onClick={cancel} className={`${btn} border border-line text-fg hover:bg-line`}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || blocked}
            className={`${btn} bg-accent text-surface hover:bg-accent/90`}
          >
            <GitMerge className="h-4 w-4" aria-hidden />
            {busy ? "Merging…" : error ? `Retry ${methodLabel}` : `Confirm ${methodLabel}`}
          </button>
        </>
      }
    >
      <div className="space-y-3 px-4 py-4 text-body text-fg">
        <div className="rounded-lg border border-line bg-surface p-2.5 text-caption">
          <div className="font-mono text-fg-muted">
            {repo}#{detail.number}
          </div>
          <div className="mt-0.5 break-words text-fg">{detail.title}</div>
          <div className="mt-1.5 break-all font-mono text-fg-muted">
            {detail.headRefName} → <span className="font-semibold text-fg">{detail.baseRefName}</span>
          </div>
        </div>

        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-caption text-warning">
            {warnings.map((w) => (
              <li key={w} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {w}
              </li>
            ))}
          </ul>
        )}

        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-caption font-medium uppercase tracking-wide text-fg-muted">Method</legend>
          {METHODS.map((m) => (
            <label
              key={m.id}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 ${
                method === m.id ? "border-accent/50 bg-accent/10" : "border-line hover:bg-line/40"
              }`}
            >
              <input
                type="radio"
                name="merge-method"
                checked={method === m.id}
                onChange={() => setMethod(m.id)}
                className="mt-1 accent-accent"
              />
              <span>
                <span className="block text-fg">{m.label}</span>
                <span className="block text-caption text-fg-muted">{m.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <Switch
          checked={deleteBranch}
          disabled={detail.isCrossRepository}
          onChange={setDeleteBranch}
          label={`Delete branch ${detail.headRefName} after merge`}
          description={detail.isCrossRepository ? "Fork: not possible" : undefined}
        />

        {tick && (
          <label htmlFor={tickId} className="flex items-start gap-2 text-fg">
            <input
              id={tickId}
              type="checkbox"
              checked={ticked}
              onChange={(e) => setTicked(e.target.checked)}
              className="mt-1 h-4 w-4 accent-danger"
            />
            <span>{tick}</span>
          </label>
        )}

        {error && (
          <p
            role="alert"
            className="whitespace-pre-wrap break-words rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-caption text-danger"
          >
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
