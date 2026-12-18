// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Bot,
  CheckCircle2,
  CircleDot,
  Loader2,
  MessageCircleQuestion,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Stethoscope,
  WifiOff,
  XCircle,
  type LucideIcon,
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
import { useTab } from "../lib/urlState";
import { useListNav } from "../lib/shortcuts/useListNav";
import { RUN_STATE_LABELS, runDisplayState, type RunDisplayState } from "../lib/runDisplayState";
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
  "control w-full rounded-lg border border-line bg-raised px-3 text-body text-fg focus:border-accent md:text-caption";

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
  const isActive = useTab() === "make";
  const filterRef = useRef<HTMLInputElement>(null);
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

  // Enter / o goes through run(), the same path (and confirm) as clicking the row.
  const { rowProps } = useListNav({
    listKey: "make",
    items: filtered,
    getId: (t) => t.name,
    enabled: isActive,
    onOpen: (name) => {
      const t = filtered.find((x) => x.name === name);
      if (t && starting === null) void run(t);
    },
    searchRef: filterRef,
  });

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
      start: (override) =>
        api.createRun({
          project_id: proj,
          repo_path: proj ? undefined : job.dir,
          title: `Fix make ${job.target} (${job.source_name})`,
          prompt,
          ...(override ? { engine: override.engine, ...(override.model ? { model: override.model } : {}) } : {}),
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
    "control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90";

  // The name column of the target index is as wide as the longest name, so descriptions align.
  const nameCh = Math.min(16, Math.max(6, ...targets.map((t) => t.name.length)));
  const jobDur = job ? jobDuration(job) : null;

  return (
    <div className="flex h-full flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      {/* Targets: the Makefile, read like `make help` */}
      <div className="shrink-0 p-4 sm:p-6 lg:min-h-0 lg:max-w-xl lg:flex-1 lg:shrink lg:overflow-y-auto lg:border-r lg:border-line">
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
              className="control inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${targetsFetching ? "animate-spin" : ""}`} aria-hidden />
              Refresh targets
            </button>
          }
        />

        <div className="mt-6 space-y-5">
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
              {source && (
                <div className="truncate font-mono text-caption text-fg-muted" title={source.dir} dir="rtl" style={{ textAlign: "left" }}>
                  <bdi>{source.dir}</bdi>
                </div>
              )}
            </div>
          )}

          {runError && <ErrorLine text={runError} />}
          {targetsError && (
            <ErrorState
              message={targetsError instanceof Error ? targetsError.message : "Failed to load targets"}
              onRetry={() => void refetchTargets()}
            />
          )}

          {sourceId && !targetsError && (
            <section aria-labelledby="make-targets-heading">
              <div className="flex min-h-8 items-center justify-between gap-3 border-b border-line pb-2">
                <h2 id="make-targets-heading" className="text-heading font-semibold text-fg">
                  Targets
                  {!targetsLoading && (
                    <span className="ml-2 font-normal tabular-nums text-fg-muted">
                      {filter.trim() ? `${filtered.length} of ${targets.length}` : targets.length}
                    </span>
                  )}
                </h2>
                {targets.length > 8 && (
                  <div className="relative w-44 sm:w-52">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted"
                      aria-hidden
                    />
                    <input
                      ref={filterRef}
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter targets"
                      aria-label="Filter targets"
                      className={`${inputCls} pl-8 placeholder:text-fg-muted`}
                    />
                  </div>
                )}
              </div>

              {source?.is_workbench && targets.some((t) => STOPS_WORKBENCH.has(t.name)) && (
                <p className="flex items-start gap-1.5 pt-2 pb-1 text-caption text-fg-muted">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                  Targets marked “stops Workbench” take this page offline; it reconnects when Workbench is back.
                </p>
              )}

              {targetsLoading ? (
                <div className="pt-3">
                  <ListSkeleton rows={4} label="Reading Makefile…" />
                </div>
              ) : (
                <ul className="divide-y divide-line/70" style={{ ["--name-col" as string]: `${nameCh + 1}ch` }}>
                  {filtered.map((t) => {
                    const risky = Boolean(source?.is_workbench && STOPS_WORKBENCH.has(t.name));
                    const desc = cleanTargetDescription(t.description);
                    const busy = starting === t.name;
                    return (
                      <li key={t.name} {...rowProps(t.name)}>
                        <button
                          type="button"
                          onClick={() => run(t)}
                          disabled={starting !== null}
                          aria-label={`Run make ${t.name}`}
                          className="group relative grid w-full min-w-0 grid-cols-[1fr_auto] items-start gap-x-4 gap-y-0.5 py-2.5 pr-1 pl-3 text-left font-mono text-caption transition-colors hover:bg-raised/70 focus-visible:bg-raised/70 disabled:opacity-60 sm:grid-cols-[var(--name-col)_1fr_auto]"
                        >
                          {/* Rail: amber marks a target that stops Workbench; accent shows the hovered row. */}
                          <span
                            aria-hidden
                            className={`absolute inset-y-1.5 left-0 w-0.5 rounded-full ${
                              risky ? "bg-warning" : "bg-transparent group-hover:bg-accent/60"
                            }`}
                          />
                          <span className="min-w-0 font-mono text-caption font-semibold leading-5 text-fg [overflow-wrap:anywhere]">
                            {t.name}
                          </span>
                          <span className="col-start-1 row-start-2 min-w-0 font-sans text-caption leading-5 sm:col-start-2 sm:row-start-1">
                            <span className={desc ? "text-fg-muted" : "italic text-fg-muted/70"}>
                              {desc || "No description"}
                            </span>
                            {(risky || LONG_RUNNING.has(t.name)) && (
                              <span className="mt-1 flex flex-wrap gap-1.5">
                                {risky && (
                                  <span className="inline-flex items-center gap-1 rounded border border-warning/30 bg-warning/10 px-1.5 font-medium text-warning">
                                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                                    Stops Workbench
                                  </span>
                                )}
                                {LONG_RUNNING.has(t.name) && (
                                  <span className="inline-flex items-center rounded border border-line px-1.5 text-fg-muted">
                                    Runs until stopped
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                          <span
                            aria-hidden
                            className={`col-start-2 row-span-2 row-start-1 flex h-5 w-5 items-center justify-center sm:col-start-3 ${
                              busy ? "text-accent" : risky ? "text-warning/70 group-hover:text-warning" : "text-fg-muted/60 group-hover:text-accent"
                            }`}
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : t.name === "restart" ? (
                              <RotateCw className="h-3.5 w-3.5" />
                            ) : t.name === "down" ? (
                              <Square className="h-3 w-3" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!targetsLoading && filtered.length === 0 && (
                <div className="pt-3">
                  {filter.trim() ? (
                    <NoResults query={filter.trim()} onClear={() => setFilter("")} />
                  ) : (
                    <EmptyState title="No targets" body="This Makefile declares no targets." />
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Transcript + history */}
      <div className="flex shrink-0 flex-col border-t border-line bg-raised/30 lg:min-h-0 lg:flex-1 lg:shrink lg:border-t-0">
        <div className={`${jobId ? "flex" : "hidden lg:flex"} min-h-0 flex-1 flex-col`}>
          {/* Prompt header: the command as it was typed, then where it ran. */}
          <div className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-2.5 sm:px-5">
            {job ? (
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="min-w-0 truncate font-mono text-body font-semibold text-fg">
                    <span className="select-none text-accent">$ </span>make {job.target}
                  </span>
                  <StatusBadge status={job.status} />
                </div>
                <div className="mt-0.5 flex min-w-0 items-baseline gap-2 text-caption text-fg-muted">
                  <span className="shrink-0 font-medium">{job.source_name}</span>
                  <span className="min-w-0 truncate font-mono" title={job.dir}>
                    {job.dir}
                  </span>
                </div>
              </div>
            ) : (
              <span className="font-mono text-body text-fg-muted">
                <span className="select-none text-accent">$ </span>make
              </span>
            )}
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
                  className="control inline-flex items-center gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-3 text-caption font-medium text-danger hover:bg-danger/20"
                >
                  <Square className="h-3 w-3" aria-hidden /> Stop
                </button>
              )}
            </div>
          </div>

          {reconnecting && (
            <div className="flex shrink-0 items-center gap-2 border-b border-warning/20 bg-warning/10 px-4 py-2 text-caption text-warning sm:px-5">
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
              Workbench is unreachable. Waiting for it to come back{failureCount > 1 ? ` (${failureCount})` : ""}…
            </div>
          )}

          {diagnosis && job?.status === "failed" && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-danger/20 bg-danger/5 px-4 py-2.5 text-caption sm:px-5">
              <span
                className="inline-flex items-center gap-1.5 font-semibold text-fg first-letter:uppercase"
                title={`jev ${diagnosis.confidence.toFixed(2)}`}
              >
                <Stethoscope className="h-3.5 w-3.5 text-danger" aria-hidden /> {diagnosis.kind.replace(/_/g, " ")}
              </span>
              <span className="min-w-0 flex-1 text-fg-muted">{diagnosis.suggestion}</span>
              {diagnosis.action === "rerun" && (
                <button type="button" onClick={rerunJob} className={primaryBtn}>
                  <RotateCw className="h-3 w-3" aria-hidden /> Rerun
                </button>
              )}
              {diagnosis.action === "fix" && (
                <span className="flex items-center gap-2">
                  <PermissionModeChip mode={agentMode} />
                  <button type="button" onClick={fixWithAgent} className={primaryBtn}>
                    <Bot className="h-3 w-3" aria-hidden /> Fix with agent
                  </button>
                </span>
              )}
              {diagnosis.action === "check_environment" && (
                <span className="text-caption text-fg-muted">Check the environment, then rerun.</span>
              )}
              {fixMsg && <span className="w-full text-caption text-fg-muted">{fixMsg}</span>}
            </div>
          )}

          <pre
            ref={outRef}
            className="min-h-48 flex-1 overflow-auto whitespace-pre-wrap break-words bg-surface px-4 py-4 font-mono text-caption leading-relaxed text-fg sm:px-5"
          >
            {job ? (
              <>
                {job.output_truncated && <span className="text-fg-muted">… earlier output trimmed …{"\n"}</span>}
                {job.output ?? ""}
                {job.status === "running" && <span className="text-accent motion-safe:animate-pulse">▍</span>}
                {job.status !== "running" && <ExitLine job={job} duration={jobDur} />}
              </>
            ) : (
              <span className="font-sans text-body text-fg-muted">
                Pick a target to run it. Its output streams here, and the job keeps running if you leave.
              </span>
            )}
          </pre>
        </div>

        {jobs.length > 0 && (
          <section aria-labelledby="make-jobs-heading" className="max-h-60 shrink-0 overflow-y-auto border-t border-line">
            <div className="sticky top-0 z-10 flex items-baseline justify-between gap-2 bg-surface px-4 pt-3 pb-2 sm:px-5">
              <h2 id="make-jobs-heading" className="text-caption font-semibold text-fg">
                Recent jobs
              </h2>
              <span className="text-caption tabular-nums text-fg-muted">last {jobs.length}</span>
            </div>
            <ul className="bg-surface pb-1">
              {jobs.map((j) => {
                const dur = jobDuration(j);
                const selected = j.id === jobId;
                return (
                  <li key={j.id}>
                    <button
                      type="button"
                      onClick={() => setJobId(j.id)}
                      aria-current={selected ? "true" : undefined}
                      className={`relative grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-1.5 text-left text-caption hover:bg-raised sm:px-5 ${
                        selected ? "bg-raised" : ""
                      }`}
                    >
                      {selected && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
                      <JobGlyph status={j.status} />
                      <span className="min-w-0 truncate">
                        <span className="font-mono text-fg">make {j.target}</span>
                        <span className="ml-2 text-fg-muted">{j.source_name}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3 tabular-nums text-fg-muted">
                        {j.exit_code != null && j.status !== "succeeded" && (
                          <span className="font-mono text-danger">exit {j.exit_code}</span>
                        )}
                        {dur && <span className="hidden w-10 text-right sm:inline">{dur}</span>}
                        <span className="whitespace-nowrap text-right" title={formatFullTime(j.started_at)}>
                          {formatTime(j.started_at)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

const GLYPHS: Record<RunDisplayState, { Icon: LucideIcon; cls: string }> = {
  live: { Icon: CircleDot, cls: "text-accent motion-safe:animate-pulse" },
  needs_you: { Icon: MessageCircleQuestion, cls: "text-warning" },
  done: { Icon: CheckCircle2, cls: "text-success" },
  failed: { Icon: XCircle, cls: "text-danger" },
  cancelled: { Icon: Ban, cls: "text-fg-muted" },
};

/** A job's state as one coloured icon, labelled for screen readers (the full badge is in the transcript header). */
function JobGlyph({ status }: { status: string }) {
  const state = runDisplayState({ status });
  const { Icon, cls } = GLYPHS[state];
  return (
    <span title={RUN_STATE_LABELS[state]} className="flex">
      <Icon className={`h-3.5 w-3.5 ${cls}`} aria-hidden />
      <span className="visually-hidden">{RUN_STATE_LABELS[state]}</span>
    </span>
  );
}

/** The transcript's last line: how the job ended, like a shell would report it. */
function ExitLine({ job, duration }: { job: MakeJob; duration: string | null }) {
  const after = duration ? ` after ${duration}` : "";
  const [text, cls] =
    job.status === "succeeded"
      ? [`Finished${duration ? ` in ${duration}` : ""}, exit 0`, "text-success border-success/30"]
      : job.status === "cancelled"
        ? [`Stopped${after}`, "text-fg-muted border-line"]
        : job.status === "lost"
          ? ["Workbench lost track of this job when it restarted", "text-danger border-danger/30"]
          : [`Failed${job.exit_code != null ? ` with exit ${job.exit_code}` : ""}${after}`, "text-danger border-danger/30"];
  return (
    <span className={`mt-4 block border-t border-dashed pt-2 font-semibold ${cls}`}>
      {text}
    </span>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
}
