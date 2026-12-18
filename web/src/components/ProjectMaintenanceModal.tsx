// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ExternalLink, GitBranch, GitMerge, GitPullRequest, Layers, Loader2, RefreshCw } from "lucide-react";
import { api } from "../api";
import type {
  BranchSyncCandidate,
  BranchSyncOutcome,
  Engine,
  EpicCloseRun,
  MaintenancePreview,
  PermissionMode,
  ProjectEpicSummary,
  ProjectRecord,
  StagingSyncInfo,
} from "../types";
import { useConfirm } from "../lib/confirm";
import { useAgentLaunch } from "../lib/agentLaunch";
import { Dialog } from "./ui/Dialog";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { Skeleton } from "./ui/Skeleton";

const branchKey = (b: { repo_path: string; branch: string }) => `${b.repo_path}::${b.branch}`;
const epicKey = (e: { github_repo: string; number: number }) => `${e.github_repo.toLowerCase()}#${e.number}`;

const SKIP_LABEL: Record<string, string> = {
  dirty: "uncommitted changes",
  main_checkout: "in main checkout",
  busy: "run or terminal open",
  up_to_date: "up to date",
};

/** One badge for a branch's last sync result, with a link to its conflict run. */
export function SyncOutcomeBadge({ outcome, onOpenRun }: { outcome: BranchSyncOutcome; onOpenRun: (id: string) => void }) {
  const tone =
    outcome.outcome === "pushed" || outcome.outcome === "synced" || outcome.outcome === "up_to_date"
      ? "bg-success/10 text-success"
      : outcome.outcome === "conflict"
        ? "bg-warning/15 text-warning"
        : outcome.outcome === "failed"
          ? "bg-danger/10 text-danger"
          : "bg-line text-fg-muted";
  const label =
    outcome.outcome === "up_to_date" ? "up to date" : outcome.outcome === "conflict" ? "conflict" : outcome.outcome;
  return (
    <span className="inline-flex items-center gap-1" title={outcome.message}>
      <span className={`rounded-full px-2 py-0.5 text-caption ${tone}`}>{label}</span>
      {outcome.run_id && (
        <button
          type="button"
          onClick={() => onOpenRun(outcome.run_id!)}
          className="hit-target inline-flex items-center gap-1 rounded px-1 text-caption text-accent hover:underline"
        >
          agent run
          <ExternalLink className="h-3 w-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

export function ProjectMaintenanceModal({
  project,
  repoPath,
  defaultEngine,
  defaultPermissionMode,
  onClose,
  onOpenRun,
  onChanged,
}: {
  project: ProjectRecord;
  /** Limit to one repo (opened from that repo's row). */
  repoPath?: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onClose: () => void;
  onOpenRun: (runId: string) => void;
  onChanged: () => void;
}) {
  const confirm = useConfirm();
  const launch = useAgentLaunch();
  const [preview, setPreview] = useState<MaintenancePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selBranches, setSelBranches] = useState<Record<string, boolean>>({});
  const [selEpics, setSelEpics] = useState<Record<string, boolean>>({});
  const [push, setPush] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, BranchSyncOutcome>>({});
  const [backmergeBusy, setBackmergeBusy] = useState<string | null>(null);
  const [backmergeDone, setBackmergeDone] = useState<Record<string, { url: string; pr_number?: number | null }>>({});
  const [epicRuns, setEpicRuns] = useState<Record<string, EpicCloseRun>>({});
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.projectMaintenancePreview(project.id, repoPath);
      setPreview(data);
      const b: Record<string, boolean> = {};
      data.branches.forEach((c) => {
        b[branchKey(c)] = !c.skip_reason;
      });
      setSelBranches(b);
      const runs: Record<string, EpicCloseRun> = {};
      data.epic_runs.forEach((r) => {
        runs[epicKey(r)] = r;
      });
      setEpicRuns(runs);
      const e: Record<string, boolean> = {};
      data.completed_epics.forEach((x) => {
        e[epicKey(x)] = !runs[epicKey(x)];
      });
      setSelEpics(e);
      setOutcomes({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, repoPath]);

  const repoCount = useMemo(() => new Set(preview?.branches.map((b) => b.repo_path) ?? []).size, [preview]);
  const chosenBranches = (preview?.branches ?? []).filter((b) => !b.skip_reason && selBranches[branchKey(b)]);
  const chosenEpics = (preview?.completed_epics ?? []).filter((e) => selEpics[epicKey(e)]);

  const syncSelected = async () => {
    if (chosenBranches.length === 0) return;
    const pushable = chosenBranches.filter((b) => b.pushed).length;
    const ok = await confirm({
      title: `Sync ${chosenBranches.length} branch${chosenBranches.length === 1 ? "" : "es"}`,
      target: repoPath ? preview?.branches[0]?.repo_name : project.name,
      body: "Brings each branch up to date with its base. Pushed branches get the base merged in, local-only branches are rebased, and nothing is force-pushed. A conflict is aborted and handed to a queued agent run, which resolves it, runs the checks and commits without pushing.",
      details: [
        { label: "Branches", value: chosenBranches.map((b) => b.branch).join(", ") },
        {
          label: "Push",
          value: push ? `yes, ${pushable} branch${pushable === 1 ? "" : "es"} that exist on origin` : "no",
        },
      ],
      confirmLabel: push && pushable > 0 ? "Sync and push" : "Sync",
      focusCancel: push && pushable > 0,
    });
    if (!ok) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await api.projectSyncBranches(project.id, {
        targets: chosenBranches.map((b) => ({ repo_path: b.repo_path, branch: b.branch })),
        push,
        engine: defaultEngine,
        permission_mode: defaultPermissionMode,
      });
      const next: Record<string, BranchSyncOutcome> = {};
      res.outcomes.forEach((o) => {
        next[branchKey(o)] = o;
      });
      setOutcomes((prev) => ({ ...prev, ...next }));
      setSelBranches((prev) => {
        const copy = { ...prev };
        res.outcomes.forEach((o) => {
          copy[branchKey(o)] = false;
        });
        return copy;
      });
      const conflicts = res.outcomes.filter((o) => o.outcome === "conflict").length;
      const failed = res.outcomes.filter((o) => o.outcome === "failed").length;
      const good = res.outcomes.length - conflicts - failed;
      setNotice({
        kind: failed > 0 ? "err" : "ok",
        text: `${good} synced${conflicts ? ` · ${conflicts} conflict${conflicts === 1 ? "" : "s"} queued for an agent` : ""}${failed ? ` · ${failed} failed` : ""}`,
      });
      onChanged();
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSyncing(false);
    }
  };

  const backmerge = async (s: StagingSyncInfo) => {
    const ok = await confirm({
      title: `Open back-merge PR`,
      target: s.repo_name,
      body: `Opens a pull request from ${s.base_branch} into ${s.head_branch} on GitHub, bringing ${s.behind} commit${s.behind === 1 ? "" : "s"} back into ${s.head_branch}.`,
      confirmLabel: "Open PR",
      focusCancel: true,
    });
    if (!ok) return;
    setBackmergeBusy(s.repo_path);
    setNotice(null);
    try {
      const res = await api.projectBackmerge(project.id, s.repo_path);
      setBackmergeDone((prev) => ({ ...prev, [s.repo_path]: res }));
      setNotice({ kind: "ok", text: res.created ? `Opened ${res.url}` : `A back-merge PR is already open: ${res.url}` });
      onChanged();
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBackmergeBusy(null);
    }
  };

  const closeEpics = async (epics: ProjectEpicSummary[]) => {
    if (epics.length === 0) return;
    const title = epics.length === 1 ? `Close epic #${epics[0].number}` : `Close ${epics.length} completed epics`;
    const run = await launch({
      title,
      mode: defaultPermissionMode,
      skillOrPrompt: "Drafts a closing summary for each epic, asks you to approve it in the run, then comments and closes.",
      args: epics.map((e) => `${e.github_repo}#${e.number}`).join(", "),
      repo: project.name,
      engine: defaultEngine,
      start: (override) =>
        api.projectCloseEpics(project.id, {
          epics: epics.map((e) => ({ github_repo: e.github_repo, number: e.number })),
          engine: override ? override.engine : defaultEngine,
          permission_mode: defaultPermissionMode,
        }),
    });
    if (!run) return;
    const now = new Date().toISOString();
    setEpicRuns((prev) => {
      const copy = { ...prev };
      epics.forEach((e) => {
        copy[epicKey(e)] = { github_repo: e.github_repo, number: e.number, run_id: run.id, at: now };
      });
      return copy;
    });
    setSelEpics({});
    onChanged();
  };

  const row = "rounded-lg border border-line bg-surface/60 px-3 py-2";

  return (
    <Dialog
      open
      onClose={onClose}
      label={repoPath && preview?.branches[0] ? `Maintenance: ${preview.branches[0].repo_name}` : "Project maintenance"}
      variant="modal"
      className="max-w-3xl"
      footer={
        <>
          <PermissionModeChip mode={defaultPermissionMode} />
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || syncing}
            className="hit-target inline-flex items-center gap-1.5 rounded-lg px-3 text-caption text-fg-muted hover:bg-line disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
            Refresh
          </button>
          <button type="button" onClick={onClose} className="hit-target rounded-lg px-3 text-caption text-fg-muted hover:bg-line">
            Close
          </button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        {loading ? (
          <div className="space-y-2">
            <p className="text-caption text-fg-muted">Fetching from origin and reading branches, PRs and epics…</p>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 text-caption text-danger">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {error}
          </div>
        ) : preview ? (
          <>
            {preview.errors.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
                {preview.errors.map((e) => (
                  <li key={e} className="break-words">
                    {e}
                  </li>
                ))}
              </ul>
            )}
            {notice && (
              <div
                role="status"
                className={`rounded-lg border px-3 py-2 text-caption break-words ${
                  notice.kind === "err" ? "border-danger/40 bg-danger/10 text-danger" : "border-success/30 bg-success/10 text-success"
                }`}
              >
                {notice.text}
              </div>
            )}

            {/* Branches */}
            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 text-body font-semibold text-fg">
                  <GitBranch className="h-4 w-4 text-accent" aria-hidden />
                  Branch sync
                </h4>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="hit-target inline-flex cursor-pointer items-center gap-2 text-caption text-fg">
                    <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} className="rounded border-line bg-raised" />
                    Push after a clean sync
                  </label>
                  <button
                    type="button"
                    onClick={() => void syncSelected()}
                    disabled={syncing || chosenBranches.length === 0}
                    className="hit-target inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
                  >
                    {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <GitMerge className="h-3.5 w-3.5" aria-hidden />}
                    Sync {chosenBranches.length || ""}
                  </button>
                </div>
              </div>
              {preview.branches.length === 0 ? (
                <p className="text-caption text-fg-muted">No feature branches with a worktree, open PR or unmerged commits.</p>
              ) : (
                <ul className="space-y-1.5">
                  {preview.branches.map((b: BranchSyncCandidate) => {
                    const k = branchKey(b);
                    const res = outcomes[k] ?? b.last_outcome ?? null;
                    return (
                      <li key={k} className={`${row} flex flex-wrap items-center gap-x-3 gap-y-1`}>
                        <label className="hit-target inline-flex min-w-0 basis-full cursor-pointer items-center gap-2 sm:basis-auto sm:flex-1">
                          <input
                            type="checkbox"
                            disabled={!!b.skip_reason || syncing}
                            checked={!b.skip_reason && !!selBranches[k]}
                            onChange={(e) => setSelBranches((p) => ({ ...p, [k]: e.target.checked }))}
                            className="rounded border-line bg-raised"
                            aria-label={`Sync ${b.branch}`}
                          />
                          {repoCount > 1 && <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">{b.repo_name}</span>}
                          <span className="truncate font-mono text-caption text-fg">{b.branch}</span>
                          <span className="shrink-0 text-caption text-fg-muted">→ {b.base}</span>
                        </label>
                        <span className="text-caption tabular-nums text-fg-muted">
                          <span className={b.behind > 0 ? "text-warning" : ""}>{b.behind} behind</span> · {b.ahead} ahead
                        </span>
                        <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted" title={b.pushed ? "On origin: base is merged in" : "Local only: rebased onto base"}>
                          {b.strategy}
                        </span>
                        {b.pr_number != null && (
                          <span className={`inline-flex items-center gap-1 text-caption ${b.pr_conflicting ? "text-warning" : "text-fg-muted"}`}>
                            <GitPullRequest className="h-3 w-3" aria-hidden />#{b.pr_number}
                            {b.pr_conflicting ? " conflicting" : ""}
                          </span>
                        )}
                        {b.skip_reason && b.skip_reason !== "up_to_date" && (!res || res.outcome === "skipped") && (
                          <span className="rounded-full bg-line px-2 py-0.5 text-caption text-fg-muted">
                            {SKIP_LABEL[b.skip_reason] ?? b.skip_reason}, skipped
                          </span>
                        )}
                        {res && res.outcome !== "skipped" && <SyncOutcomeBadge outcome={res} onOpenRun={onOpenRun} />}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Staging behind main */}
            {preview.staging.length > 0 && (
              <section className="space-y-2">
                <h4 className="flex items-center gap-2 text-body font-semibold text-fg">
                  <GitMerge className="h-4 w-4 text-accent" aria-hidden />
                  Staging behind main
                </h4>
                <ul className="space-y-1.5">
                  {preview.staging.map((s) => {
                    const done = backmergeDone[s.repo_path];
                    const url = done?.url ?? s.open_pr_url;
                    const num = done?.pr_number ?? s.open_pr;
                    return (
                      <li key={s.repo_path} className={`${row} flex flex-wrap items-center justify-between gap-2`}>
                        <span className="text-caption text-fg">
                          {repoCount > 1 || !repoPath ? <span className="font-semibold">{s.repo_name}: </span> : null}
                          <span className="font-mono">{s.head_branch}</span> is missing {s.behind} commit{s.behind === 1 ? "" : "s"} from{" "}
                          <span className="font-mono">{s.base_branch}</span>
                        </span>
                        {url ? (
                          <a href={url} target="_blank" rel="noreferrer" className="hit-target inline-flex items-center gap-1 text-caption text-accent hover:underline">
                            PR #{num} open
                            <ExternalLink className="h-3 w-3" aria-hidden />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void backmerge(s)}
                            disabled={backmergeBusy !== null || !s.github_repo}
                            className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
                          >
                            {backmergeBusy === s.repo_path ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <GitPullRequest className="h-3 w-3" aria-hidden />}
                            Open back-merge PR
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* Completed epics */}
            {!repoPath && (
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="flex items-center gap-2 text-body font-semibold text-fg">
                    <Layers className="h-4 w-4 text-accent" aria-hidden />
                    Completed epics
                  </h4>
                  <button
                    type="button"
                    onClick={() => void closeEpics(chosenEpics)}
                    disabled={chosenEpics.length === 0}
                    className="hit-target inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                    Close {chosenEpics.length || ""}
                  </button>
                </div>
                {preview.completed_epics.length === 0 ? (
                  <p className="text-caption text-fg-muted">No open epic has all its sub-issues closed.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {preview.completed_epics.map((e) => {
                      const k = epicKey(e);
                      const run = epicRuns[k];
                      return (
                        <li key={k} className={`${row} flex flex-wrap items-center gap-x-3 gap-y-1`}>
                          <label className="hit-target inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              checked={!!selEpics[k]}
                              onChange={(ev) => setSelEpics((p) => ({ ...p, [k]: ev.target.checked }))}
                              className="rounded border-line bg-raised"
                              aria-label={`Close epic #${e.number}`}
                            />
                            <span className="font-mono text-caption text-fg-muted">#{e.number}</span>
                            <span className="truncate text-caption text-fg">{e.title}</span>
                          </label>
                          <span className="text-caption text-success tabular-nums">
                            {e.completed_children}/{e.total_children} done
                          </span>
                          {run && (
                            <button
                              type="button"
                              onClick={() => onOpenRun(run.run_id)}
                              className="hit-target inline-flex items-center gap-1 rounded px-1 text-caption text-accent hover:underline"
                            >
                              closing run
                              <ExternalLink className="h-3 w-3" aria-hidden />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
