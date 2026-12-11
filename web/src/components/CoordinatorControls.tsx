import { useEffect, useState } from "react";
import Select from "./Select";
import { Loader2, Pause, Play, Plus, X } from "lucide-react";
import { api } from "../api";
import type {
  CoordinatorRunSummary,
  CoordinatorTerminal,
  CreateCoordinatorRequest,
  CreateCoordinatorResponse,
  ProjectRecord,
} from "../types";

const TERMINALS: { value: CoordinatorTerminal; label: string }[] = [
  { value: "herdr", label: "Herdr" },
  { value: "rex", label: "Rex" },
  { value: "iterm", label: "iTerm" },
  { value: "tmux", label: "tmux" },
  { value: "wezterm", label: "WezTerm" },
  { value: "auto", label: "Auto" },
];

const inputCls =
  "w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-indigo-500 focus:outline-none";

function TerminalSelect({
  value,
  onChange,
}: {
  value: CoordinatorTerminal;
  onChange: (v: CoordinatorTerminal) => void;
}) {
  return (
    <Select
      value={value}
      onChange={(e) => onChange(e.target.value as CoordinatorTerminal)}
      title="Terminal the loop opens and types into sessions with"
      className="min-h-8 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-[11px] font-medium text-zinc-200"
    >
      {TERMINALS.map((t) => (
        <option key={t.value} value={t.value}>
          {t.label}
        </option>
      ))}
    </Select>
  );
}

/** Pause (pick: interrupt every session now, or only stop the loop) and Resume for one run. */
export function CoordinatorRunControls({
  run,
  onChanged,
}: {
  run: CoordinatorRunSummary;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [pausePicker, setPausePicker] = useState(false);
  const [terminal, setTerminal] = useState<CoordinatorTerminal>(
    (run.terminal as CoordinatorTerminal) || "herdr"
  );
  useEffect(() => {
    setTerminal((run.terminal as CoordinatorTerminal) || "herdr");
    setError("");
    setInfo("");
    setPausePicker(false);
  }, [run.repo_dir, run.id, run.terminal]);

  const act = async (fn: () => Promise<{ message?: string }>) => {
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const res = await fn();
      setInfo(res.message?.trim() ?? "");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const pause = (mode: "next" | "all") => {
    setPausePicker(false);
    act(() => api.pauseCoordinatorRun(run.repo_dir, run.id, mode));
  };
  const resume = () => act(() => api.resumeCoordinatorRun(run.repo_dir, run.id, terminal));

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        {run.is_live ? (
          <button
            onClick={() => setPausePicker(true)}
            disabled={busy}
            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pause className="h-3.5 w-3.5" />} Pause
          </button>
        ) : (
          <>
            <TerminalSelect value={terminal} onChange={setTerminal} />
            <button
              onClick={resume}
              disabled={busy}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Resume
            </button>
          </>
        )}
      </div>
      {error && <div className="max-w-xs whitespace-pre-wrap text-right text-[10px] text-rose-300">{error}</div>}
      {info && !error && (
        <div className="max-w-xs whitespace-pre-wrap text-right text-[10px] text-zinc-400">{info}</div>
      )}
      {pausePicker && <PauseModeModal onPick={pause} onClose={() => setPausePicker(false)} />}
    </div>
  );
}

/** Asks how to pause: interrupt every session now, or let them finish and only stop the loop. */
function PauseModeModal({ onPick, onClose }: { onPick: (mode: "next" | "all") => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const option =
    "flex w-full flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors";
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pause-mode-title"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-md flex-col rounded-t-2xl border border-zinc-800 bg-zinc-950 sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div id="pause-mode-title" className="text-sm font-semibold text-zinc-100">
            Pause this run
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-zinc-400 hover:bg-zinc-800">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex flex-col gap-2 p-4">
          <button
            onClick={() => onPick("all")}
            className={`${option} border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20`}
          >
            <span className="text-[13px] font-medium text-rose-200">Pause all now</span>
            <span className="text-[11px] leading-snug text-zinc-400">
              Stops the loop and presses Esc in every open session (implement and pr-grind). Each stops its
              current turn; panes stay open. Resume tells them to continue.
            </span>
          </button>
          <button
            onClick={() => onPick("next")}
            className={`${option} border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20`}
          >
            <span className="text-[13px] font-medium text-amber-200">Pause from the next ones</span>
            <span className="text-[11px] leading-snug text-zinc-400">
              Stops the loop only. Open sessions keep working, but nothing new launches, no session is woken and
              nothing is merged until you resume.
            </span>
          </button>
          <button
            onClick={onClose}
            className="mt-1 self-end rounded-lg px-3 py-1.5 text-[12px] text-zinc-400 hover:bg-zinc-800"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Form for `coordinator.sh init` in a registered project, then start the loop. */
export function NewCoordinatorModal({
  projects,
  defaultProjectId,
  onClose,
  onCreated,
}: {
  projects: ProjectRecord[];
  defaultProjectId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [projectId, setProjectId] = useState(defaultProjectId || projects[0]?.id || "");
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [max, setMax] = useState(3);
  const [grind, setGrind] = useState<"off" | "simple" | "full">("off");
  const [autoMerge, setAutoMerge] = useState(false);
  const [gate, setGate] = useState<NonNullable<CreateCoordinatorRequest["merge_gate"]>>("both");
  const [upToDate, setUpToDate] = useState(false);
  const [push, setPush] = useState<"off" | "on" | "rr">("off");
  const [terminal, setTerminal] = useState<CoordinatorTerminal>("herdr");
  const [defaultTerminal, setDefaultTerminal] = useState<string | null>(null);
  const [attachProxy, setAttachProxy] = useState(false);
  const [busy, setBusy] = useState<"" | "plan" | "create">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<CreateCoordinatorResponse | null>(null);
  const [planned, setPlanned] = useState(false);

  useEffect(() => {
    api
      .coordinatorDefaults()
      .then((d) => {
        if (!d.installed) setError("coordinator-plus is not installed (~/.claude/skills/coordinator-plus).");
        setDefaultTerminal(d.default_terminal ?? null);
        setTerminal((d.default_terminal as CoordinatorTerminal) || "auto");
      })
      .catch(() => {});
  }, []);

  // Any change invalidates the plan shown.
  useEffect(() => setPlanned(false), [projectId, source, destination, max, grind, autoMerge, gate, upToDate, push]);

  const proxyEligible = terminal === "herdr" || (terminal === "auto" && defaultTerminal === "herdr");
  const proxyOn = attachProxy && proxyEligible;

  const body = (dry: boolean): CreateCoordinatorRequest => ({
    project_id: projectId,
    source: source.trim(),
    destination: destination.trim() || undefined,
    max,
    grind: grind !== "off",
    grind_mode: grind === "off" ? undefined : grind,
    auto_merge: autoMerge,
    merge_gate: autoMerge ? gate : undefined,
    require_up_to_date: autoMerge && upToDate,
    push_queue: push !== "off",
    round_robin: push === "rr",
    dry_run: dry,
    start: !dry,
    terminal,
    attach_proxy: proxyOn,
  });

  const submit = async (dry: boolean) => {
    setBusy(dry ? "plan" : "create");
    setError("");
    try {
      const r = await api.createCoordinatorRun(body(dry));
      setResult(r);
      if (r.status === "no_destination") {
        if (r.last_destination && !destination) setDestination(r.last_destination);
        setError("A destination is required. The last one used in this repo was filled in; check it and try again.");
        return;
      }
      if (r.status === "dry_run") setPlanned(true);
      if (r.status === "created") {
        onCreated();
        if (!r.start_error && !r.coordinator_session_error && !r.proxy_error) onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const gateNeedsGrind = autoMerge && !["approval", "none"].includes(gate) && grind === "off";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-xl flex-col rounded-t-2xl border border-zinc-800 bg-zinc-950 sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">New coordinator-plus run</div>
          <button onClick={onClose} className="rounded p-1 text-zinc-400 hover:bg-zinc-800">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-xs">
          <label className="block space-y-1">
            <span className="text-zinc-400">Project (sessions launch here)</span>
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={inputCls}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.kind === "product_docs" ? "(product)" : ""} — {p.path}
                </option>
              ))}
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-zinc-400">Source</span>
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="Issues search, board view, milestone, label, epic link — or an issue / epic number"
              className={inputCls}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-zinc-400">Destination</span>
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder='Board view filtered to status:"In review" (blank: use the last one for this repo)'
              className={inputCls}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-zinc-400">Parallel sessions</span>
              <Select value={max} onChange={(e) => setMax(Number(e.target.value))} className={inputCls}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-zinc-400">pr-grind</span>
              <Select value={grind} onChange={(e) => setGrind(e.target.value as typeof grind)} className={inputCls}>
                <option value="off">Off</option>
                <option value="simple">Simple</option>
                <option value="full">Full</option>
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-zinc-400">Auto-merge</span>
              <Select
                value={autoMerge ? gate : "off"}
                onChange={(e) => {
                  const v = e.target.value;
                  setAutoMerge(v !== "off");
                  if (v !== "off") setGate(v as typeof gate);
                }}
                className={inputCls}
              >
                <option value="off">Off</option>
                <option value="both">On · gate both</option>
                <option value="approval">On · gate approval</option>
                <option value="either">On · gate either</option>
                <option value="grind">On · gate grind</option>
                <option value="none">On · no gate</option>
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-zinc-400">Push queue</span>
              <Select value={push} onChange={(e) => setPush(e.target.value as typeof push)} className={inputCls}>
                <option value="off">Off</option>
                <option value="on">On</option>
                <option value="rr">On · round-robin</option>
              </Select>
            </label>
          </div>
          {autoMerge && (
            <label className="flex items-center gap-2 text-zinc-300">
              <input type="checkbox" checked={upToDate} onChange={(e) => setUpToDate(e.target.checked)} />
              Require up to date with base before merging
            </label>
          )}
          {gateNeedsGrind && (
            <div className="text-[11px] text-amber-300">Merge gate “{gate}” needs pr-grind; init turns grind on (simple).</div>
          )}
          {autoMerge && (
            <div className="text-[11px] text-zinc-500">
              Auto-merge merges PRs without asking once the gate, green CI and no conflict hold.
            </div>
          )}
          <label className="flex items-center gap-2 text-zinc-300">
            <span className="text-zinc-400">Terminal for sessions</span>
            <TerminalSelect value={terminal} onChange={setTerminal} />
          </label>

          <label
            className={`flex items-center gap-2 ${proxyEligible ? "text-zinc-300" : "text-zinc-600"}`}
            title={proxyEligible ? "" : "Proxy owner needs the Herdr terminal"}
          >
            <input
              type="checkbox"
              checked={proxyOn}
              disabled={!proxyEligible}
              onChange={(e) => setAttachProxy(e.target.checked)}
            />
            Attach proxy owner (a Claude session answers the coordinator's owner questions)
          </label>

          {error && <div className="whitespace-pre-wrap rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-300">{error}</div>}
          {result?.start_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
              Run created but the loop did not start: {result.start_error}
              {"\n"}Use Resume on the run to retry.
            </div>
          )}
          {result?.coordinator_session_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
              Coordinator session did not start: {result.coordinator_session_error}
            </div>
          )}
          {result?.proxy_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
              Proxy owner did not attach: {result.proxy_error}
            </div>
          )}
          {result?.output && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-900/70 p-2 font-mono text-[10.5px] text-zinc-300">
              {result.output}
            </pre>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-3">
          <button
            onClick={() => submit(true)}
            disabled={!!busy || !source.trim() || !projectId}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-zinc-700 px-3 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            {busy === "plan" && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Preview plan
          </button>
          <button
            onClick={() => submit(false)}
            disabled={!!busy || !planned}
            title={planned ? "" : "Preview the plan first"}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {busy === "create" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create &amp; start
          </button>
        </div>
      </div>
    </div>
  );
}
