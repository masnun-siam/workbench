// @ui-tokens
import { useState } from "react";
import { Loader2, Terminal as TerminalIcon } from "lucide-react";
import { api } from "../api";
import type { CoordinatorRefine, CoordinatorRunSummary } from "../types";
import { issueLabel, issueRef } from "../lib/coordinatorActions";
import { AnswerBox } from "./CoordinatorActions";
import { MarkdownContent } from "./MarkdownContent";
import { engineLabel } from "./StatusBadge";

function RefineCard({
  refine: r,
  run,
  onOpenPty,
  onChanged,
}: {
  refine: CoordinatorRefine;
  run: CoordinatorRunSummary;
  onOpenPty?: (ptyId: string) => void;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const failed = r.status === "failed";
  const again = async () => {
    setBusy(true);
    setError("");
    try {
      await api.coordinatorIssueAction(run.repo_dir, run.id, issueRef(r), "refine-relaunch");
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const repo = r.repo || run.repo;
  const status = failed ? "stopped before it finished" : r.agent_blocked ? "agent blocked" : r.asks_owner ? "asks you" : r.state || "starting";
  const btn =
    "inline-flex control shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 md:px-2 text-caption font-medium text-fg hover:bg-line disabled:opacity-50";
  return (
    <div className={`space-y-1.5 rounded-lg border p-2.5 ${r.needs_you ? "border-warning/40 bg-warning/5" : "border-line bg-surface/60"}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 text-caption">
          <a
            href={`https://github.com/${repo}/issues/${r.number}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono font-semibold text-accent hover:underline"
          >
            {issueLabel(r)}
          </a>{" "}
          <span className="break-words text-fg">{r.title}</span>
          <div className={r.needs_you ? "text-warning" : "text-fg-muted"}>
            {status}
            {r.engine && r.engine !== (run.config.parent_engine ?? "claude") ? ` · ${engineLabel(r.engine)}` : ""}
          </div>
        </div>
        {failed && (
          <button onClick={() => void again()} disabled={busy} className={btn}>
            {busy && <Loader2 className="h-3 w-3 animate-spin" />} Refine again
          </button>
        )}
        {onOpenPty && r.session_id && (
          <button onClick={() => onOpenPty(r.session_id!)} className={btn}>
            <TerminalIcon className="h-3 w-3" /> Open
          </button>
        )}
      </div>
      {error && <div role="alert" className="whitespace-pre-wrap text-caption text-danger">{error}</div>}
      {r.last_message && (r.asks_owner || failed) && (
        <div className="max-h-80 overflow-y-auto rounded border border-line bg-surface/60 px-2 py-1 text-caption text-fg-muted">
          <MarkdownContent content={r.last_message} compact />
        </div>
      )}
      {r.asks_owner && <AnswerBox run={run} issue={issueRef(r)} onChanged={onChanged} />}
    </div>
  );
}

/** Open and failed refinement panes; they hold no slot. */
export function RefineSection(props: { run: CoordinatorRunSummary; onOpenPty?: (ptyId: string) => void; onChanged?: () => void }) {
  const list = (props.run.refines ?? []).filter((r) => r.status !== "done");
  if (!list.length) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-caption font-semibold text-accent">Refining, no slot ({list.length})</div>
      <div className="grid gap-2 xl:grid-cols-2">
        {list.map((r) => (
          <RefineCard key={`${r.tag}#${r.number}`} refine={r} {...props} />
        ))}
      </div>
    </div>
  );
}
