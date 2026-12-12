import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  GitBranch,
  GitMerge,
  GitPullRequest,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { api } from "../api";

interface HomePulseStripProps {
  onSelectRun: (runId: string) => void;
  onSelectProject: (projectId: string) => void;
  onNavigate: (tab: string) => void;
}

export function HomePulseStrip({
  onSelectRun,
  onSelectProject,
  onNavigate,
}: HomePulseStripProps) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<"pinned" | "all">("pinned");
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const { data: pulse, isLoading } = useQuery({
    queryKey: ["pulse", scope],
    queryFn: () => api.getPulse(scope),
    refetchInterval: 60000,
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    setNotice("");
    try {
      const fresh = await api.refreshPulse(scope);
      qc.setQueryData(["pulse", scope], fresh);
    } finally {
      setRefreshing(false);
    }
  };

  const handleMergePr = async (projectId: string, prNumber: number) => {
    const key = `merge:${projectId}:${prNumber}`;
    setBusyKey(key);
    setNotice("");
    try {
      await api.mergePr(projectId, prNumber, { method: "squash", delete_branch: false });
      setNotice(`Merged PR #${prNumber}`);
      await handleRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : `Failed to merge PR #${prNumber}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRerunCi = async (projectId: string, prNumber: number) => {
    const key = `ci:${projectId}:${prNumber}`;
    setBusyKey(key);
    setNotice("");
    try {
      await api.rerunFailedChecks(projectId, prNumber);
      setNotice(`Re-running failed CI on PR #${prNumber}`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : `Failed to rerun CI on PR #${prNumber}`);
    } finally {
      setBusyKey(null);
    }
  };

  const waiting = pulse?.waiting_runs ?? [];
  const prs = pulse?.prs ?? [];
  const dirty = pulse?.dirty_repos ?? [];
  const blocked = pulse?.blocked_tasks ?? [];
  const totalSignals = waiting.length + prs.length + dirty.length + blocked.length;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-indigo-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Today · Pulse
          </h2>
          {!isLoading && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-400">
              {totalSignals === 0 ? "All clear" : `${totalSignals} active`}
            </span>
          )}
          {notice && <span className="text-[11px] text-indigo-300">{notice}</span>}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
            <button
              onClick={() => setScope("pinned")}
              className={`rounded-md px-2 py-0.5 transition ${
                scope === "pinned"
                  ? "bg-zinc-800 text-zinc-100 font-medium"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              Pinned
            </button>
            <button
              onClick={() => setScope("all")}
              className={`rounded-md px-2 py-0.5 transition ${
                scope === "all"
                  ? "bg-zinc-800 text-zinc-100 font-medium"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              All Projects
            </button>
          </div>
          <button
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            title="Refresh Pulse (bypasses 3m PR cache)"
            className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg bg-zinc-800/40" />
          ))}
        </div>
      ) : totalSignals === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-950/10 px-3 py-2 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          Clean slate — no waiting runs, failing/ready PRs, dirty repos, or blocked tasks.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {/* 1. Waiting Runs */}
          <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/60 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-amber-300">
              <span className="flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5" /> Waiting Runs
              </span>
              <span className="font-mono text-[10px] text-zinc-400">{waiting.length}</span>
            </div>
            {waiting.length === 0 ? (
              <div className="text-[11px] text-zinc-500">None waiting</div>
            ) : (
              <div className="space-y-1">
                {waiting.slice(0, 3).map((r) => (
                  <button
                    key={r.id}
                    onClick={() => onSelectRun(r.id)}
                    className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-[11px] text-zinc-200 hover:bg-amber-500/10"
                  >
                    <span className="truncate">{r.title}</span>
                    <span className="shrink-0 text-[10px] text-amber-300">Reply →</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 2. PRs Ready / Failing CI */}
          <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/60 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-sky-300">
              <span className="flex items-center gap-1.5">
                <GitPullRequest className="h-3.5 w-3.5" /> PRs
              </span>
              <span className="font-mono text-[10px] text-zinc-400">{prs.length}</span>
            </div>
            {prs.length === 0 ? (
              <div className="text-[11px] text-zinc-500">No ready or failing PRs</div>
            ) : (
              <div className="space-y-1.5">
                {prs.slice(0, 3).map((pr) => (
                  <div
                    key={`${pr.project_id}:${pr.number}`}
                    className="flex items-center justify-between gap-1.5 text-[11px]"
                  >
                    <button
                      onClick={() => {
                        onSelectProject(pr.project_id);
                        onNavigate("pr-review");
                      }}
                      className="min-w-0 flex-1 truncate text-left text-zinc-200 hover:text-indigo-300"
                      title={`${pr.project_name} #${pr.number}: ${pr.title}`}
                    >
                      <span className="text-zinc-500">#{pr.number}</span> {pr.title}
                    </button>
                    {pr.kind === "ready_to_merge" ? (
                      <button
                        onClick={() => void handleMergePr(pr.project_id, pr.number)}
                        disabled={busyKey === `merge:${pr.project_id}:${pr.number}`}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
                      >
                        <GitMerge className="h-2.5 w-2.5" /> Merge
                      </button>
                    ) : (
                      <button
                        onClick={() => void handleRerunCi(pr.project_id, pr.number)}
                        disabled={busyKey === `ci:${pr.project_id}:${pr.number}`}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
                      >
                        <RotateCcw className="h-2.5 w-2.5" /> Rerun
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Dirty / Unpushed Repos */}
          <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/60 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-violet-300">
              <span className="flex items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5" /> Local Repos
              </span>
              <span className="font-mono text-[10px] text-zinc-400">{dirty.length}</span>
            </div>
            {dirty.length === 0 ? (
              <div className="text-[11px] text-zinc-500">All working trees clean</div>
            ) : (
              <div className="space-y-1">
                {dirty.slice(0, 3).map((d) => (
                  <button
                    key={d.project_id}
                    onClick={() => {
                      onSelectProject(d.project_id);
                      onNavigate("projects");
                    }}
                    className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-[11px] text-zinc-200 hover:bg-zinc-800/80"
                  >
                    <span className="truncate font-medium">{d.project_name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                      {d.dirty_count > 0 ? `${d.dirty_count}Δ` : ""}
                      {d.ahead > 0 ? ` ↑${d.ahead}` : ""}
                      {d.behind > 0 ? ` ↓${d.behind}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 4. Blocked tsk Tasks */}
          <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/60 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-rose-300">
              <span className="flex items-center gap-1.5">
                <CheckSquare className="h-3.5 w-3.5" /> Blocked Tasks
              </span>
              <span className="font-mono text-[10px] text-zinc-400">{blocked.length}</span>
            </div>
            {blocked.length === 0 ? (
              <div className="text-[11px] text-zinc-500">No blocked tasks</div>
            ) : (
              <div className="space-y-1">
                {blocked.slice(0, 3).map((t) => (
                  <button
                    key={t.id}
                    onClick={() => onNavigate("tasks")}
                    className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-[11px] text-zinc-200 hover:bg-zinc-800/80"
                  >
                    <span className="truncate">
                      <span className="font-mono text-zinc-500">{t.id}</span> {t.title}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
