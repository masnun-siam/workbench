import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  HardDrive,
  Layers,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Rocket,
  Scissors,
  ShieldAlert,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  CleanupPreviewResponse,
  CleanupRunResult,
  Engine,
  GitHubPr,
  PermissionMode,
  ProjectCleanupConfig,
  ProjectEpicSummary,
  ProjectRecord,
  RepoSummaryInfo,
} from "../types";
import { CoordinatorRunControls, NewCoordinatorModal } from "./CoordinatorControls";
import SearchableSelect from "./SearchableSelect";
import Select from "./Select";

interface ProjectSummaryPanelProps {
  project: ProjectRecord;
  projects: ProjectRecord[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onSelectEpic: (epic: ProjectEpicSummary) => void;
  onOpenEpicDetail: (epic: ProjectEpicSummary) => void;
  onOpenCoordinator: () => void;
  onOpenPrReview: () => void;
  onOpenRun: (runId: string) => void;
  onOpenPty: (ptyId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function prCiFailing(pr: GitHubPr): boolean {
  const rollup = pr.statusCheckRollup;
  if (!Array.isArray(rollup)) return false;
  return rollup.some((c) => {
    const concl = String(c.conclusion || "").toUpperCase();
    const state = String(c.state || "").toUpperCase();
    return concl === "FAILURE" || concl === "ERROR" || concl === "TIMED_OUT" || state === "FAILURE" || state === "ERROR";
  });
}

export function ProjectSummaryPanel({
  project,
  projects,
  defaultEngine,
  defaultPermissionMode,
  onSelectEpic,
  onOpenEpicDetail,
  onOpenCoordinator,
  onOpenPrReview,
  onOpenRun,
  onOpenPty,
}: ProjectSummaryPanelProps) {
  const qc = useQueryClient();
  const [gitBusyKey, setGitBusyKey] = useState<string | null>(null);
  const [gitNotice, setGitNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [releaseModal, setReleaseModal] = useState<{ open: boolean; repoPath?: string }>({ open: false });
  const [showCleanupModal, setShowCleanupModal] = useState(false);
  const [showNewCoordinator, setShowNewCoordinator] = useState(false);

  const summaryQ = useQuery({
    queryKey: ["project-summary", project.id],
    queryFn: () => api.projectSummary(project.id),
    refetchInterval: 15000,
  });

  const epicsQ = useQuery({
    queryKey: ["project-epics", project.id],
    queryFn: () => api.projectEpics(project.id),
    staleTime: 60000,
  });

  const prsQ = useQuery({
    queryKey: ["project-prs-summary", project.id],
    queryFn: () => api.projectPrs(project.id, "open"),
    staleTime: 60000,
  });

  useEffect(() => {
    setGitNotice(null);
  }, [project.id]);

  const summary = summaryQ.data;
  const repos = summary?.repos ?? [];
  const coordinators = summary?.coordinators ?? [];
  const activeRuns = summary?.active_runs ?? [];
  const activePtys = summary?.active_pty_sessions ?? [];
  const epics = epicsQ.data ?? [];
  const openPrs = prsQ.data ?? [];

  const liveCoordinators = useMemo(
    () => coordinators.filter((c) => c.is_live),
    [coordinators]
  );
  const lastDrainedCoordinator = useMemo(
    () => coordinators.find((c) => !c.is_live) || null,
    [coordinators]
  );

  const prStats = useMemo(() => {
    let failing = 0;
    let awaitingReview = 0;
    let readyToMerge = 0;
    for (const pr of openPrs) {
      const ciBad = prCiFailing(pr);
      if (ciBad) failing += 1;
      if (!pr.isDraft && pr.reviewDecision === "APPROVED" && !ciBad && pr.mergeable !== "CONFLICTING") {
        readyToMerge += 1;
      } else if (!pr.isDraft && pr.reviewDecision !== "APPROVED") {
        awaitingReview += 1;
      }
    }
    return { total: openPrs.length, failing, awaitingReview, readyToMerge };
  }, [openPrs]);

  const refreshAll = () => {
    summaryQ.refetch();
    epicsQ.refetch();
    prsQ.refetch();
  };

  const runGitAction = async (
    repo: RepoSummaryInfo,
    action: "fetch" | "pull" | "checkout" | "prune_worktrees",
    branch?: string
  ) => {
    const key = `${repo.path}:${action}`;
    setGitBusyKey(key);
    setGitNotice(null);
    try {
      const res = await api.projectGitAction(project.id, {
        repo_path: repo.path,
        action,
        branch,
      });
      setGitNotice({ kind: "ok", text: `${repo.name}: ${res.output || `${action} succeeded`}` });
      await qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
      await qc.invalidateQueries({ queryKey: ["project-git", project.id] });
    } catch (e) {
      setGitNotice({ kind: "err", text: `${repo.name}: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setGitBusyKey(null);
    }
  };

  const openRepoTerminal = async (repo: RepoSummaryInfo) => {
    const key = `${repo.path}:terminal`;
    setGitBusyKey(key);
    setGitNotice(null);
    try {
      const pty = await api.createPtySession({
        cwd: repo.path,
        command: "shell",
        name: repo.name,
      });
      await qc.invalidateQueries({ queryKey: ["pty-sessions"] });
      await qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
      onOpenPty(pty.id);
    } catch (e) {
      setGitNotice({ kind: "err", text: `Failed to open terminal: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setGitBusyKey(null);
    }
  };

  const codeRepos = useMemo(() => {
    const nonDocs = repos.filter((r) => !r.is_docs_repo && r.exists);
    return nonDocs.length > 0 ? nonDocs : repos.filter((r) => r.exists);
  }, [repos]);

  const totalEpicChildren = useMemo(
    () =>
      epics.reduce(
        (acc, e) => ({
          total: acc.total + e.total_children,
          done: acc.done + e.completed_children,
          open: acc.open + e.open_children,
        }),
        { total: 0, done: 0, open: 0 }
      ),
    [epics]
  );

  return (
    <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 space-y-4">
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setReleaseModal({ open: true, repoPath: codeRepos[0]?.path })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors"
          >
            <Rocket className="h-3.5 w-3.5" />
            Start Release
          </button>
          <button
            onClick={() => setShowCleanupModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            Cleanup
          </button>
        </div>

        <button
          onClick={refreshAll}
          disabled={summaryQ.isFetching || epicsQ.isFetching || prsQ.isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              summaryQ.isFetching || epicsQ.isFetching || prsQ.isFetching ? "animate-spin" : ""
            }`}
          />
          Refresh
        </button>
      </div>

      {gitNotice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            gitNotice.kind === "err"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          <span className="truncate">{gitNotice.text}</span>
          <button onClick={() => setGitNotice(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Row: Open Epics + Open PRs Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Open Epics Card (2 cols) */}
        <section className="lg:col-span-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-indigo-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Open Epics
              </h3>
              {!epicsQ.isLoading && (
                <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                  {epics.length}
                </span>
              )}
            </div>
            {!epicsQ.isLoading && totalEpicChildren.total > 0 && (
              <span className="text-[11px] text-zinc-400">
                <span className="text-emerald-400 font-medium">{totalEpicChildren.done} done</span>
                {" · "}
                <span className="text-zinc-300 font-medium">{totalEpicChildren.open} open</span>
                {" of "}
                {totalEpicChildren.total}
              </span>
            )}
          </div>

          {epicsQ.isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((i) => (
                <div key={i} className="h-12 rounded-lg bg-zinc-800/50 animate-pulse" />
              ))}
            </div>
          ) : epicsQ.isError ? (
            <div className="flex items-center gap-2 text-xs text-rose-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{(epicsQ.error as Error)?.message || "Failed to load epics"}</span>
            </div>
          ) : epics.length === 0 ? (
            <p className="text-xs text-zinc-500 py-2">No open epics found for this project.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {epics.map((epic) => {
                const pct =
                  epic.total_children > 0
                    ? Math.round((epic.completed_children / epic.total_children) * 100)
                    : 0;
                return (
                  <div
                    key={`${epic.github_repo}#${epic.number}`}
                    className="group rounded-lg border border-zinc-800 bg-zinc-950/60 hover:border-indigo-500/40 px-3 py-2.5 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        onClick={() => onSelectEpic(epic)}
                        className="flex-1 min-w-0 text-left"
                        title="Filter Issues tab to this epic's children"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] text-zinc-500">#{epic.number}</span>
                          {project.kind === "product_docs" && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                              {epic.github_repo.split("/")[1] || epic.github_repo}
                            </span>
                          )}
                          <span className="text-xs font-medium text-zinc-200 group-hover:text-white truncate">
                            {epic.title}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2.5">
                          <div className="h-1.5 flex-1 rounded-full bg-zinc-800 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
                            {epic.total_children > 0 ? (
                              <>
                                <span className="text-emerald-400">{epic.completed_children}</span>/{epic.total_children} done ·{" "}
                                <span className="text-zinc-300">{epic.open_children}</span> left
                              </>
                            ) : (
                              "No linked children"
                            )}
                          </span>
                        </div>
                      </button>
                      <button
                        onClick={() => onOpenEpicDetail(epic)}
                        title="Open epic details"
                        className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Open PRs Snapshot Card (1 col) */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequest className="h-4 w-4 text-emerald-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  Open PRs
                </h3>
              </div>
              <button
                onClick={onOpenPrReview}
                className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300"
              >
                Open PRs
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>

            {prsQ.isLoading ? (
              <div className="grid grid-cols-2 gap-2">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-12 rounded-lg bg-zinc-800/50 animate-pulse" />
                ))}
              </div>
            ) : prsQ.isError ? (
              <p className="text-xs text-rose-400">Failed to load PRs.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                  <div className="text-lg font-semibold text-zinc-100 tabular-nums">{prStats.total}</div>
                  <div className="text-[11px] text-zinc-500">Total open</div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                  <div className={`text-lg font-semibold tabular-nums ${prStats.readyToMerge > 0 ? "text-emerald-400" : "text-zinc-400"}`}>
                    {prStats.readyToMerge}
                  </div>
                  <div className="text-[11px] text-zinc-500">Ready to merge</div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                  <div className={`text-lg font-semibold tabular-nums ${prStats.awaitingReview > 0 ? "text-amber-400" : "text-zinc-400"}`}>
                    {prStats.awaitingReview}
                  </div>
                  <div className="text-[11px] text-zinc-500">Awaiting review</div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                  <div className={`text-lg font-semibold tabular-nums ${prStats.failing > 0 ? "text-rose-400" : "text-zinc-400"}`}>
                    {prStats.failing}
                  </div>
                  <div className="text-[11px] text-zinc-500">CI failing</div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Middle Row: Running Coordinator + Active Runs & Sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Coordinator Status Card */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio className={`h-4 w-4 ${liveCoordinators.length > 0 ? "text-emerald-400" : "text-zinc-500"}`} />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Coordinator
              </h3>
              {liveCoordinators.length > 0 && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  {liveCoordinators.length} live
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowNewCoordinator(true)}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
              >
                <Play className="h-3 w-3 text-indigo-400" />
                Start
              </button>
              <button
                onClick={onOpenCoordinator}
                className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300"
              >
                Open
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {summaryQ.isLoading ? (
            <div className="h-16 rounded-lg bg-zinc-800/50 animate-pulse" />
          ) : liveCoordinators.length === 0 ? (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">No active coordinator running for this project.</p>
              {lastDrainedCoordinator && (
                <button
                  onClick={onOpenCoordinator}
                  className="w-full text-left rounded-lg border border-zinc-800/80 bg-zinc-950/50 px-3 py-2 text-[11px] text-zinc-400 hover:border-zinc-700"
                >
                  Last run: <span className="text-zinc-300 font-mono">{lastDrainedCoordinator.id}</span> ·{" "}
                  {lastDrainedCoordinator.loop_state} ·{" "}
                  {lastDrainedCoordinator.issues.filter((i) => i.section === "done").length} done
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {liveCoordinators.map((run) => {
                const needsYou = run.issues.filter((i) => i.needs_you);
                return (
                  <div
                    key={`${run.repo_dir}/${run.id}`}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium uppercase ${
                            run.loop_state === "paused"
                              ? "bg-amber-500/15 text-amber-300"
                              : "bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {run.loop_state}
                        </span>
                        <span className="text-xs font-medium text-zinc-200 truncate">
                          {run.repo || run.repo_dir}
                        </span>
                        <span className="text-[11px] text-zinc-500 tabular-nums">
                          {run.issues.filter((i) => i.holds_slot).length} active · {run.queue.length} queued ·{" "}
                          {run.issues.filter((i) => i.section === "done").length} done
                        </span>
                      </div>
                      <CoordinatorRunControls
                        run={run}
                        onChanged={() => qc.invalidateQueries({ queryKey: ["project-summary", project.id] })}
                      />
                    </div>

                    {needsYou.length > 0 && (
                      <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">
                            Needs you: {needsYou.map((i) => `#${i.number}`).join(", ")}
                          </span>
                        </div>
                        <button
                          onClick={onOpenCoordinator}
                          className="shrink-0 font-medium text-amber-300 hover:underline"
                        >
                          Inspect
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Active Runs & Sessions Card */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-sky-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Active Runs & Sessions
              </h3>
              <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                {activeRuns.length + activePtys.filter((p) => !p.run_id).length}
              </span>
            </div>
          </div>

          {summaryQ.isLoading ? (
            <div className="h-16 rounded-lg bg-zinc-800/50 animate-pulse" />
          ) : activeRuns.length === 0 && activePtys.length === 0 ? (
            <p className="text-xs text-zinc-500">No active runs or terminals in this project.</p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {activeRuns.map((r) => (
                <button
                  key={r.id}
                  onClick={() => onOpenRun(r.id)}
                  className="w-full flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 hover:border-sky-500/40 px-3 py-2 text-left transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-zinc-200 truncate">{r.title}</div>
                    <div className="text-[11px] text-zinc-500 truncate">
                      {r.engine} · {r.activity || r.status}
                    </div>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                </button>
              ))}
              {activePtys
                .filter((p) => !p.run_id)
                .map((p) => (
                  <button
                    key={p.id}
                    onClick={() => onOpenPty(p.id)}
                    className="w-full flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 hover:border-sky-500/40 px-3 py-2 text-left transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TerminalIcon className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-200 truncate">
                          {p.name || p.command}
                        </div>
                        <div className="text-[11px] text-zinc-500 font-mono truncate">{p.cwd}</div>
                      </div>
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                  </button>
                ))}
            </div>
          )}
        </section>
      </div>

      {/* Git Status & Release Readiness Card */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Git Status & Release Readiness
            </h3>
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-400">
              {repos.length} {repos.length === 1 ? "repo" : "repos"}
            </span>
          </div>
        </div>

        {summaryQ.isLoading ? (
          <div className="h-20 rounded-lg bg-zinc-800/50 animate-pulse" />
        ) : repos.length === 0 ? (
          <p className="text-xs text-zinc-500">No local repositories resolved.</p>
        ) : (
          <div className="space-y-2.5">
            {repos.map((repo) => {
              const git = repo.git;
              const dirty = git?.dirty_count ?? 0;
              const wtCount = git?.worktrees?.length ?? 0;
              const rr = repo.release_readiness;
              const busyFetch = gitBusyKey === `${repo.path}:fetch`;
              const busyPull = gitBusyKey === `${repo.path}:pull`;
              const busyCheckout = gitBusyKey === `${repo.path}:checkout`;
              const busyPrune = gitBusyKey === `${repo.path}:prune_worktrees`;
              const busyTerm = gitBusyKey === `${repo.path}:terminal`;

              return (
                <div
                  key={repo.path}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="text-xs font-semibold text-zinc-100">{repo.name}</span>
                      {repo.role && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {repo.role}
                        </span>
                      )}
                      {!repo.exists ? (
                        <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                          missing on disk
                        </span>
                      ) : (
                        <>
                          {git?.branch && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-200">
                              <GitBranch className="h-3 w-3 text-emerald-400" />
                              {git.branch}
                            </span>
                          )}
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] ${
                              dirty > 0
                                ? "bg-amber-500/15 text-amber-300"
                                : "bg-emerald-500/10 text-emerald-400"
                            }`}
                          >
                            {dirty > 0 ? `${dirty} dirty` : "clean"}
                          </span>
                          {wtCount > 1 && (
                            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                              {wtCount} worktrees
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    {/* Release readiness pill */}
                    {rr && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            rr.behind > 0
                              ? "bg-amber-500/15 text-amber-300"
                              : rr.ahead > 0
                                ? "bg-indigo-500/15 text-indigo-300"
                                : "bg-zinc-800 text-zinc-400"
                          }`}
                        >
                          {rr.head_branch} → {rr.base_branch}: {rr.ahead} ahead
                          {rr.behind > 0 ? ` · ${rr.behind} behind` : ""}
                        </span>
                        {rr.ahead > 0 && !repo.is_docs_repo && (
                          <button
                            onClick={() => setReleaseModal({ open: true, repoPath: repo.path })}
                            className="inline-flex items-center gap-1 rounded-md bg-indigo-600/80 hover:bg-indigo-500 px-2 py-0.5 text-[11px] font-medium text-white"
                          >
                            <Rocket className="h-3 w-3" />
                            Release
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Git actions bar */}
                  {repo.exists && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        onClick={() => runGitAction(repo, "fetch")}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {busyFetch ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Fetch
                      </button>
                      <button
                        onClick={() => runGitAction(repo, "pull")}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                        title="git pull --ff-only"
                      >
                        {busyPull ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ArrowDownToLine className="h-3 w-3" />
                        )}
                        Pull
                      </button>

                      {/* Branch switcher */}
                      <div
                        className={`w-44 ${
                          dirty > 0 || gitBusyKey !== null || repo.branches.length === 0
                            ? "opacity-50 pointer-events-none"
                            : ""
                        }`}
                        title={
                          dirty > 0
                            ? `Working tree has ${dirty} uncommitted changes`
                            : "Switch branch"
                        }
                      >
                        <SearchableSelect
                          value={git?.branch || ""}
                          onChange={(b) => {
                            if (dirty > 0 || gitBusyKey !== null) return;
                            if (b && b !== git?.branch) {
                              runGitAction(repo, "checkout", b);
                            }
                          }}
                          options={repo.branches.map((b) => ({ value: b, label: b }))}
                          placeholder={busyCheckout ? "Switching…" : "Switch branch"}
                          size="xs"
                        />
                      </div>

                      <button
                        onClick={() => runGitAction(repo, "prune_worktrees")}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                        title="git worktree prune"
                      >
                        {busyPrune ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Scissors className="h-3 w-3" />
                        )}
                        Prune worktrees
                      </button>

                      <button
                        onClick={() => openRepoTerminal(repo)}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {busyTerm ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <TerminalIcon className="h-3 w-3" />
                        )}
                        Open terminal
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Start Release Modal */}
      {releaseModal.open && (
        <StartReleaseModal
          project={project}
          repos={codeRepos}
          initialRepoPath={releaseModal.repoPath}
          defaultEngine={defaultEngine}
          defaultPermissionMode={defaultPermissionMode}
          onClose={() => setReleaseModal({ open: false })}
          onLaunched={(runId) => {
            setReleaseModal({ open: false });
            onOpenRun(runId);
          }}
        />
      )}

      {/* Cleanup Modal */}
      {showCleanupModal && (
        <ProjectCleanupModal
          project={project}
          onClose={() => setShowCleanupModal(false)}
          onCleaned={() => {
            qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
            qc.invalidateQueries({ queryKey: ["project-issues", project.id] });
            qc.invalidateQueries({ queryKey: ["project-epics", project.id] });
          }}
        />
      )}

      {/* Start Coordinator Modal */}
      {showNewCoordinator && (
        <NewCoordinatorModal
          projects={projects}
          defaultProjectId={project.id}
          onClose={() => setShowNewCoordinator(false)}
          onCreated={() => {
            setShowNewCoordinator(false);
            qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
            onOpenCoordinator();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Start Release Pre-flight Modal
// ---------------------------------------------------------------------------

function StartReleaseModal({
  project,
  repos,
  initialRepoPath,
  defaultEngine,
  defaultPermissionMode,
  onClose,
  onLaunched,
}: {
  project: ProjectRecord;
  repos: RepoSummaryInfo[];
  initialRepoPath?: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onClose: () => void;
  onLaunched: (runId: string) => void;
}) {
  const [repoPath, setRepoPath] = useState(initialRepoPath || repos[0]?.path || project.path);
  const selectedRepo = repos.find((r) => r.path === repoPath) || repos[0];
  const [dryRun, setDryRun] = useState(false);
  const [headBranch, setHeadBranch] = useState(selectedRepo?.release_readiness?.head_branch || "staging");
  const [baseBranch, setBaseBranch] = useState(selectedRepo?.release_readiness?.base_branch || "master");
  const [notes, setNotes] = useState("");
  const [engine, setEngine] = useState<Engine>(defaultEngine);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const r = repos.find((x) => x.path === repoPath);
    if (r?.release_readiness) {
      setHeadBranch(r.release_readiness.head_branch);
      setBaseBranch(r.release_readiness.base_branch);
    }
  }, [repoPath, repos]);

  const handleLaunch = async () => {
    setLaunching(true);
    setError("");
    try {
      const parts: string[] = [];
      if (dryRun) parts.push("--dry-run");
      if (headBranch.trim() && headBranch.trim() !== "staging") {
        parts.push(`head=${headBranch.trim()}`);
      }
      if (baseBranch.trim() && baseBranch.trim() !== "master") {
        parts.push(`base=${baseBranch.trim()}`);
      }
      if (notes.trim()) {
        parts.push(notes.trim());
      }
      const prompt = parts.join(" ");
      const run = await api.createRun({
        project_id: project.id,
        repo_path: repoPath,
        skill_id: "release-pr",
        prompt,
        engine,
        permission_mode: defaultPermissionMode,
        title: `Release ${selectedRepo?.name || project.name}${dryRun ? " (dry-run)" : ""}`,
      });
      onLaunched(run.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Rocket className="h-4 w-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-zinc-100">Start Release (/release-pr)</h3>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          {repos.length > 1 && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Repository</span>
              <Select
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-100"
              >
                {repos.map((r) => (
                  <option key={r.path} value={r.path}>
                    {r.name}
                    {r.release_readiness
                      ? ` (${r.release_readiness.ahead} ahead)`
                      : ""}
                  </option>
                ))}
              </Select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Head branch</span>
              <input
                value={headBranch}
                onChange={(e) => setHeadBranch(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Base branch</span>
              <input
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-zinc-400">
              Partial release / extra instructions (optional)
            </span>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder='e.g. "skip billing changes"'
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600"
            />
          </label>

          <div className="flex items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-900"
              />
              Dry run (`--dry-run`, no GitHub/Slack changes)
            </label>

            <Select
              value={engine}
              onChange={(e) => setEngine(e.target.value as Engine)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
            >
              <option value="claude">Claude</option>
              <option value="agy">Agy</option>
            </Select>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            onClick={handleLaunch}
            disabled={launching}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
            Launch Release
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Project Cleanup Preview-then-Confirm Modal
// ---------------------------------------------------------------------------

const ECOSYSTEM_KEYS: { key: keyof ProjectCleanupConfig; eco: string; label: string }[] = [
  { key: "clean_node", eco: "node", label: "Node" },
  { key: "clean_flutter", eco: "flutter", label: "Flutter" },
  { key: "clean_rust", eco: "rust", label: "Rust" },
  { key: "clean_gradle", eco: "gradle", label: "Gradle" },
  { key: "clean_php", eco: "php", label: "PHP" },
  { key: "clean_python", eco: "python", label: "Python" },
];

function ProjectCleanupModal({
  project,
  onClose,
  onCleaned,
}: {
  project: ProjectRecord;
  onClose: () => void;
  onCleaned: () => void;
}) {
  const [preview, setPreview] = useState<CleanupPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [savingCfg, setSavingCfg] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CleanupRunResult | null>(null);

  const [selectedWorktrees, setSelectedWorktrees] = useState<Record<string, boolean>>({});
  const [selectedIssues, setSelectedIssues] = useState<Record<string, boolean>>({});
  const [selectedCaches, setSelectedCaches] = useState<Record<string, boolean>>({});

  const loadPreview = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.projectCleanupPreview(project.id);
      setPreview(data);
      const wtMap: Record<string, boolean> = {};
      data.worktrees.forEach((w) => {
        wtMap[w.worktree_path] = w.safe_to_remove;
      });
      setSelectedWorktrees(wtMap);

      const issMap: Record<string, boolean> = {};
      data.issues.forEach((i) => {
        issMap[`${i.github_repo}#${i.issue_number}`] = true;
      });
      setSelectedIssues(issMap);

      const cacheMap: Record<string, boolean> = {};
      data.caches.forEach((c) => {
        cacheMap[c.id] = c.allowed_by_config;
      });
      setSelectedCaches(cacheMap);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPreview();
  }, [project.id]);

  const updateConfig = async (next: ProjectCleanupConfig) => {
    setSavingCfg(true);
    try {
      const saved = await api.updateProjectCleanupConfig(project.id, next);
      setPreview((prev) => {
        if (!prev) return prev;
        const updatedCaches = prev.caches.map((c) => {
          const ecoEntry = ECOSYSTEM_KEYS.find((e) => e.eco === c.ecosystem);
          const allowed = saved.allow_library_cleanup && (ecoEntry ? Boolean(saved[ecoEntry.key]) : false);
          return { ...c, allowed_by_config: allowed };
        });
        const nextSel: Record<string, boolean> = {};
        updatedCaches.forEach((c) => {
          nextSel[c.id] = c.allowed_by_config;
        });
        setSelectedCaches(nextSel);
        return { ...prev, config: saved, caches: updatedCaches };
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingCfg(false);
    }
  };

  const selectedBytes = useMemo(() => {
    if (!preview) return 0;
    const wt = preview.worktrees
      .filter((w) => selectedWorktrees[w.worktree_path])
      .reduce((s, w) => s + w.size_bytes, 0);
    const cache = preview.caches
      .filter((c) => c.allowed_by_config && selectedCaches[c.id])
      .reduce((s, c) => s + c.size_bytes, 0);
    return wt + cache;
  }, [preview, selectedWorktrees, selectedCaches]);

  const selectedCount = useMemo(() => {
    if (!preview) return 0;
    const wt = preview.worktrees.filter((w) => selectedWorktrees[w.worktree_path]).length;
    const iss = preview.issues.filter((i) => selectedIssues[`${i.github_repo}#${i.issue_number}`]).length;
    const cache = preview.caches.filter((c) => c.allowed_by_config && selectedCaches[c.id]).length;
    return wt + iss + cache;
  }, [preview, selectedWorktrees, selectedIssues, selectedCaches]);

  const handleRunCleanup = async () => {
    if (!preview) return;
    setRunning(true);
    setError("");
    try {
      const res = await api.projectCleanupRun(project.id, {
        worktrees: preview.worktrees
          .filter((w) => selectedWorktrees[w.worktree_path])
          .map((w) => ({
            repo_path: w.repo_path,
            worktree_path: w.worktree_path,
            branch: w.branch,
            force: !w.safe_to_remove,
          })),
        issues: preview.issues
          .filter((i) => selectedIssues[`${i.github_repo}#${i.issue_number}`])
          .map((i) => ({
            github_repo: i.github_repo,
            issue_number: i.issue_number,
            pr_number: i.pr_number,
          })),
        cache_ids: preview.caches
          .filter((c) => c.allowed_by_config && selectedCaches[c.id])
          .map((c) => c.id),
      });
      setResult(res);
      onCleaned();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-zinc-100">Project Cleanup — {project.name}</h3>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              Scanning merged worktrees, merged-PR issues, and project caches…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {error}
            </div>
          ) : result ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Cleanup complete — reclaimed {formatBytes(result.reclaimed_bytes)}
                </div>
                <div className="text-xs text-zinc-300 space-y-1">
                  <div>Worktrees removed: {result.removed_worktrees.length}</div>
                  <div>Issues closed: {result.closed_issues.length}</div>
                  <div>Caches cleaned: {result.cleaned_caches.length}</div>
                </div>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1">
                  <div className="font-semibold">Some items reported errors:</div>
                  {result.errors.map((err, idx) => (
                    <div key={idx} className="font-mono text-[11px]">{err}</div>
                  ))}
                </div>
              )}
            </div>
          ) : preview ? (
            <>
              {/* 1. Merged Worktrees */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Merged Worktrees ({preview.worktrees.length})
                  </h4>
                </div>
                {preview.worktrees.length === 0 ? (
                  <p className="text-xs text-zinc-500">No merged secondary worktrees found.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.worktrees.map((w) => (
                      <label
                        key={w.worktree_path}
                        className="flex items-start justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 cursor-pointer"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedWorktrees[w.worktree_path])}
                            onChange={(e) =>
                              setSelectedWorktrees((prev) => ({
                                ...prev,
                                [w.worktree_path]: e.target.checked,
                              }))
                            }
                            className="mt-0.5 rounded border-zinc-700 bg-zinc-950"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-mono text-zinc-200">{w.branch || "(detached)"}</span>
                              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                {w.pr_number ? `PR #${w.pr_number} merged` : "git merged"}
                              </span>
                              {w.dirty_count > 0 && (
                                <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                                  <ShieldAlert className="h-3 w-3" />
                                  {w.dirty_count} uncommitted
                                </span>
                              )}
                              {w.coordinator_active && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  coordinator active
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-zinc-500 font-mono truncate">{w.worktree_path}</div>
                          </div>
                        </div>
                        <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
                          {formatBytes(w.size_bytes)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Open Issues with Merged PRs */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Open Issues with Merged PRs ({preview.issues.length})
                </h4>
                {preview.issues.length === 0 ? (
                  <p className="text-xs text-zinc-500">No open issues linked to recently merged PRs.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.issues.map((i) => {
                      const key = `${i.github_repo}#${i.issue_number}`;
                      return (
                        <label
                          key={key}
                          className="flex items-start gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIssues[key])}
                            onChange={(e) =>
                              setSelectedIssues((prev) => ({ ...prev, [key]: e.target.checked }))
                            }
                            className="mt-0.5 rounded border-zinc-700 bg-zinc-950"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs text-zinc-200 truncate">
                              <span className="font-mono text-zinc-400">#{i.issue_number}</span> {i.issue_title}
                            </div>
                            <div className="text-[11px] text-emerald-400/90">
                              Merged in PR #{i.pr_number} → {i.pr_base_branch}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 3. Libraries & Build Caches */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Project Libraries & Build Caches ({preview.caches.length})
                    </h4>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={savingCfg}
                      checked={preview.config.allow_library_cleanup}
                      onChange={(e) =>
                        updateConfig({ ...preview.config, allow_library_cleanup: e.target.checked })
                      }
                      className="rounded border-zinc-700 bg-zinc-900"
                    />
                    Allow for this project
                  </label>
                </div>

                {preview.config.allow_library_cleanup && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ECOSYSTEM_KEYS.map((item) => {
                      const on = Boolean(preview.config[item.key]);
                      return (
                        <button
                          key={item.eco}
                          disabled={savingCfg}
                          onClick={() =>
                            updateConfig({ ...preview.config, [item.key]: !on })
                          }
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] border transition-colors ${
                            on
                              ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                              : "border-zinc-800 bg-zinc-900 text-zinc-500"
                          }`}
                        >
                          {on && <Check className="h-3 w-3" />}
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {preview.caches.length === 0 ? (
                  <p className="text-xs text-zinc-500">No cleanable project-local caches detected.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.caches.map((c) => (
                      <label
                        key={c.id}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                          c.allowed_by_config
                            ? "border-zinc-800 bg-zinc-900/60 cursor-pointer"
                            : "border-zinc-800/50 bg-zinc-950/40 opacity-50 cursor-not-allowed"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            disabled={!c.allowed_by_config}
                            checked={c.allowed_by_config && Boolean(selectedCaches[c.id])}
                            onChange={(e) =>
                              setSelectedCaches((prev) => ({ ...prev, [c.id]: e.target.checked }))
                            }
                            className="rounded border-zinc-700 bg-zinc-950"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-mono text-zinc-200">{c.label}</span>
                              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                {c.repo_name}
                              </span>
                            </div>
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-zinc-300 shrink-0 tabular-nums">
                          {formatBytes(c.size_bytes)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-zinc-800 bg-zinc-900/40">
          <div className="text-xs text-zinc-400">
            {result
              ? "Done"
              : `${selectedCount} selected · ~${formatBytes(selectedBytes)} reclaimable`}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800"
            >
              {result ? "Close" : "Cancel"}
            </button>
            {!result && (
              <button
                onClick={handleRunCleanup}
                disabled={loading || running || selectedCount === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Run Cleanup
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
