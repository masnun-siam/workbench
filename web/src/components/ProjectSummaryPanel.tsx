// @ui-tokens
import { useConfirm } from "../lib/confirm";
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
  GitMerge,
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
  Wrench,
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
import { dedupePrs } from "./pr/prUtils";
import SearchableSelect from "./SearchableSelect";
import Select from "./Select";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { AppLink } from "./ui/AppLink";
import { ErrorState } from "./ui/ListState";
import { ListSkeleton, Skeleton } from "./ui/Skeleton";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { useAgentLaunch } from "../lib/agentLaunch";
import { ProjectMaintenanceModal, SyncOutcomeBadge } from "./ProjectMaintenanceModal";
import { AgentPicker } from "./AgentPicker";
import { choiceFields, type AgentChoice } from "../lib/agents";

interface ProjectSummaryPanelProps {
  project: ProjectRecord;
  projects: ProjectRecord[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onSelectEpic: (epic: ProjectEpicSummary) => void;
  onOpenEpicDetail: (epic: ProjectEpicSummary) => void;
  onOpenCoordinator: () => void;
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
  onOpenRun,
  onOpenPty,
}: ProjectSummaryPanelProps) {
  const qc = useQueryClient();
  const [gitBusyKey, setGitBusyKey] = useState<string | null>(null);
  const [gitNotice, setGitNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [releaseModal, setReleaseModal] = useState<{ open: boolean; repoPath?: string }>({ open: false });
  const [showCleanupModal, setShowCleanupModal] = useState(false);
  const [showNewCoordinator, setShowNewCoordinator] = useState(false);
  const [showAllEpics, setShowAllEpics] = useState(false);
  const [maintenance, setMaintenance] = useState<{ open: boolean; repoPath?: string }>({ open: false });
  const launchAgent = useAgentLaunch();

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
  const openPrs = useMemo(() => dedupePrs(prsQ.data ?? []), [prsQ.data]);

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

  const confirm = useConfirm();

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

  /** Pull, prune and branch switch change a real repo: name the action and the repo first (FR-8). */
  const confirmGitAction = async (repo: RepoSummaryInfo, action: "pull" | "checkout" | "prune_worktrees", branch?: string) => {
    const what =
      action === "pull"
        ? { title: "Pull", body: "Runs git pull --ff-only and updates the working tree.", confirmLabel: "Pull" }
        : action === "checkout"
          ? { title: `Switch to ${branch}`, body: `Runs git checkout ${branch}; the working tree changes branch.`, confirmLabel: "Switch branch" }
          : { title: "Prune worktrees", body: "Runs git worktree prune and removes stale worktree records.", confirmLabel: "Prune" };
    const ok = await confirm({ ...what, target: repo.name });
    if (ok) await runGitAction(repo, action, branch);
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

  const epicRunByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of summary?.maintenance?.epic_runs ?? []) m.set(`${r.github_repo.toLowerCase()}#${r.number}`, r.run_id);
    return m;
  }, [summary]);

  const completedEpics = useMemo(
    () => epics.filter((e) => e.total_children > 0 && e.open_children === 0),
    [epics]
  );

  /** Starts the agent that drafts each closing summary, asks for approval in its terminal, then closes. */
  const closeEpics = async (list: ProjectEpicSummary[]) => {
    if (list.length === 0) return;
    const title = list.length === 1 ? `Close epic #${list[0].number}` : `Close ${list.length} completed epics`;
    const run = await launchAgent({
      title,
      mode: defaultPermissionMode,
      skillOrPrompt: "Drafts a closing summary for each epic, asks you to approve it in the run, then comments and closes.",
      args: list.map((e) => `${e.github_repo}#${e.number}`).join(", "),
      repo: project.name,
      engine: defaultEngine,
      start: (override) =>
        api.projectCloseEpics(project.id, {
          epics: list.map((e) => ({ github_repo: e.github_repo, number: e.number })),
          engine: override ? override.engine : defaultEngine,
          permission_mode: defaultPermissionMode,
        }),
    });
    if (run) await qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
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
            className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-medium text-surface hover:bg-accent/90 transition-colors"
          >
            <Rocket className="h-3.5 w-3.5" aria-hidden />
            Start release
          </button>
          <PermissionModeChip mode={defaultPermissionMode} />
          <button
            onClick={() => setShowCleanupModal(true)}
            className="inline-flex items-center gap-1.5 control rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line hover:text-white transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5 text-warning" />
            Cleanup
          </button>
          <button
            onClick={() => setMaintenance({ open: true })}
            title="Sync branches with their base, back-merge main into staging, close completed epics"
            className="inline-flex items-center gap-1.5 hit-target rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line hover:text-white transition-colors"
          >
            <Wrench className="h-3.5 w-3.5 text-accent" aria-hidden />
            Maintenance
          </button>
        </div>

        <button
          onClick={refreshAll}
          disabled={summaryQ.isFetching || epicsQ.isFetching || prsQ.isFetching}
          className="inline-flex items-center gap-1.5 control rounded-lg border border-line bg-raised px-2.5 text-caption text-fg-muted hover:text-fg disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              summaryQ.isFetching || epicsQ.isFetching || prsQ.isFetching ? "animate-spin" : ""
            }`}
            aria-hidden
          />
          {summaryQ.isFetching || epicsQ.isFetching || prsQ.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {gitNotice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-caption ${
            gitNotice.kind === "err"
              ? "border-danger/40 bg-danger/10 text-danger"
              : "border-success/30 bg-success/10 text-success"
          }`}
        >
          <span className="truncate">{gitNotice.text}</span>
          <button onClick={() => setGitNotice(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Row: Open epics + Open PRs Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Open epics Card (2 cols) */}
        <section className="lg:col-span-2 rounded-xl border border-line bg-raised/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-accent" />
              <h3 className="text-body font-semibold text-fg">
                Open epics
              </h3>
              {!epicsQ.isLoading && (
                <span className="rounded-full bg-accent/15 px-2 py-0.5 text-caption font-medium text-accent">
                  {epics.length}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
            {completedEpics.length > 1 && (
              <button
                type="button"
                onClick={() => void closeEpics(completedEpics.filter((e) => !epicRunByKey.has(`${e.github_repo.toLowerCase()}#${e.number}`)))}
                className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 text-caption text-fg hover:bg-line"
              >
                <CheckCircle2 className="h-3 w-3 text-success" aria-hidden />
                Close {completedEpics.length} completed
              </button>
            )}
            {!epicsQ.isLoading && totalEpicChildren.total > 0 && (
              <span className="text-caption text-fg-muted">
                <span className="text-success font-medium">{totalEpicChildren.done} done</span>
                {" · "}
                <span className="text-fg font-medium">{totalEpicChildren.open} open</span>
                {" of "}
                {totalEpicChildren.total}
              </span>
            )}
            </div>
          </div>

          {epicsQ.isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : epicsQ.isError ? (
            <div className="flex items-center gap-2 text-caption text-danger">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{(epicsQ.error as Error)?.message || "Failed to load epics"}</span>
            </div>
          ) : epics.length === 0 ? (
            <p className="text-caption text-fg-muted py-2">No open epics found for this project.</p>
          ) : (
            <div className="space-y-2">
              {(showAllEpics ? epics : epics.slice(0, 4)).map((epic) => {
                const pct =
                  epic.total_children > 0
                    ? Math.round((epic.completed_children / epic.total_children) * 100)
                    : 0;
                const isComplete = epic.total_children > 0 && epic.open_children === 0;
                const closingRunId = epicRunByKey.get(`${epic.github_repo.toLowerCase()}#${epic.number}`);
                return (
                  <div
                    key={`${epic.github_repo}#${epic.number}`}
                    className="group rounded-lg border border-line bg-surface/60 hover:border-accent/40 px-3 py-2.5 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        onClick={() => onSelectEpic(epic)}
                        className="flex-1 min-w-0 text-left"
                        title="Filter Issues tab to this epic's children"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-caption text-fg-muted">#{epic.number}</span>
                          {project.kind === "product_docs" && (
                            <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                              {epic.github_repo.split("/")[1] || epic.github_repo}
                            </span>
                          )}
                          <span className="line-clamp-2 min-w-0 text-caption font-medium text-fg group-hover:text-white">
                            {epic.title}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2.5">
                          <div className="h-1.5 flex-1 rounded-full bg-line overflow-hidden">
                            <div
                              className="h-full rounded-full bg-success transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-caption text-fg-muted shrink-0 tabular-nums">
                            {epic.total_children > 0 ? (
                              <>
                                <span className="text-success">{epic.completed_children}</span>/{epic.total_children} done ·{" "}
                                <span className="text-fg">{epic.open_children}</span> left
                              </>
                            ) : (
                              "No linked children"
                            )}
                          </span>
                        </div>
                      </button>
                      {isComplete &&
                        (closingRunId ? (
                          <button
                            type="button"
                            onClick={() => onOpenRun(closingRunId)}
                            className="hit-target inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-caption text-accent hover:underline"
                          >
                            Closing run
                            <ArrowUpRight className="h-3 w-3" aria-hidden />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void closeEpics([epic])}
                            title="All sub-issues are closed: draft a closing summary and close the epic"
                            aria-label={`Close epic #${epic.number}`}
                            className="hit-target inline-flex shrink-0 items-center gap-1 rounded-md border border-success/40 bg-success/10 px-2 text-caption text-success hover:bg-success/20"
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden />
                            Close epic
                          </button>
                        ))}
                      <button
                        onClick={() => onOpenEpicDetail(epic)}
                        title="Open epic details"
                        aria-label={`Open details for epic #${epic.number}`}
                        className="hit-target inline-flex shrink-0 items-center justify-center rounded text-fg-muted hover:bg-line hover:text-fg"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                );
              })}
              {epics.length > 4 && (
                <div className="flex items-center justify-between gap-2 text-caption text-fg-muted">
                  <span>
                    {showAllEpics ? `Showing all ${epics.length}` : `Showing 4 of ${epics.length}`}
                  </span>
                  <button
                    type="button"
                    aria-expanded={showAllEpics}
                    onClick={() => setShowAllEpics((v) => !v)}
                    className="control rounded-md px-2 text-accent hover:text-accent"
                  >
                    {showAllEpics ? "Show fewer" : "Show all"}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Open PRs Snapshot Card (1 col) */}
        <section className="rounded-xl border border-line bg-raised/50 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequest className="h-4 w-4 text-success" />
                <h3 className="text-body font-semibold text-fg">
                  Open PRs
                </h3>
              </div>
              <AppLink
                tab="pr-review"
                className="control inline-flex items-center gap-1 rounded-md px-1 text-caption text-accent hover:text-accent"
              >
                Open PR Review
                <ArrowUpRight className="h-3 w-3" aria-hidden />
              </AppLink>
            </div>

            {prsQ.isLoading ? (
              <ListSkeleton rows={3} label="Loading pull requests…" />
            ) : prsQ.isError ? (
              <ErrorState message="Could not load pull requests." onRetry={() => prsQ.refetch()} />
            ) : prsQ.data === undefined ? (
              <p className="text-caption text-fg-muted">No PR data.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { label: "Total open", value: prStats.total, tone: "text-fg", zero: "text-fg", filter: undefined },
                    { label: "Ready to merge", value: prStats.readyToMerge, tone: "text-success", zero: "text-fg-muted", filter: "ready-to-merge" },
                    { label: "Awaiting review", value: prStats.awaitingReview, tone: "text-warning", zero: "text-fg-muted", filter: "awaiting-review" },
                    { label: "CI failing", value: prStats.failing, tone: "text-danger", zero: "text-fg-muted", filter: "ci-failing" },
                  ] as const
                ).map((tile) => (
                  <AppLink
                    key={tile.label}
                    tab="pr-review"
                    params={tile.filter ? { filter: tile.filter } : undefined}
                    className="block rounded-lg border border-line bg-surface/60 p-2.5 hover:border-line"
                  >
                    <div className={`text-lg font-semibold tabular-nums ${tile.value > 0 ? tile.tone : tile.zero}`}>
                      {tile.value}
                    </div>
                    <div className="text-caption text-fg-muted">
                      {tile.label}
                      {tile.value === 0 && tile.label !== "Total open" ? " · none" : ""}
                    </div>
                  </AppLink>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Middle Row: Running Coordinator + Active runs and sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Coordinator Status Card */}
        <section className="rounded-xl border border-line bg-raised/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio className={`h-4 w-4 ${liveCoordinators.length > 0 ? "text-success" : "text-fg-muted"}`} />
              <h3 className="text-body font-semibold text-fg">
                Coordinator
              </h3>
              {liveCoordinators.length > 0 && (
                <span className="rounded-full bg-success/15 px-2 py-0.5 text-caption font-medium text-success">
                  {liveCoordinators.length} live
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowNewCoordinator(true)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-raised control px-2 text-caption text-fg hover:bg-line"
              >
                <Play className="h-3 w-3 text-accent" />
                Start
              </button>
              <button
                onClick={onOpenCoordinator}
                className="control inline-flex items-center gap-1 text-caption text-accent hover:text-accent"
              >
                Open
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {summaryQ.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : liveCoordinators.length === 0 ? (
            <div className="space-y-2">
              <p className="text-caption text-fg-muted">No active coordinator running for this project.</p>
              {lastDrainedCoordinator && (
                <button
                  onClick={onOpenCoordinator}
                  className="hit-target w-full text-left rounded-lg border border-line/80 bg-surface/50 px-3 py-2 text-caption text-fg-muted hover:border-line"
                >
                  Last run: <span className="text-fg font-mono">{lastDrainedCoordinator.id}</span> ·{" "}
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
                    className="rounded-lg border border-line bg-surface/70 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`rounded-full px-2 py-0.5 text-caption font-medium capitalize ${
                            run.loop_state === "paused"
                              ? "bg-warning/15 text-warning"
                              : "bg-success/15 text-success"
                          }`}
                        >
                          {run.loop_state}
                        </span>
                        <span className="text-caption font-medium text-fg truncate">
                          {run.repo || run.repo_dir}
                        </span>
                        <span className="text-caption text-fg-muted tabular-nums">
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
                      <div className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-warning flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />
                          <span className="truncate">
                            Needs you: {needsYou.map((i) => `#${i.number}`).join(", ")}
                          </span>
                        </div>
                        <button
                          onClick={onOpenCoordinator}
                          className="shrink-0 font-medium text-warning hover:underline"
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

        {/* Active runs and sessions Card */}
        <section className="rounded-xl border border-line bg-raised/50 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-accent" />
              <h3 className="text-body font-semibold text-fg">
                Active runs and sessions
              </h3>
              <span className="rounded-full bg-line px-2 py-0.5 text-caption text-fg">
                {activeRuns.length + activePtys.filter((p) => !p.run_id).length}
              </span>
            </div>
          </div>

          {summaryQ.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : activeRuns.length === 0 && activePtys.length === 0 ? (
            <p className="text-caption text-fg-muted">No active runs or terminals in this project.</p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {activeRuns.map((r) => (
                <button
                  key={r.id}
                  onClick={() => onOpenRun(r.id)}
                  className="w-full flex items-center justify-between gap-2 rounded-lg border border-line bg-surface/60 hover:border-accent/40 px-3 py-2 text-left transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-caption font-medium text-fg truncate">{r.title}</div>
                    <div className="text-caption text-fg-muted truncate">
                      {r.engine} · {r.activity || r.status}
                    </div>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 text-fg-muted shrink-0" />
                </button>
              ))}
              {activePtys
                .filter((p) => !p.run_id)
                .map((p) => (
                  <button
                    key={p.id}
                    onClick={() => onOpenPty(p.id)}
                    className="w-full flex items-center justify-between gap-2 rounded-lg border border-line bg-surface/60 hover:border-accent/40 px-3 py-2 text-left transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TerminalIcon className="h-3.5 w-3.5 text-fg-muted shrink-0" />
                      <div className="min-w-0">
                        <div className="text-caption font-medium text-fg truncate">
                          {p.name || p.command}
                        </div>
                        <div className="text-caption text-fg-muted font-mono truncate">{p.cwd}</div>
                      </div>
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 text-fg-muted shrink-0" />
                  </button>
                ))}
            </div>
          )}
        </section>
      </div>

      {/* Git status and release readiness Card */}
      <section className="rounded-xl border border-line bg-raised/50 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-success" />
            <h3 className="text-body font-semibold text-fg">
              Git status and release readiness
            </h3>
            <span className="rounded-full bg-line px-2 py-0.5 text-caption text-fg-muted">
              {repos.length} {repos.length === 1 ? "repo" : "repos"}
            </span>
          </div>
        </div>

        {summaryQ.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : repos.length === 0 ? (
          <p className="text-caption text-fg-muted">No local repositories resolved.</p>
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
              const syncIssues = (summary?.maintenance?.branches ?? []).filter(
                (o) => o.repo_path === repo.path && (o.outcome === "conflict" || o.outcome === "failed")
              );

              return (
                <div
                  key={repo.path}
                  className="rounded-lg border border-line bg-surface/60 p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="text-caption font-semibold text-fg">{repo.name}</span>
                      {repo.role && (
                        <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                          {repo.role}
                        </span>
                      )}
                      {!repo.exists ? (
                        <span className="rounded bg-danger/15 px-1.5 py-0.5 text-caption text-danger">
                          missing on disk
                        </span>
                      ) : (
                        <>
                          {git?.branch && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-line bg-raised px-2 py-0.5 text-caption font-mono text-fg">
                              <GitBranch className="h-3 w-3 text-success" />
                              {git.branch}
                            </span>
                          )}
                          <span
                            className={`rounded-full px-2 py-0.5 text-caption ${
                              dirty > 0
                                ? "bg-warning/15 text-warning"
                                : "bg-success/10 text-success"
                            }`}
                          >
                            {dirty > 0 ? `${dirty} dirty` : "clean"}
                          </span>
                          {wtCount > 1 && (
                            <span className="rounded-full bg-line px-2 py-0.5 text-caption text-fg">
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
                          className={`rounded-full px-2.5 py-0.5 text-caption font-medium ${
                            rr.behind > 0
                              ? "bg-warning/15 text-warning"
                              : rr.ahead > 0
                                ? "bg-accent/15 text-accent"
                                : "bg-line text-fg-muted"
                          }`}
                        >
                          {rr.ahead} commit{rr.ahead === 1 ? "" : "s"} on {rr.head_branch} not yet in {rr.base_branch}
                          {rr.behind > 0 ? ` · ${rr.behind} on ${rr.base_branch} not in ${rr.head_branch}` : ""}
                        </span>
                        {rr.behind > 0 && !repo.is_docs_repo && (
                          <button
                            onClick={() => setMaintenance({ open: true, repoPath: repo.path })}
                            title={`${rr.head_branch} is missing ${rr.behind} commit(s) from ${rr.base_branch}: open a back-merge PR`}
                            className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 text-caption text-fg hover:bg-line"
                          >
                            <GitMerge className="h-3 w-3" aria-hidden />
                            Back-merge
                          </button>
                        )}
                        {rr.ahead > 0 && !repo.is_docs_repo && (
                          <>
                          <button
                            onClick={() => setReleaseModal({ open: true, repoPath: repo.path })}
                            aria-label={`Start release for ${repo.name}`}
                            className="control inline-flex items-center gap-1 rounded-md bg-accent hover:bg-accent/90 px-2 text-caption font-medium text-surface"
                          >
                            <Rocket className="h-3 w-3" aria-hidden />
                            Start release
                          </button>
                          <PermissionModeChip mode={defaultPermissionMode} />
                          </>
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
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-raised control px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
                      >
                        {busyFetch ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Fetch
                      </button>
                      <button
                        onClick={() => void confirmGitAction(repo, "pull")}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-raised control px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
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
                              void confirmGitAction(repo, "checkout", b);
                            }
                          }}
                          options={repo.branches.map((b) => ({ value: b, label: b }))}
                          placeholder={busyCheckout ? "Switching…" : "Switch branch"}
                          size="xs"
                        />
                      </div>

                      <button
                        onClick={() => void confirmGitAction(repo, "prune_worktrees")}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-raised control px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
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
                        onClick={() => setMaintenance({ open: true, repoPath: repo.path })}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-raised hit-target px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
                        title="Bring feature branches up to date with their base"
                      >
                        <GitMerge className="h-3 w-3" aria-hidden />
                        Sync branches
                      </button>

                      <button
                        onClick={() => openRepoTerminal(repo)}
                        disabled={gitBusyKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-raised control px-2 text-caption text-fg hover:bg-line disabled:opacity-50"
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

                  {syncIssues.length > 0 && (
                    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {syncIssues.slice(0, 4).map((o) => (
                        <li key={o.branch} className="inline-flex items-center gap-1.5 text-caption">
                          <span className="font-mono text-fg">{o.branch}</span>
                          <SyncOutcomeBadge outcome={o} onOpenRun={onOpenRun} />
                        </li>
                      ))}
                    </ul>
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
          onLaunched={() => setReleaseModal({ open: false })}
        />
      )}

      {maintenance.open && (
        <ProjectMaintenanceModal
          project={project}
          repoPath={maintenance.repoPath}
          defaultEngine={defaultEngine}
          defaultPermissionMode={defaultPermissionMode}
          onClose={() => setMaintenance({ open: false })}
          onOpenRun={(id) => {
            setMaintenance({ open: false });
            onOpenRun(id);
          }}
          onChanged={() => {
            qc.invalidateQueries({ queryKey: ["project-summary", project.id] });
            qc.invalidateQueries({ queryKey: ["project-epics", project.id] });
            qc.invalidateQueries({ queryKey: ["project-prs-summary", project.id] });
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
  const [agent, setAgent] = useState<AgentChoice>({ engine: defaultEngine });
  const engine = agent.engine;
  const [launching, setLaunching] = useState(false);
  const launch = useAgentLaunch();

  useEffect(() => {
    const r = repos.find((x) => x.path === repoPath);
    if (r?.release_readiness) {
      setHeadBranch(r.release_readiness.head_branch);
      setBaseBranch(r.release_readiness.base_branch);
    }
  }, [repoPath, repos]);

  const handleLaunch = async () => {
    setLaunching(true);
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
      const title = `Release ${selectedRepo?.name || project.name}${dryRun ? " (dry-run)" : ""}`;
      const run = await launch({
        title,
        mode: defaultPermissionMode,
        skillOrPrompt: "/release-pr",
        args: prompt || undefined,
        repo: selectedRepo?.name || project.name,
        engine,
        start: (override) =>
          api.createRun({
            project_id: project.id,
            repo_path: repoPath,
            skill_id: "release-pr",
            prompt,
            engine: override ? override.engine : engine,
            ...(override ? { model: override.model } : choiceFields(agent)),
            permission_mode: defaultPermissionMode,
            title,
          }),
      });
      if (run) onLaunched(run.id);
    } finally {
      setLaunching(false);
    }
  };

  const field = "control w-full rounded-lg border border-line bg-raised px-2.5 text-caption text-fg";

  return (
    <Dialog
      open
      onClose={onClose}
      label="Start release (/release-pr)"
      variant="modal"
      footer={
        <>
          <PermissionModeChip mode={defaultPermissionMode} />
          <button
            type="button"
            onClick={onClose}
            className="control rounded-lg px-3 text-caption text-fg-muted hover:bg-line"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleLaunch}
            disabled={launching}
            className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 text-caption font-medium text-surface hover:bg-accent/90 disabled:opacity-50"
          >
            {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Rocket className="h-3.5 w-3.5" aria-hidden />}
            Start release
          </button>
        </>
      }
    >
      <div className="space-y-3 p-4">
        {repos.length > 1 && (
          <Field label="Repository">
            <Select value={repoPath} onChange={(e) => setRepoPath(e.target.value)} className={field}>
              {repos.map((r) => (
                <option key={r.path} value={r.path}>
                  {r.name}
                  {r.release_readiness ? ` (${r.release_readiness.ahead} ahead)` : ""}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Head branch">
            <input value={headBranch} onChange={(e) => setHeadBranch(e.target.value)} className={`${field} font-mono`} />
          </Field>
          <Field label="Base branch">
            <input value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} className={`${field} font-mono`} />
          </Field>
        </div>

        <Field label="Partial release / extra instructions (optional)">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder='e.g. "skip billing changes"'
            className={`${field} placeholder:text-fg-muted`}
          />
        </Field>

        <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
          <label className="hit-target inline-flex cursor-pointer items-center gap-2 text-caption text-fg">
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              className="rounded border-line bg-raised"
            />
            Dry run (`--dry-run`, no GitHub/Slack changes)
          </label>

          <Field label="Agent">
            <AgentPicker value={agent} onChange={setAgent} />
          </Field>
        </div>
      </div>
    </Dialog>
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
    <Dialog
      open
      onClose={onClose}
      label={`Project cleanup — ${project.name}`}
      variant="modal"
      className="sm:!max-w-2xl"
      footer={
        <>
          <div className="mr-auto text-caption text-fg-muted">
            {result
              ? "Done"
              : `${selectedCount} selected · ~${formatBytes(selectedBytes)} reclaimable`}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="control rounded-lg px-3 text-caption text-fg-muted hover:bg-line"
          >
            {result ? "Close" : "Cancel"}
          </button>
          {!result && (
            <button
              type="button"
              onClick={handleRunCleanup}
              disabled={loading || running || selectedCount === 0}
              className="control inline-flex items-center gap-1.5 rounded-lg bg-warning px-3.5 text-caption font-medium text-surface hover:bg-warning disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              )}
              Run cleanup
            </button>
          )}
        </>
      }
    >
      <div className="space-y-5 p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-caption text-fg-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              Scanning merged worktrees, merged-PR issues, and project caches…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-caption text-danger">
              {error}
            </div>
          ) : result ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-success/30 bg-success/10 p-4 space-y-2">
                <div className="flex items-center gap-2 text-body font-semibold text-success">
                  <CheckCircle2 className="h-4 w-4" />
                  Cleanup complete — reclaimed {formatBytes(result.reclaimed_bytes)}
                </div>
                <div className="text-caption text-fg space-y-1">
                  <div>Worktrees removed: {result.removed_worktrees.length}</div>
                  <div>Issues closed: {result.closed_issues.length}</div>
                  <div>Caches cleaned: {result.cleaned_caches.length}</div>
                </div>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-caption text-warning space-y-1">
                  <div className="font-semibold">Some items reported errors:</div>
                  {result.errors.map((err, idx) => (
                    <div key={idx} className="font-mono text-caption">{err}</div>
                  ))}
                </div>
              )}
            </div>
          ) : preview ? (
            <>
              {/* 1. Merged Worktrees */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-caption font-semibold text-fg-muted">
                    Merged Worktrees ({preview.worktrees.length})
                  </h4>
                </div>
                {preview.worktrees.length === 0 ? (
                  <p className="text-caption text-fg-muted">No merged secondary worktrees found.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.worktrees.map((w) => (
                      <label
                        key={w.worktree_path}
                        className="flex items-start justify-between gap-3 rounded-lg border border-line bg-raised/60 px-3 py-2 cursor-pointer"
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
                            className="mt-0.5 rounded border-line bg-surface"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-caption font-mono text-fg">{w.branch || "(detached)"}</span>
                              <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                                {w.pr_number ? `PR #${w.pr_number} merged` : "git merged"}
                              </span>
                              {w.dirty_count > 0 && (
                                <span className="inline-flex items-center gap-1 rounded bg-danger/15 px-1.5 py-0.5 text-caption text-danger">
                                  <ShieldAlert className="h-3 w-3" />
                                  {w.dirty_count} uncommitted
                                </span>
                              )}
                              {w.coordinator_active && (
                                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-caption text-warning">
                                  coordinator active
                                </span>
                              )}
                            </div>
                            <div className="text-caption text-fg-muted font-mono truncate">{w.worktree_path}</div>
                          </div>
                        </div>
                        <span className="text-caption text-fg-muted shrink-0 tabular-nums">
                          {formatBytes(w.size_bytes)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Open Issues with Merged PRs */}
              <div className="space-y-2">
                <h4 className="text-caption font-semibold text-fg-muted">
                  Open Issues with Merged PRs ({preview.issues.length})
                </h4>
                {preview.issues.length === 0 ? (
                  <p className="text-caption text-fg-muted">No open issues linked to recently merged PRs.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.issues.map((i) => {
                      const key = `${i.github_repo}#${i.issue_number}`;
                      return (
                        <label
                          key={key}
                          className="flex items-start gap-2.5 rounded-lg border border-line bg-raised/60 px-3 py-2 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIssues[key])}
                            onChange={(e) =>
                              setSelectedIssues((prev) => ({ ...prev, [key]: e.target.checked }))
                            }
                            className="mt-0.5 rounded border-line bg-surface"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-caption text-fg truncate">
                              <span className="font-mono text-fg-muted">#{i.issue_number}</span> {i.issue_title}
                            </div>
                            <div className="text-caption text-success/90">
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
                    <HardDrive className="h-3.5 w-3.5 text-fg-muted" />
                    <h4 className="text-caption font-semibold text-fg-muted">
                      Project Libraries & Build Caches ({preview.caches.length})
                    </h4>
                  </div>
                  <label className="inline-flex items-center gap-2 text-caption text-fg cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={savingCfg}
                      checked={preview.config.allow_library_cleanup}
                      onChange={(e) =>
                        updateConfig({ ...preview.config, allow_library_cleanup: e.target.checked })
                      }
                      className="rounded border-line bg-raised"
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
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-caption border transition-colors ${
                            on
                              ? "border-accent/40 bg-accent/15 text-accent"
                              : "border-line bg-raised text-fg-muted"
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
                  <p className="text-caption text-fg-muted">No cleanable project-local caches detected.</p>
                ) : (
                  <div className="space-y-1.5">
                    {preview.caches.map((c) => (
                      <label
                        key={c.id}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                          c.allowed_by_config
                            ? "border-line bg-raised/60 cursor-pointer"
                            : "border-line/50 bg-surface/40 opacity-50 cursor-not-allowed"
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
                            className="rounded border-line bg-surface"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-caption font-mono text-fg">{c.label}</span>
                              <span className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                                {c.repo_name}
                              </span>
                            </div>
                          </div>
                        </div>
                        <span className="text-caption font-medium text-fg shrink-0 tabular-nums">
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
    </Dialog>
  );
}
