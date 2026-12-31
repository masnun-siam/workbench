// @ui-tokens
import { useEffect, useState } from "react";
import Select from "./Select";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Pause, Play, Plus } from "lucide-react";
import { api } from "../api";
import { Dialog } from "./ui/Dialog";
import { useConfirm } from "../lib/confirm";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { RoleAgentSelect, RunSettingsButton } from "./CoordinatorActions";
import { SAME_AGENT } from "../lib/coordinatorActions";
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
  "w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-caption text-fg placeholder:text-fg-muted focus:border-accent";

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
      className="hit-target rounded-lg border border-line bg-surface px-2.5 text-caption font-medium text-fg"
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
  const confirm = useConfirm();
  // FR-8: Resume restarts the coordinator's agent sessions; its permission mode is not known to
  // the UI, so it is always confirmed rather than one click away.
  const resume = () =>
    void confirm({
      title: "Resume coordinator run",
      target: `Run ${run.id}`,
      body: "Restarts the coordinator and its issue sessions in the chosen terminal.",
      details: [{ label: "Terminal", value: TERMINALS.find((t) => t.value === terminal)?.label ?? terminal }],
      confirmLabel: "Resume",
      focusCancel: true,
      onConfirm: () => act(() => api.resumeCoordinatorRun(run.repo_dir, run.id, terminal)),
    });

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <RunSettingsButton run={run} onChanged={onChanged} />
        {run.is_live ? (
          <button
            onClick={() => setPausePicker(true)}
            disabled={busy}
            className="inline-flex hit-target items-center gap-1 rounded-lg border border-warning/30 bg-warning/10 px-2.5 text-caption font-medium text-warning hover:bg-warning/20 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pause className="h-3.5 w-3.5" />} Pause
          </button>
        ) : (
          <>
            <TerminalSelect value={terminal} onChange={setTerminal} />
            <button
              onClick={resume}
              disabled={busy}
              className="inline-flex hit-target items-center gap-1 rounded-lg border border-success/30 bg-success/10 px-2.5 text-caption font-medium text-success hover:bg-success/20 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Resume
            </button>
          </>
        )}
      </div>
      {error && <div className="max-w-xs whitespace-pre-wrap text-right text-caption text-danger">{error}</div>}
      {info && !error && (
        <div className="max-w-xs whitespace-pre-wrap text-right text-caption text-fg-muted">{info}</div>
      )}
      {pausePicker && <PauseModeModal onPick={pause} onClose={() => setPausePicker(false)} />}
    </div>
  );
}

/** Asks how to pause: interrupt every session now, or let them finish and only stop the loop. */
function PauseModeModal({ onPick, onClose }: { onPick: (mode: "next" | "all") => void; onClose: () => void }) {
  const option =
    "flex w-full flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors";
  return (
    <Dialog open onClose={onClose} label="Pause this run" variant="sheet">
      <div className="flex flex-col gap-2 p-4">
        <button
          onClick={() => onPick("all")}
          className={`${option} border-danger/30 bg-danger/10 hover:bg-danger/20`}
        >
          <span className="text-body font-medium text-danger">Pause all now</span>
          <span className="text-caption leading-snug text-fg-muted">
            Stops the loop and presses Esc in every open session (implement and pr-grind). Each stops its
            current turn; panes stay open. Resume tells them to continue.
          </span>
        </button>
        <button
          onClick={() => onPick("next")}
          className={`${option} border-warning/30 bg-warning/10 hover:bg-warning/20`}
        >
          <span className="text-body font-medium text-warning">Pause from the next ones</span>
          <span className="text-caption leading-snug text-fg-muted">
            Stops the loop only. Open sessions keep working, but nothing new launches, no session is woken and
            nothing is merged until you resume.
          </span>
        </button>
        <button
          onClick={onClose}
          className="hit-target mt-1 self-end rounded-lg px-3 text-caption text-fg-muted hover:bg-line"
        >
          Cancel
        </button>
      </div>
    </Dialog>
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
  const [refine, setRefine] = useState(false);
  const [parentEngine, setParentEngine] = useState("claude");
  const [engine, setEngine] = useState(SAME_AGENT);
  const [grindEngine, setGrindEngine] = useState(SAME_AGENT);
  const [refineEngine, setRefineEngine] = useState(SAME_AGENT);
  const [engineModel, setEngineModel] = useState("");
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
  useEffect(
    () => setPlanned(false),
    [projectId, source, destination, max, grind, autoMerge, gate, upToDate, push, refine, parentEngine, engine, grindEngine, refineEngine, engineModel],
  );

  const proxyEligible = terminal === "herdr" || (terminal === "auto" && defaultTerminal === "herdr");
  const proxyOn = attachProxy && proxyEligible;

  const named = (v: string) => (v === SAME_AGENT ? undefined : v);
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
    refine,
    parent_engine: parentEngine,
    // A model needs a named agent: following the coordinator, that is the coordinator's.
    engine: named(engine) ?? (engineModel.trim() ? parentEngine : undefined),
    engine_model: engineModel.trim() || undefined,
    grind_engine: named(grindEngine),
    refine_engine: named(refineEngine),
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

  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });

  const footer = (
    <>
      <PermissionModeChip mode={settings?.default_permission_mode ?? "auto"} />
      <button
        onClick={() => submit(true)}
        disabled={!!busy || !source.trim() || !projectId}
        className="hit-target inline-flex items-center gap-1 rounded-lg border border-line px-3 text-caption text-fg hover:bg-line disabled:opacity-50"
      >
        {busy === "plan" && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Preview plan
      </button>
      <button
        onClick={() => submit(false)}
        disabled={!!busy || !planned}
        title={planned ? "" : "Preview the plan first"}
        className="hit-target inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-medium text-surface hover:bg-accent/90 disabled:opacity-50"
      >
        {busy === "create" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create &amp; start
      </button>
    </>
  );

  return (
    <Dialog open onClose={onClose} label="New coordinator-plus run" variant="sheet" footer={footer} className="sm:max-w-xl">
      <div>
        <div className="space-y-3 px-4 py-3 text-caption">
          <label className="block space-y-1">
            <span className="text-fg-muted">Project (sessions launch here)</span>
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={inputCls}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.kind === "product_docs" ? "(product)" : ""} — {p.path}
                </option>
              ))}
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-fg-muted">Source</span>
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="Issues search, board view, milestone, label, epic link — or an issue / epic number"
              className={inputCls}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-fg-muted">Destination</span>
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder='Board view filtered to status:"In review" (blank: use the last one for this repo)'
              className={inputCls}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-fg-muted">Parallel sessions</span>
              <Select value={max} onChange={(e) => setMax(Number(e.target.value))} className={inputCls}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-fg-muted">pr-grind</span>
              <Select value={grind} onChange={(e) => setGrind(e.target.value as typeof grind)} className={inputCls}>
                <option value="off">Off</option>
                <option value="simple">Simple</option>
                <option value="full">Full</option>
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-fg-muted">Auto-merge</span>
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
              <span className="text-fg-muted">Push queue</span>
              <Select value={push} onChange={(e) => setPush(e.target.value as typeof push)} className={inputCls}>
                <option value="off">Off</option>
                <option value="on">On</option>
                <option value="rr">On · round-robin</option>
              </Select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <RoleAgentSelect role="parent" label="Coordinator agent" value={parentEngine} onChange={setParentEngine} />
            <RoleAgentSelect role="implement" label="Implement agent" value={engine} onChange={setEngine} />
            <RoleAgentSelect role="grind" label="pr-grind agent" value={grindEngine} onChange={setGrindEngine} />
            <RoleAgentSelect role="refine" label="Refine agent" value={refineEngine} onChange={setRefineEngine} />
            <label className="block space-y-1">
              <span className="text-fg-muted">Implement model</span>
              <input
                value={engineModel}
                onChange={(e) => setEngineModel(e.target.value)}
                placeholder="Agent default"
                className={inputCls}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-fg">
            <input type="checkbox" checked={refine} onChange={(e) => setRefine(e.target.checked)} />
            Refine issues without the refined label in their own pane
          </label>
          {autoMerge && (
            <label className="flex items-center gap-2 text-fg">
              <input type="checkbox" checked={upToDate} onChange={(e) => setUpToDate(e.target.checked)} />
              Require up to date with base before merging
            </label>
          )}
          {gateNeedsGrind && (
            <div className="text-caption text-warning">Merge gate “{gate}” needs pr-grind; init turns grind on (simple).</div>
          )}
          {autoMerge && (
            <div className="text-caption text-fg-muted">
              Auto-merge merges PRs without asking once the gate, green CI and no conflict hold.
            </div>
          )}
          <label className="flex items-center gap-2 text-fg">
            <span className="text-fg-muted">Terminal for sessions</span>
            <TerminalSelect value={terminal} onChange={setTerminal} />
          </label>

          <label
            className={`flex items-center gap-2 ${proxyEligible ? "text-fg" : "text-fg-muted"}`}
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

          {error && <div className="whitespace-pre-wrap rounded-lg border border-danger/30 bg-danger/10 p-2 text-caption text-danger">{error}</div>}
          {result?.start_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-warning/30 bg-warning/10 p-2 text-caption text-warning">
              Run created but the loop did not start: {result.start_error}
              {"\n"}Use Resume on the run to retry.
            </div>
          )}
          {result?.coordinator_session_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-warning/30 bg-warning/10 p-2 text-caption text-warning">
              Coordinator session did not start: {result.coordinator_session_error}
            </div>
          )}
          {result?.proxy_error && (
            <div className="whitespace-pre-wrap rounded-lg border border-warning/30 bg-warning/10 p-2 text-caption text-warning">
              Proxy owner did not attach: {result.proxy_error}
            </div>
          )}
          {result?.output && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface/70 p-2 font-mono text-caption text-fg">
              {result.output}
            </pre>
          )}
        </div>
      </div>
    </Dialog>
  );
}
