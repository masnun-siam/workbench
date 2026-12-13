// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Hammer,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Stethoscope,
  WifiOff,
} from "lucide-react";
import { api } from "../api";
import { StatusBadge } from "../components/StatusBadge";
import { Field } from "../components/ui/Field";
import { NoResults, EmptyState, ErrorState } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { ListSkeleton } from "../components/ui/Skeleton";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useConfirm } from "../lib/confirm";
import { formatDuration, formatFullTime, formatTime } from "../lib/format";
import {
  STOPS_WORKBENCH,
  cleanTargetDescription,
  confirmBody,
  isReadOnlyTarget,
} from "../lib/makeTargets";
import type { MakeJob, MakeSource, MakeTarget } from "../types";

const LONG_RUNNING = new Set(["dev", "logs", "watch", "serve"]);
const DANGER_TARGETS = ["down", "restart", "rebuild", "android-publish"];

const inputCls =
  "hit-target w-full rounded-lg border border-line bg-raised px-3 py-2.5 text-sm text-fg focus:border-accent md:py-2 md:text-xs";

function jobDuration(j: MakeJob): string | null {
  if (!j.finished_at) return null;
  const ms = Date.parse(j.finished_at) - Date.parse(j.started_at);
  return Number.isFinite(ms) ? formatDuration(ms) : null;
}

export function MakePage() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const launchAgent = useAgentLaunch();
  const [sourceId, setSourceId] = useState("");
  const [filter, setFilter] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [runError, setRunError] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const startingRef = useRef(false);
  const outRef = useRef<HTMLPreElement>(null);

  const {
    data: sources = [],
    isLoading: sourcesLoading,
    error: sourcesError,
    refetch: refetchSources,
  } = useQuery({
    queryKey: ["make-sources"],
    queryFn: api.makeSources,
  });

  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const agentMode = settings?.default_permission_mode ?? "plan";

  useEffect(() => {
    if (!sourceId && sources.length > 0) setSourceId(sources[0].id);
  }, [sources, sourceId]);

  const source: MakeSource | undefined = sources.find((s) => s.id === sourceId);

  const {
    data: targets = [],
    isLoading: targetsLoading,
    error: targetsError,
    refetch: refetchTargets,
    isFetching: targetsFetching,
  } = useQuery({
    queryKey: ["make-targets", sourceId],
    queryFn: () => api.makeTargets(sourceId),
    enabled: Boolean(sourceId),
  });

  const { data: jobs = [] } = useQuery({
    queryKey: ["make-jobs"],
    queryFn: api.makeJobs,
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "running") ? 2000 : 10000),
    retry: false,
  });

  const {
    data: job,
    error: jobError,
    failureCount,
  } = useQuery({
    queryKey: ["make-job", jobId],
    queryFn: () => api.makeJob(jobId!),
    enabled: Boolean(jobId),
    retry: false,
    // Keep polling through errors: `make restart` takes the daemon away for a moment.
    refetchInterval: (q) => {
      if (q.state.error) return 1500;
      return q.state.data?.status === "running" ? 1000 : false;
    },
  });

  // Whether the daemon is unreachable mid-job (e.g. during `make restart`).
  const reconnecting = Boolean(jobId && jobError && !(jobError as { status?: number }).status);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [job?.output]);

  useEffect(() => {
    if (job && job.status !== "running") qc.invalidateQueries({ queryKey: ["make-jobs"] });
  }, [job?.status, qc]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(
      (t) =>
        t.name.toLowerCase().includes(q) || cleanTargetDescription(t.description).toLowerCase().includes(q)
    );
  }, [targets, filter]);

  /** Starts the job. Throws on failure so a confirmation dialog can show it; one request per click. */
  const start = async (t: MakeTarget) => {
    if (!source || startingRef.current) return;
    startingRef.current = true;
    setRunError("");
    setStarting(t.name);
    try {
      const created = await api.runMake(source.id, t.name);
      setJobId(created.id);
      qc.setQueryData(["make-job", created.id], { ...created, status: "running", output: "" } as MakeJob);
      qc.invalidateQueries({ queryKey: ["make-jobs"] });
    } finally {
      startingRef.current = false;
      setStarting(null);
    }
  };

  const run = async (t: MakeTarget) => {
    if (!source || startingRef.current) return;
    if (!isReadOnlyTarget(t.name)) {
      await confirm({
        title: `Run make ${t.name}`,
        target: `${source.name} · ${source.dir}`,
        body: confirmBody(source, t.name),
        confirmLabel: `Run make ${t.name}`,
        danger: DANGER_TARGETS.includes(t.name),
        onConfirm: () => start(t),
      });
      return;
    }
    try {
      await start(t);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "Failed to start make");
    }
  };

  // jev diagnosis of a failed job: advisory, shown only when jev has a confident opinion.
  const { data: diag } = useQuery({
    queryKey: ["make-diagnosis", jobId],
    queryFn: () => api.makeJobDiagnosis(jobId!),
    enabled: Boolean(jobId && job?.status === "failed"),
    staleTime: Infinity,
    retry: false,
  });
  const diagnosis = diag?.diagnosis ?? null;
  const [fixMsg, setFixMsg] = useState("");

  const fixWithAgent = () => {
    if (!job) return;
    setFixMsg("");
    const proj = job.source === "workbench" ? undefined : job.source;
    const tail = (job.output ?? "").split("\n").slice(-60).join("\n");
    const prompt =
      `\`make ${job.target}\` failed in ${job.source_name} (${job.dir}), exit ${job.exit_code ?? "?"}. ` +
      `Diagnosis: ${diagnosis?.kind ?? "unknown"}. Find the cause and fix it, then re-run \`make ${job.target}\` to confirm.\n\n` +
      `Log tail:\n\`\`\`\n${tail}\n\`\`\``;
    void launchAgent({
      title: `Fix make ${job.target} (${job.source_name})`,
      mode: agentMode,
      skillOrPrompt: prompt,
      repo: job.dir,
      start: () =>
        api.createRun({
          project_id: proj,
          repo_path: proj ? undefined : job.dir,
          title: `Fix make ${job.target} (${job.source_name})`,
          prompt,
          permission_mode: agentMode,
        }),
    });
  };

  const rerunJob = () => {
    const t = targets.find((x) => x.name === job?.target);
    if (t && job?.source === sourceId) void run(t);
    else setFixMsg("Open the job's Makefile in the picker to re-run it.");
  };

  const cancel = async () => {
    if (!jobId) return;
    await api.cancelMakeJob(jobId).catch(() => undefined);
    qc.invalidateQueries({ queryKey: ["make-job", jobId] });
    qc.invalidateQueries({ queryKey: ["make-jobs"] });
  };

  const selfRebuilt =
    job?.status === "succeeded" &&
    job.source === "workbench" &&
    ["restart", "rebuild", "build", "up"].includes(job.target);

  const primaryBtn =
    "hit-target inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-surface hover:bg-accent/90";

  return (
    <div className="flex h-full flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      {/* Targets */}
      <div className="shrink-0 space-y-5 p-4 sm:p-6 lg:min-h-0 lg:max-w-xl lg:flex-1 lg:shrink lg:overflow-y-auto lg:border-r lg:border-line">
        <div className="flex items-start gap-2">
          <Hammer className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
          <div className="min-w-0 flex-1">
            <PageHeader
              title="Make"
              subtitle="Run Makefile targets of Workbench and your projects. Jobs keep running if you close the page."
              actions={
                <button
                  type="button"
                  onClick={() => {
                    qc.invalidateQueries({ queryKey: ["make-sources"] });
                    refetchTargets();
                  }}
                  className="hit-target inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-xs font-medium text-fg hover:bg-line"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${targetsFetching ? "animate-spin" : ""}`} aria-hidden />
                  Refresh targets
                </button>
              }
            />
          </div>
        </div>

        {sourcesError && (
          <ErrorState
            message={sourcesError instanceof Error ? sourcesError.message : "Failed to load"}
            onRetry={() => void refetchSources()}
          />
        )}

        {sourcesLoading ? (
          <ListSkeleton rows={2} label="Loading Makefiles…" />
        ) : sources.length === 0 ? (
          !sourcesError && (
            <EmptyState
              title="No Makefiles found"
              body="Add a project that has a Makefile in Projects & Issues."
            />
          )
        ) : (
          <div className="space-y-1.5">
            <Field label="Makefile">
              <Select
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setFilter("");
                }}
                className={inputCls}
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.is_workbench ? " (this app)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
            {source && <div className="truncate font-mono text-caption text-fg-muted">{source.dir}</div>}
          </div>
        )}

        {targets.length > 8 && (
          <Field label="Filter targets">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-3.5 w-3.5 text-fg-muted md:top-2.5" aria-hidden />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter targets…"
                className={`${inputCls} pl-9 placeholder:text-fg-muted`}
              />
            </div>
          </Field>
        )}

        {runError && <ErrorLine text={runError} />}
        {targetsError && (
          <ErrorState
            message={targetsError instanceof Error ? targetsError.message : "Failed to load targets"}
            onRetry={() => void refetchTargets()}
          />
        )}

        {source?.is_workbench && targets.some((t) => STOPS_WORKBENCH.has(t.name)) && (
          <p className="flex items-center gap-1.5 text-caption text-fg-muted">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
            Amber targets stop Workbench; this page reconnects when it is back.
          </p>
        )}

        {targetsLoading ? (
          <ListSkeleton rows={4} label="Reading Makefile…" />
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            {filtered.map((t) => {
              const risky = Boolean(source?.is_workbench && STOPS_WORKBENCH.has(t.name));
              const desc = cleanTargetDescription(t.description);
              return (
                <button
                  type="button"
                  key={t.name}
                  onClick={() => run(t)}
                  disabled={starting !== null}
                  className={`group flex min-h-14 min-w-0 items-start gap-3 rounded-xl border bg-raised/60 p-3 text-left transition-colors hover:bg-raised disabled:opacity-60 ${
                    risky ? "border-warning/30 hover:border-warning/50" : "border-line hover:border-fg-muted"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      risky ? "bg-warning/15 text-warning" : "bg-accent/15 text-accent"
                    }`}
                  >
                    {starting === t.name ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : t.name === "restart" ? (
                      <RotateCw className="h-3.5 w-3.5" aria-hidden />
                    ) : t.name === "down" ? (
                      <Square className="h-3.5 w-3.5" aria-hidden />
                    ) : (
                      <Play className="h-3.5 w-3.5" aria-hidden />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-xs font-semibold text-fg">
                      make {t.name}
                      {LONG_RUNNING.has(t.name) && (
                        <span className="ml-1.5 rounded bg-line px-1 py-0.5 font-sans text-caption font-medium text-fg-muted">
                          long-running
                        </span>
                      )}
                    </span>
                    {risky && (
                      <span className="mt-0.5 flex items-center gap-1 text-caption font-medium text-warning">
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                        Stops Workbench
                      </span>
                    )}
                    {desc && (
                      <span className="mt-0.5 block text-caption leading-snug text-fg-muted [overflow-wrap:anywhere]">
                        {desc}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {!targetsLoading && sourceId && !targetsError && filtered.length === 0 &&
          (filter.trim() ? (
            <NoResults query={filter.trim()} onClear={() => setFilter("")} />
          ) : (
            <EmptyState title="No targets" body="This Makefile declares no targets." />
          ))}
      </div>

      {/* Output + history */}
      <div className="flex shrink-0 flex-col border-t border-line lg:min-h-0 lg:flex-1 lg:shrink lg:border-t-0">
        <div className={`${jobId ? "flex" : "hidden lg:flex"} min-h-0 flex-1 flex-col`}>
          <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {job ? (
                <>
                  <span className="truncate font-mono text-xs text-fg">
                    {job.source_name}: make {job.target}
                  </span>
                  <StatusBadge status={job.status} />
                  {job.exit_code != null && job.status !== "succeeded" && (
                    <span className="font-mono text-caption text-fg-muted">exit {job.exit_code}</span>
                  )}
                </>
              ) : (
                <span className="text-xs text-fg-muted">Run a target to see its output here.</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {selfRebuilt && (
                <button type="button" onClick={() => window.location.reload()} className={primaryBtn}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Reload UI
                </button>
              )}
              {job?.status === "running" && !reconnecting && (
                <button
                  type="button"
                  onClick={cancel}
                  className="hit-target inline-flex items-center gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-3 text-xs font-medium text-danger hover:bg-danger/20"
                >
                  <Square className="h-3 w-3" aria-hidden /> Stop
                </button>
              )}
            </div>
          </div>

          {reconnecting && (
            <div className="flex shrink-0 items-center gap-2 border-b border-warning/20 bg-warning/10 px-4 py-2 text-xs text-warning">
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
              Workbench is unreachable. Waiting for it to come back{failureCount > 1 ? ` (${failureCount})` : ""}…
            </div>
          )}

          {diagnosis && job?.status === "failed" && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-raised/50 px-4 py-2 text-xs">
              <span
                className="inline-flex items-center gap-1 rounded border border-line bg-line px-1.5 py-0.5 text-caption text-fg"
                title={`jev ${diagnosis.confidence.toFixed(2)}`}
              >
                <Stethoscope className="h-3 w-3" aria-hidden /> {diagnosis.kind.replace(/_/g, " ")}
              </span>
              <span className="min-w-0 flex-1 text-fg-muted">{diagnosis.suggestion}</span>
              {diagnosis.action === "rerun" && (
                <button type="button" onClick={rerunJob} className={primaryBtn}>
                  <RotateCw className="h-3 w-3" aria-hidden /> Rerun
                </button>
              )}
              {diagnosis.action === "fix" && (
                <>
                  <PermissionModeChip mode={agentMode} />
                  <button type="button" onClick={fixWithAgent} className={primaryBtn}>
                    <Bot className="h-3 w-3" aria-hidden /> Fix with agent
                  </button>
                </>
              )}
              {diagnosis.action === "check_environment" && (
                <span className="text-caption text-fg-muted">Check the environment, then rerun.</span>
              )}
              {fixMsg && <span className="w-full text-caption text-fg-muted">{fixMsg}</span>}
            </div>
          )}

          <pre
            ref={outRef}
            className="min-h-48 flex-1 overflow-auto whitespace-pre-wrap break-words bg-surface p-4 font-mono text-caption leading-relaxed text-fg"
          >
            {job?.output_truncated && <span className="text-fg-muted">… earlier output trimmed …{"\n"}</span>}
            {job?.output ?? ""}
            {job?.status === "running" && <span className="animate-pulse text-accent">▍</span>}
          </pre>
        </div>

        {jobs.length > 0 && (
          <div className="max-h-56 shrink-0 overflow-y-auto border-t border-line">
            <div className="sticky top-0 flex items-baseline justify-between gap-2 bg-surface px-4 pt-3 pb-1.5 text-caption text-fg-muted">
              <span className="font-semibold uppercase tracking-wider">Recent jobs</span>
              <span>Showing the last {jobs.length} jobs</span>
            </div>
            {jobs.map((j) => {
              const dur = jobDuration(j);
              return (
                <button
                  type="button"
                  key={j.id}
                  onClick={() => setJobId(j.id)}
                  className={`flex w-full items-center justify-between gap-3 border-l-2 px-4 py-2 text-left text-xs hover:bg-raised ${
                    j.status === "failed" ? "border-danger" : "border-transparent"
                  } ${j.id === jobId ? "bg-raised" : ""}`}
                >
                  <span className="min-w-0 truncate">
                    <span className="text-fg-muted">{j.source_name}</span>{" "}
                    <span className="font-mono text-fg">make {j.target}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-caption text-fg-muted">
                    <span className="hidden items-center gap-1.5 sm:inline-flex">
                      <span title={formatFullTime(j.started_at)}>{formatTime(j.started_at)}</span>
                      {dur && <span>· {dur}</span>}
                      {j.exit_code != null && j.status !== "succeeded" && (
                        <span className="font-mono">· exit {j.exit_code}</span>
                      )}
                    </span>
                    <StatusBadge status={j.status} />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
}
