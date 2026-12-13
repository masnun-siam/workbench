// @ui-tokens
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Loader2,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import { runDisplayState } from "../lib/runDisplayState";
import { useToast } from "../lib/toast";
import type { PrDetailResponse, PulseSnapshot, RunRecord } from "../types";
import { MergeDialog, type MergeMethod } from "./pr/MergeDialog";
import { AppLink } from "./ui/AppLink";
import { IconButton } from "./ui/IconButton";
import { Tooltip } from "./ui/Tooltip";
import { ProjectScopeToggle, useGlobalProject, type ProjectScopeValue } from "./ui/ProjectScope";

interface HomePulseStripProps {
  /** The app's runs list; the Waiting card is derived from it (D10). */
  runs: RunRecord[];
  onSelectRun: (runId: string) => void;
}

const SHOWN = 3;

type PulsePr = PulseSnapshot["prs"][number];

interface MergeTarget {
  pr: PulsePr;
  detail: PrDetailResponse["detail"];
  repo: string;
  warnings: string[];
}

function mergeWarnings(d: PrDetailResponse["detail"]): string[] {
  const w: string[] = [];
  if (d.isDraft) w.push("This PR is a draft.");
  if (d.mergeable === "CONFLICTING" || d.mergeStateStatus === "DIRTY") w.push("GitHub reports merge conflicts.");
  if (d.mergeStateStatus === "BEHIND") w.push("Branch is behind the base branch.");
  return w;
}

const rowBtn =
  "hit-target inline-flex shrink-0 items-center gap-1 rounded-md px-2 text-caption font-medium disabled:opacity-50 aria-disabled:opacity-50";

function Card({
  title,
  icon,
  tone,
  count,
  empty,
  emptyText,
  footer,
  children,
}: {
  title: string;
  icon: ReactNode;
  tone: string;
  count: string;
  empty: boolean;
  emptyText: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`rounded-lg border border-line bg-surface p-2.5 ${
        empty ? "max-md:flex max-md:items-center max-md:justify-between max-md:gap-2 md:space-y-1.5" : "space-y-1.5"
      }`}
    >
      <div className={`flex items-center justify-between text-caption font-medium ${tone} ${empty ? "max-md:gap-2" : ""}`}>
        <span className="flex items-center gap-1.5">
          {icon} {title}
        </span>
        <span className="font-mono text-caption text-fg-muted max-md:ml-2">{count}</span>
      </div>
      {empty ? (
        <div className="text-caption text-fg-muted">{emptyText}</div>
      ) : (
        <>
          <div className="space-y-1">{children}</div>
          {footer}
        </>
      )}
    </section>
  );
}

function Footer({ shown, total, tab, label }: { shown: number; total: number; tab: "runs" | "pr-review" | "projects" | "tasks"; label: string }) {
  if (total <= shown) return null;
  return (
    <div className="flex items-center gap-1 text-caption text-fg-muted">
      Showing {shown} of {total} ·{" "}
      <AppLink tab={tab} className="hit-target inline-flex items-center text-accent hover:underline">
        View all<span className="visually-hidden"> {label}</span>
      </AppLink>
    </div>
  );
}

const PULSE_TOTAL_HELP = "Counts the waiting runs, PRs, local repos and blocked tasks shown below";

export function HomePulseStrip({ runs, onSelectRun }: HomePulseStripProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const { projectId: globalProjectId } = useGlobalProject();
  const [scope, setScope] = useState<ProjectScopeValue>("project");
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<MergeTarget | null>(null);

  const apiScope = scope === "all" ? "all" : "pinned";
  const scopedProjectId = scope === "project" ? globalProjectId : undefined;
  const queryKey = ["pulse", apiScope, scopedProjectId ?? null];

  const { data: pulse, isLoading } = useQuery({
    queryKey,
    queryFn: () => api.getPulse(apiScope, scopedProjectId),
    refetchInterval: 60000,
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api.refreshPulse(apiScope, scopedProjectId);
      qc.setQueryData(queryKey, fresh);
    } catch (e) {
      toast.error(`Could not refresh Pulse: ${e instanceof Error ? e.message : String(e)}`, handleRefresh);
    } finally {
      setRefreshing(false);
    }
  };

  const openMerge = async (pr: PulsePr) => {
    const key = `merge:${pr.project_id}:${pr.number}`;
    setBusyKey(key);
    try {
      const res = await api.projectPrDetail(pr.project_id, pr.number);
      setMergeTarget({ pr, detail: res.detail, repo: res.github_repo, warnings: mergeWarnings(res.detail) });
    } catch (e) {
      toast.error(`Could not load PR #${pr.number}: ${e instanceof Error ? e.message : String(e)}`, () => openMerge(pr));
    } finally {
      setBusyKey(null);
    }
  };

  const confirmMerge = async (method: MergeMethod, deleteBranch: boolean) => {
    if (!mergeTarget) return;
    const { pr, detail, repo } = mergeTarget;
    await api.mergePr(pr.project_id, pr.number, {
      repo,
      method,
      expected_head_sha: detail.headRefOid,
      delete_branch: deleteBranch,
    });
    setMergeTarget(null);
    toast.info(`Merged #${pr.number}`);
    await handleRefresh();
  };

  const handleRerunCi = async (pr: PulsePr) => {
    const key = `ci:${pr.project_id}:${pr.number}`;
    setBusyKey(key);
    try {
      const res = await api.rerunFailedChecks(pr.project_id, pr.number);
      if (res.errors.length > 0) toast.error(`Rerun on #${pr.number}: ${res.errors[0]}`, () => handleRerunCi(pr));
      else toast.info(`Re-running ${res.rerun.length} failed check${res.rerun.length === 1 ? "" : "s"} on #${pr.number}`);
    } catch (e) {
      toast.error(`Could not rerun CI on #${pr.number}: ${e instanceof Error ? e.message : String(e)}`, () => handleRerunCi(pr));
    } finally {
      setBusyKey(null);
    }
  };

  const waiting = runs.filter((r) => runDisplayState(r) === "needs_you");
  // Failing CI first, so the PRs that need a human lead the card.
  const prs = [...(pulse?.prs ?? [])].sort((a, b) => Number(b.kind === "failing_ci") - Number(a.kind === "failing_ci"));
  const dirty = pulse?.dirty_repos ?? [];
  const blocked = pulse?.blocked_tasks ?? [];
  const totalSignals = waiting.length + prs.length + dirty.length + blocked.length;

  const switched = (projectId: string, name: string) => {
    if (projectId !== globalProjectId) toast.info(`Switched to ${name}`);
  };

  return (
    <div className="space-y-3 rounded-xl border border-line bg-raised p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-caption font-semibold text-fg-muted">Pulse</h2>
          {!isLoading && (
            <Tooltip content={PULSE_TOTAL_HELP}>
              <span tabIndex={0} className="rounded-full bg-line px-2 py-0.5 text-caption text-fg-muted">
                {totalSignals === 0 ? "All clear" : `${totalSignals} active`}
              </span>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <ProjectScopeToggle value={scope} onChange={setScope} />
          <IconButton label="Refresh Pulse" onClick={() => void handleRefresh()} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg bg-line/40" />
          ))}
        </div>
      ) : totalSignals === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-success/20 bg-success/10 px-3 py-2 text-xs text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          Clean slate — no waiting runs, failing/ready PRs, dirty repos, or blocked tasks.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <Card
            title="Waiting runs"
            icon={<AlertCircle className="h-3.5 w-3.5" aria-hidden />}
            tone="text-warning"
            count={`${waiting.length} waiting`}
            empty={waiting.length === 0}
            emptyText="None waiting"
            footer={<Footer shown={SHOWN} total={waiting.length} tab="runs" label="runs" />}
          >
            {waiting.slice(0, SHOWN).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onSelectRun(r.id)}
                className="hit-target flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-caption text-fg hover:bg-warning/10"
              >
                <span className="truncate">{r.title}</span>
                <span className="shrink-0 text-caption text-warning">Reply →</span>
              </button>
            ))}
          </Card>

          <Card
            title="PRs"
            icon={<GitPullRequest className="h-3.5 w-3.5" aria-hidden />}
            tone="text-accent"
            count={`${prs.length} open`}
            empty={prs.length === 0}
            emptyText="No ready or failing PRs"
            footer={
              <>
                <Footer shown={SHOWN} total={prs.length} tab="pr-review" label="PRs" />
                {prs.length > 1 && <div className="text-caption text-fg-muted">Sorted: failing CI first</div>}
              </>
            }
          >
            {prs.slice(0, SHOWN).map((pr) => {
              const failing = pr.kind === "failing_ci";
              const mergeBusy = busyKey === `merge:${pr.project_id}:${pr.number}`;
              const ciBusy = busyKey === `ci:${pr.project_id}:${pr.number}`;
              return (
                <div key={`${pr.project_id}:${pr.number}`} className="flex flex-col gap-1 text-caption">
                  <AppLink
                    tab="pr-review"
                    params={{ project: pr.project_id, pr: String(pr.number) }}
                    onClick={() => switched(pr.project_id, pr.project_name)}
                    className="min-w-0 text-left text-fg hover:text-accent"
                  >
                    {scope === "all" && (
                      <span className="mr-1 rounded bg-line px-1 py-px text-caption text-fg-muted">{pr.project_name}</span>
                    )}
                    <span className="text-fg-muted">#{pr.number}</span>{" "}
                    <span className="line-clamp-2">{pr.title}</span>
                  </AppLink>
                  <div className="flex flex-wrap items-center gap-1.5">
                  {failing && (
                    <span className="inline-flex items-center gap-1 text-caption font-medium text-danger">
                      <XCircle className="h-3 w-3" aria-hidden /> CI failed
                    </span>
                  )}
                  <span className="flex-1" />
                  {failing && (
                    <button
                      type="button"
                      onClick={() => void handleRerunCi(pr)}
                      disabled={ciBusy}
                      aria-label={`Rerun failed checks on #${pr.number}`}
                      className={`${rowBtn} border border-line bg-raised text-fg hover:bg-line`}
                    >
                      {ciBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <RotateCcw className="h-3 w-3" aria-hidden />}
                      Rerun
                    </button>
                  )}
                  <button
                    type="button"
                    // aria-disabled, not disabled: a disabled button drops focus to <body> while the PR
                    // loads, and the Merge dialog then has no opener to return focus to (FR-7).
                    onClick={() => {
                      if (!mergeBusy) void openMerge(pr);
                    }}
                    aria-disabled={mergeBusy || undefined}
                    aria-label={`Merge #${pr.number}`}
                    className={`${rowBtn} border ${
                      failing ? "border-danger text-danger hover:bg-danger/10" : "border-success/40 bg-success/15 text-success hover:bg-success/25"
                    }`}
                  >
                    {mergeBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <GitMerge className="h-3 w-3" aria-hidden />}
                    Merge
                  </button>
                  </div>
                </div>
              );
            })}
          </Card>

          <Card
            title="Local repos"
            icon={<GitBranch className="h-3.5 w-3.5" aria-hidden />}
            tone="text-fg-muted"
            count={`${dirty.length} not clean`}
            empty={dirty.length === 0}
            emptyText="All working trees clean"
            footer={<Footer shown={SHOWN} total={dirty.length} tab="projects" label="repos" />}
          >
            {dirty.slice(0, SHOWN).map((d) => (
              <AppLink
                key={d.project_id}
                tab="projects"
                params={{ project: d.project_id }}
                onClick={() => switched(d.project_id, d.project_name)}
                className="hit-target flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-caption text-fg hover:bg-line"
              >
                <span className="truncate font-medium">{d.project_name}</span>
                <span className="shrink-0 font-mono text-caption text-fg-muted">
                  {[
                    d.dirty_count > 0 ? { n: d.dirty_count, w: "changed", t: "uncommitted changes" } : null,
                    d.ahead > 0 ? { n: d.ahead, w: "ahead", t: "commits not pushed" } : null,
                    d.behind > 0 ? { n: d.behind, w: "behind", t: "commits not pulled" } : null,
                  ]
                    .filter((x): x is { n: number; w: string; t: string } => x !== null)
                    .map((x) => (
                      <span key={x.w} title={`${x.n} ${x.t}`} className="ml-1.5">
                        {x.n} {x.w}
                      </span>
                    ))}
                </span>
              </AppLink>
            ))}
          </Card>

          <Card
            title="Blocked tasks"
            icon={<CheckSquare className="h-3.5 w-3.5" aria-hidden />}
            tone="text-danger"
            count={`${blocked.length} blocked`}
            empty={blocked.length === 0}
            emptyText="No blocked tasks"
            footer={<Footer shown={SHOWN} total={blocked.length} tab="tasks" label="tasks" />}
          >
            {blocked.slice(0, SHOWN).map((t) => (
              <AppLink
                key={t.id}
                tab="tasks"
                className="hit-target flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-caption text-fg hover:bg-line"
              >
                <span className="truncate">
                  <span className="font-mono text-fg-muted">{t.id}</span> {t.title}
                </span>
              </AppLink>
            ))}
          </Card>
        </div>
      )}

      {mergeTarget && (
        <MergeDialog
          detail={mergeTarget.detail}
          repo={mergeTarget.repo}
          warnings={mergeTarget.warnings}
          onCancel={() => setMergeTarget(null)}
          onConfirm={confirmMerge}
        />
      )}
    </div>
  );
}
