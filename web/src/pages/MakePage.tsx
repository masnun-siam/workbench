import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Bot, Hammer, Loader2, Play, RefreshCw, RotateCw, Search, Square, Stethoscope, WifiOff } from "lucide-react";
import { api } from "../api";
import { StatusBadge } from "../components/StatusBadge";
import type { MakeJob, MakeSource, MakeTarget } from "../types";

/** Workbench targets that take this daemon down: confirm first, and explain what happens. */
const SELF_TARGET_NOTES: Record<string, string> = {
  restart:
    "Workbench will stop and start again. This page loses its connection for a few seconds and reconnects by itself.",
  rebuild:
    "Workbench will rebuild, then stop and start on the new binary. This page loses its connection for a few seconds and reconnects by itself.",
  down: "Workbench will stop, and this UI goes offline. To start it again, run `make up` in a terminal.",
  up: "Workbench is already running, so this only prints its URLs.",
  dev: "This starts the hot-reload dev servers and keeps running until you stop it here.",
  logs: "This follows the server log and keeps running until you stop it here.",
};

const LONG_RUNNING = new Set(["dev", "logs", "watch", "serve"]);

function formatTime(iso?: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function MakePage() {
  const qc = useQueryClient();
  const [sourceId, setSourceId] = useState("");
  const [filter, setFilter] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [runError, setRunError] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const outRef = useRef<HTMLPreElement>(null);

  const { data: sources = [], isLoading: sourcesLoading, error: sourcesError } = useQuery({
    queryKey: ["make-sources"],
    queryFn: api.makeSources,
  });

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
      (t) => t.name.toLowerCase().includes(q) || (t.description ?? "").toLowerCase().includes(q)
    );
  }, [targets, filter]);

  const run = async (t: MakeTarget) => {
    if (!source) return;
    const note = source.is_workbench ? SELF_TARGET_NOTES[t.name] : undefined;
    if (note && !window.confirm(`make ${t.name}\n\n${note}\n\nRun it?`)) return;
    setRunError("");
    setStarting(t.name);
    try {
      const created = await api.runMake(source.id, t.name);
      setJobId(created.id);
      qc.setQueryData(["make-job", created.id], { ...created, status: "running", output: "" } as MakeJob);
      qc.invalidateQueries({ queryKey: ["make-jobs"] });
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "Failed to start make");
    } finally {
      setStarting(null);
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

  const fixWithAgent = async () => {
    if (!job) return;
    setFixMsg("");
    try {
      const proj = job.source === "workbench" ? undefined : job.source;
      const tail = (job.output ?? "").split("\n").slice(-60).join("\n");
      const r = await api.createRun({
        project_id: proj,
        repo_path: proj ? undefined : job.dir,
        title: `Fix make ${job.target} (${job.source_name})`,
        prompt:
          `\`make ${job.target}\` failed in ${job.source_name} (${job.dir}), exit ${job.exit_code ?? "?"}. ` +
          `Diagnosis: ${diagnosis?.kind ?? "unknown"}. Find the cause and fix it, then re-run \`make ${job.target}\` to confirm.\n\n` +
          `Log tail:\n\`\`\`\n${tail}\n\`\`\``,
      });
      setFixMsg(`Fix run started (${r.id.slice(0, 8)}) — see Runs.`);
    } catch (e) {
      setFixMsg(e instanceof Error ? e.message : "Failed to start fix run");
    }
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

  return (
    <div className="flex h-full flex-col overflow-hidden lg:flex-row">
      {/* Targets */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 lg:max-w-xl lg:border-r lg:border-zinc-800">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold text-zinc-100">
              <Hammer className="h-5 w-5 text-indigo-400" /> Make
            </h1>
            <p className="text-xs text-zinc-400">
              Run Makefile targets of Workbench and your projects. Jobs keep running if you close
              the page.
            </p>
          </div>
          <button
            onClick={() => {
              qc.invalidateQueries({ queryKey: ["make-sources"] });
              refetchTargets();
            }}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 md:min-h-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${targetsFetching ? "animate-spin" : ""}`} />
            Reload
          </button>
        </div>

        {sourcesError && (
          <ErrorLine text={sourcesError instanceof Error ? sourcesError.message : "Failed to load"} />
        )}

        {sourcesLoading ? (
          <div className="text-xs text-zinc-500">Loading…</div>
        ) : sources.length === 0 ? (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 text-xs text-zinc-400">
            No Makefiles found. Add a project that has a Makefile in Projects & Issues.
          </div>
        ) : (
          <div className="space-y-1.5">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Makefile
            </label>
            <Select
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value);
                setFilter("");
              }}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-sm text-zinc-100 outline-none focus:border-indigo-500 md:py-2 md:text-xs"
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.is_workbench ? " (this app)" : ""}
                </option>
              ))}
            </Select>
            {source && <div className="truncate font-mono text-[10px] text-zinc-500">{source.dir}</div>}
          </div>
        )}

        {targets.length > 8 && (
          <div className="relative">
            <Search className="absolute left-3 top-3 h-3.5 w-3.5 text-zinc-500 md:top-2.5" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter targets…"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2.5 pl-9 pr-3 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500 md:py-2"
            />
          </div>
        )}

        {runError && <ErrorLine text={runError} />}
        {targetsError && (
          <ErrorLine text={targetsError instanceof Error ? targetsError.message : "Failed to load targets"} />
        )}

        {targetsLoading ? (
          <div className="text-xs text-zinc-500">Reading Makefile…</div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            {filtered.map((t) => {
              const risky = source?.is_workbench && (t.name === "down" || t.name === "restart");
              return (
                <button
                  key={t.name}
                  onClick={() => run(t)}
                  disabled={starting !== null}
                  className={`group flex min-h-14 min-w-0 items-start gap-3 rounded-xl border bg-zinc-900/60 p-3 text-left transition-colors hover:bg-zinc-900 disabled:opacity-60 ${
                    risky ? "border-amber-500/30 hover:border-amber-500/50" : "border-zinc-800 hover:border-zinc-700"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      risky ? "bg-amber-500/15 text-amber-300" : "bg-indigo-500/15 text-indigo-300"
                    }`}
                  >
                    {starting === t.name ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : t.name === "restart" ? (
                      <RotateCw className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-xs font-semibold text-zinc-100">
                      make {t.name}
                      {LONG_RUNNING.has(t.name) && (
                        <span className="ml-1.5 rounded bg-zinc-800 px-1 py-0.5 font-sans text-[9px] font-medium uppercase text-zinc-400">
                          long-running
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-zinc-400 [overflow-wrap:anywhere]">
                      {t.description || "No description"}
                    </span>
                  </span>
                </button>
              );
            })}
            {!targetsLoading && sourceId && filtered.length === 0 && !targetsError && (
              <div className="text-xs text-zinc-500">No targets.</div>
            )}
          </div>
        )}
      </div>

      {/* Output + history */}
      <div className="flex min-h-0 flex-1 flex-col border-t border-zinc-800 lg:border-t-0">
        <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {job ? (
              <>
                <span className="truncate font-mono text-xs text-zinc-200">
                  {job.source_name}: make {job.target}
                </span>
                <StatusBadge status={job.status} />
                {job.exit_code != null && job.status !== "succeeded" && (
                  <span className="font-mono text-[10px] text-zinc-500">exit {job.exit_code}</span>
                )}
              </>
            ) : (
              <span className="text-xs text-zinc-500">Run a target to see its output here.</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {selfRebuilt && (
              <button
                onClick={() => window.location.reload()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-500 md:min-h-0 md:py-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reload UI
              </button>
            )}
            {job?.status === "running" && !reconnecting && (
              <button
                onClick={cancel}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/20 md:min-h-0 md:py-1.5"
              >
                <Square className="h-3 w-3" /> Stop
              </button>
            )}
          </div>
        </div>

        {reconnecting && (
          <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
            <WifiOff className="h-3.5 w-3.5 shrink-0" />
            Workbench is unreachable — waiting for it to come back{failureCount > 1 ? ` (${failureCount})` : ""}…
          </div>
        )}

        {diagnosis && job?.status === "failed" && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900/50 px-4 py-2 text-xs">
            <span
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300"
              title={`jev ${diagnosis.confidence.toFixed(2)}`}
            >
              <Stethoscope className="h-3 w-3" /> {diagnosis.kind.replace(/_/g, " ")}
            </span>
            <span className="min-w-0 flex-1 text-zinc-400">{diagnosis.suggestion}</span>
            {diagnosis.action === "rerun" && (
              <button
                onClick={rerunJob}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
              >
                <RotateCw className="h-3 w-3" /> Rerun
              </button>
            )}
            {diagnosis.action === "fix" && (
              <button
                onClick={fixWithAgent}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
              >
                <Bot className="h-3 w-3" /> Fix with agent
              </button>
            )}
            {diagnosis.action === "check_environment" && (
              <span className="text-[11px] text-zinc-500">Check the environment, then rerun.</span>
            )}
            {fixMsg && <span className="w-full text-[11px] text-zinc-400">{fixMsg}</span>}
          </div>
        )}

        <pre
          ref={outRef}
          className="min-h-48 flex-1 overflow-auto whitespace-pre-wrap break-words bg-black/40 p-4 font-mono text-[11px] leading-relaxed text-zinc-300"
        >
          {job?.output_truncated && <span className="text-zinc-500">… earlier output trimmed …{"\n"}</span>}
          {job?.output ?? ""}
          {job?.status === "running" && <span className="animate-pulse text-indigo-400">▍</span>}
        </pre>

        {jobs.length > 0 && (
          <div className="max-h-56 shrink-0 overflow-y-auto border-t border-zinc-800">
            <div className="sticky top-0 bg-zinc-950 px-4 pt-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Recent jobs
            </div>
            {jobs.map((j) => (
              <button
                key={j.id}
                onClick={() => setJobId(j.id)}
                className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-xs hover:bg-zinc-900 ${
                  j.id === jobId ? "bg-zinc-900" : ""
                }`}
              >
                <span className="min-w-0 truncate">
                  <span className="text-zinc-400">{j.source_name}</span>{" "}
                  <span className="font-mono text-zinc-200">make {j.target}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="hidden text-[10px] text-zinc-500 sm:inline">{formatTime(j.started_at)}</span>
                  <StatusBadge status={j.status} />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
      <AlertCircle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
}
