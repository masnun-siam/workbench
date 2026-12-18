// @ui-tokens
import { Tooltip } from "./ui/Tooltip";
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  Clock,
  FolderGit2,
  Hammer,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import Select from "./Select";
import SearchableSelect, { type SearchableOption } from "./SearchableSelect";
import { VoiceTextarea } from "./DictationControls";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { IconButton } from "./ui/IconButton";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { PermissionModeSelect } from "./ui/PermissionModeSelect";
import { Switch } from "./ui/Switch";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useConfirm } from "../lib/confirm";
import { formatTime } from "../lib/format";
import { useToast } from "../lib/toast";
import { AgentPicker } from "./AgentPicker";
import { agentLabel, choiceSummary, useAgents } from "../lib/agents";
import type {
  Engine,
  PermissionMode,
  ProjectRecord,
  RunRecord,
  ScheduledRoutine,
} from "../types";

interface ScheduledRoutinesSectionProps {
  projects: ProjectRecord[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onSelectRun: (runId: string) => void;
  onNavigate: (tab: string) => void;
}

export type Preset = "daily" | "weekdays" | "weekly" | "monthly" | "cron";
type Kind = "skill" | "prompt" | "frontdoor" | "make";

export const DAY_PILLS = [
  { value: "1", short: "Mon", full: "Mondays" },
  { value: "2", short: "Tue", full: "Tuesdays" },
  { value: "3", short: "Wed", full: "Wednesdays" },
  { value: "4", short: "Thu", full: "Thursdays" },
  { value: "5", short: "Fri", full: "Fridays" },
  { value: "6", short: "Sat", full: "Saturdays" },
  { value: "0", short: "Sun", full: "Sundays" },
] as const;

const CADENCE_OPTIONS: { value: Preset; label: string }[] = [
  { value: "weekdays", label: "Weekdays" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "cron", label: "Custom" },
];

const QUICK_TIMES = [
  { value: "09:00", label: "9:00 AM" },
  { value: "13:00", label: "1:00 PM" },
  { value: "17:00", label: "5:00 PM" },
  { value: "18:30", label: "6:30 PM" },
];

export function formatShortTime(iso?: string | null): string {
  return formatTime(iso);
}

function formatClock12h(h: number, m: number): string {
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(m).padStart(2, "0");
  return `${h12}:${mm} ${period}`;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const mod10 = n % 10;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

export function buildCron(
  preset: Preset,
  time: string,
  dow: string,
  dom: string,
  rawCron: string
): string {
  if (preset === "cron") return rawCron.trim();
  const [hStr, mStr] = time.split(":");
  const h = Math.max(0, Math.min(23, Number(hStr) || 0));
  const m = Math.max(0, Math.min(59, Number(mStr) || 0));
  if (preset === "daily") return `${m} ${h} * * *`;
  if (preset === "weekdays") return `${m} ${h} * * 1-5`;
  if (preset === "weekly") return `${m} ${h} * * ${dow || "1"}`;
  return `${m} ${h} ${dom || "1"} * *`;
}

export function parseTimeFromCron(cron: string): { time: string; dow: string; dom: string } {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return { time: "09:00", dow: "1", dom: "1" };
  const m = String(Number(parts[0]) || 0).padStart(2, "0");
  const h = String(Number(parts[1]) || 9).padStart(2, "0");
  return {
    time: `${h}:${m}`,
    dom: parts[2] === "*" ? "1" : parts[2],
    dow: parts[4] === "*" || parts[4] === "1-5" ? "1" : parts[4],
  };
}

export function formatHumanCadence(preset: Preset, cronExpr: string): string {
  const parts = cronExpr.trim().split(/\s+/);
  if (preset === "cron" || parts.length !== 5) {
    return cronExpr.trim() || "Custom cron";
  }
  const m = Number(parts[0]);
  const h = Number(parts[1]);
  if (Number.isNaN(m) || Number.isNaN(h)) return cronExpr;
  const clock = formatClock12h(h, m);

  if (preset === "daily") return `Daily · ${clock}`;
  if (preset === "weekdays") return `Weekdays · ${clock}`;
  if (preset === "weekly") {
    const day = DAY_PILLS.find((d) => d.value === parts[4])?.full ?? `Day ${parts[4]}`;
    return `${day} · ${clock}`;
  }
  if (preset === "monthly") {
    const d = Number(parts[2]);
    const label = Number.isNaN(d) ? `Day ${parts[2]}` : `${ordinal(d)} of month`;
    return `${label} · ${clock}`;
  }
  return cronExpr;
}

function kindMeta(kind: Kind) {
  if (kind === "skill") {
    return { label: "Skill", icon: Sparkles, badgeCls: "border-accent/30 bg-accent/10 text-accent" };
  }
  if (kind === "prompt") {
    return { label: "Prompt", icon: MessageSquare, badgeCls: "border-line bg-raised text-fg-muted" };
  }
  if (kind === "frontdoor") {
    return { label: "Front-door", icon: MessageSquare, badgeCls: "border-success/30 bg-success/10 text-success" };
  }
  return { label: "Make", icon: Hammer, badgeCls: "border-warning/30 bg-warning/10 text-warning" };
}

// Make targets that only read state: Run now does not ask first.
const SAFE_MAKE_TARGETS = new Set(["help", "status", "url", "logs"]);


const INPUT_CLS =
  "control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg placeholder:text-fg-muted outline-none transition focus:border-accent aria-[invalid=true]:border-danger";
const TEXTAREA_CLS =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-body text-fg placeholder:text-fg-muted outline-none transition focus:border-accent aria-[invalid=true]:border-danger";
const SELECT_CLS = "w-full rounded-lg border border-line bg-surface px-3 text-body text-fg";

export function ScheduledRoutinesSection({
  projects,
  defaultEngine,
  defaultPermissionMode,
  onSelectRun,
  onNavigate,
}: ScheduledRoutinesSectionProps) {
  const qc = useQueryClient();
  const agents = useAgents();
  const toast = useToast();
  const confirm = useConfirm();
  const launch = useAgentLaunch();
  const { data: allSchedules = [] } = useQuery({
    queryKey: ["schedules"],
    queryFn: api.listSchedules,
    refetchInterval: 60000,
  });
  // Slack sends are managed on the Slack tab.
  const schedules = useMemo(() => allSchedules.filter((s) => s.kind !== "slack"), [allSchedules]);

  const { data: skills = [] } = useQuery({
    queryKey: ["skills"],
    queryFn: api.listSkills,
    staleTime: 5 * 60_000,
  });

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduledRoutine | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<Kind>("skill");
  const [skillId, setSkillId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [makeSource, setMakeSource] = useState("workbench");
  const [makeTarget, setMakeTarget] = useState("");
  const [projectId, setProjectId] = useState("");
  const [engine, setEngine] = useState<Engine | "hermes">(defaultEngine);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [perm, setPerm] = useState<PermissionMode>(defaultPermissionMode);
  const [preset, setPreset] = useState<Preset>("weekdays");
  const [time, setTime] = useState("18:30");
  const [dow, setDow] = useState("1");
  const [dom, setDom] = useState("1");
  const [rawCron, setRawCron] = useState("30 18 * * 1-5");
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [nameErr, setNameErr] = useState("");

  const nameInputRef = useRef<HTMLInputElement>(null);

  const projectMap = useMemo(() => {
    const m = new Map<string, ProjectRecord>();
    for (const p of projects) m.set(p.id, p);
    return m;
  }, [projects]);

  const projectOptions = useMemo<SearchableOption[]>(
    () => [
      { value: "", label: "Home directory", hint: "No specific repo" },
      ...projects.map((p) => ({
        value: p.id,
        label: p.name,
        hint: p.path,
      })),
    ],
    [projects]
  );

  const skillOptions = useMemo<SearchableOption[]>(
    () =>
      skills.map((sk) => ({
        value: sk.id,
        label: sk.id,
        hint: sk.description || undefined,
      })),
    [skills]
  );

  const activeCount = useMemo(
    () => schedules.filter((s) => s.enabled > 0).length,
    [schedules]
  );
  const pausedCount = schedules.length - activeCount;
  const summary = [
    activeCount > 0 ? `${activeCount} active` : null,
    pausedCount > 0 ? `${pausedCount} paused` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const previewCron = useMemo(
    () => buildCron(preset, time, dow, dom, rawCron),
    [preset, time, dow, dom, rawCron]
  );
  const previewHuman = useMemo(
    () => formatHumanCadence(preset, previewCron),
    [preset, previewCron]
  );

  const openCreate = () => {
    setEditing(null);
    setName("");
    setDescription("");
    setKind("skill");
    setSkillId("");
    setPrompt("");
    setMakeSource("workbench");
    setMakeTarget("");
    setProjectId("");
    setEngine(defaultEngine);
    setModel("");
    setEffort("");
    setPerm(defaultPermissionMode);
    setPreset("weekdays");
    setTime("09:00");
    setDow("1");
    setDom("1");
    setRawCron("0 9 * * 1-5");
    setEnabled(false);
    setFormErr("");
    setNameErr("");
    setModalOpen(true);
  };

  const openEdit = (s: ScheduledRoutine) => {
    setEditing(s);
    setName(s.name);
    setDescription(s.description);
    setKind(s.kind as Kind);
    setSkillId(s.skill_id || "");
    setPrompt(s.prompt || "");
    setMakeSource(s.make_source || "workbench");
    setMakeTarget(s.make_target || "");
    setProjectId(s.project_id || "");
    setEngine(s.engine);
    setModel(s.model || "");
    setEffort(s.effort || "");
    setPerm(s.permission_mode);
    setPreset(s.schedule_preset);
    const parsed = parseTimeFromCron(s.cron_expr);
    setTime(parsed.time);
    setDow(parsed.dow);
    setDom(parsed.dom);
    setRawCron(s.cron_expr);
    setEnabled(s.enabled > 0);
    setFormErr("");
    setNameErr("");
    setModalOpen(true);
  };

  const handleToggle = async (s: ScheduledRoutine) => {
    const turningOn = s.enabled === 0;
    setBusyId(s.id);
    setError("");
    try {
      const updated = await api.updateSchedule(s.id, { enabled: turningOn });
      await qc.invalidateQueries({ queryKey: ["schedules"] });
      toast.undo({
        message: turningOn
          ? `Enabled, next run ${formatTime(updated?.next_run_at)}`
          : `Paused ${s.name}`,
        onUndo: async () => {
          await api.updateSchedule(s.id, { enabled: !turningOn });
          await qc.invalidateQueries({ queryKey: ["schedules"] });
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to toggle schedule");
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (s: ScheduledRoutine) => {
    setBusyId(s.id);
    setError("");
    const startRun = async () => {
      const res = await api.runScheduleNow(s.id);
      await qc.invalidateQueries({ queryKey: ["schedules"] });
      await qc.invalidateQueries({ queryKey: ["runs"] });
      return res;
    };
    try {
      if (s.kind === "skill" || s.kind === "prompt") {
        await launch({
          title: s.name,
          mode: s.permission_mode,
          skillOrPrompt: s.kind === "skill" ? s.skill_id || s.name : s.prompt,
          args: s.kind === "skill" && s.prompt ? s.prompt : undefined,
          repo: s.project_id ? projectMap.get(s.project_id)?.name : undefined,
          engine: s.engine,
          start: async () => {
            const res = await startRun();
            return { id: res.id } as RunRecord;
          },
        });
      } else if (s.kind === "frontdoor") {
        try {
          await startRun();
          toast.info(`Started ${s.name}`, { label: "Open Ask", onClick: () => onNavigate("ask") });
          onNavigate("ask");
        } catch (e) {
          toast.error(`Could not start ${s.name}: ${e instanceof Error ? e.message : String(e)}`, () =>
            void handleRunNow(s)
          );
        }
      } else if (SAFE_MAKE_TARGETS.has((s.make_target || "").trim())) {
        await startRun();
        onNavigate("make");
      } else {
        const ok = await confirm({
          title: `Run make ${s.make_target || ""}?`,
          target: s.name,
          confirmLabel: "Run",
          onConfirm: async () => {
            await startRun();
          },
        });
        if (ok) onNavigate("make");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to launch routine");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (s: ScheduledRoutine) => {
    setError("");
    await confirm({
      title: `Delete routine ${s.name}?`,
      target: s.name,
      body: "This removes the routine and its schedule. Past runs are kept.",
      confirmLabel: "Delete",
      danger: true,
      onConfirm: async () => {
        await api.deleteSchedule(s.id);
        await qc.invalidateQueries({ queryKey: ["schedules"] });
      },
    });
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setNameErr("Name is required");
      nameInputRef.current?.focus();
      return;
    }
    if (kind === "skill" && !skillId.trim()) {
      setFormErr("Skill ID is required");
      return;
    }
    if ((kind === "prompt" || kind === "frontdoor") && !prompt.trim()) {
      setFormErr("Prompt is required");
      return;
    }
    if (kind === "make" && !makeTarget.trim()) {
      setFormErr("Make target is required");
      return;
    }
    const cron_expr = buildCron(preset, time, dow, dom, rawCron);
    if (!cron_expr || cron_expr.split(/\s+/).length !== 5) {
      setFormErr("Cron expression must have 5 fields (min hr dom mon dow)");
      return;
    }
    setSaving(true);
    setFormErr("");
    try {
      if (editing) {
        await api.updateSchedule(editing.id, {
          name: name.trim(),
          description: description.trim(),
          kind,
          skill_id: kind === "skill" ? skillId.trim() : "",
          prompt: kind === "make" ? "" : prompt,
          make_source: kind === "make" ? makeSource : "",
          make_target: kind === "make" ? makeTarget.trim() : "",
          project_id: projectId || null,
          engine,
          model: engine === "hermes" ? "" : model,
          effort: engine === "hermes" ? "" : effort,
          permission_mode: perm,
          schedule_preset: preset,
          cron_expr,
          enabled,
        });
      } else {
        await api.createSchedule({
          name: name.trim(),
          description: description.trim(),
          kind,
          skill_id: kind === "skill" ? skillId.trim() : null,
          prompt: kind === "make" ? "" : prompt,
          make_source: kind === "make" ? makeSource : null,
          make_target: kind === "make" ? makeTarget.trim() : null,
          project_id: projectId || null,
          engine,
          model: engine === "hermes" || !model ? null : model,
          effort: engine === "hermes" || !effort ? null : effort,
          permission_mode: perm,
          schedule_preset: preset,
          cron_expr,
          enabled,
        });
      }
      await qc.invalidateQueries({ queryKey: ["schedules"] });
      setModalOpen(false);
    } catch (e) {
      setFormErr(e instanceof Error ? e.message : "Failed to save schedule");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
            <CalendarClock className="h-3.5 w-3.5 text-accent" aria-hidden />
            Scheduled routines
          </h2>
          {schedules.length > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-caption text-fg-muted">
              <span
                aria-hidden
                className={`h-1.5 w-1.5 rounded-full ${activeCount > 0 ? "bg-success" : "bg-fg-muted"}`}
              />
              {summary}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {error && (
            <span role="alert" className="text-caption text-danger">
              {error}
            </span>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="control inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 text-caption font-medium text-accent transition hover:bg-accent/25"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> New schedule
          </button>
        </div>
      </div>

      {/* Empty state */}
      {schedules.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface px-6 py-8 text-center">
          <CalendarClock className="h-6 w-6 text-fg-muted" aria-hidden />
          <p className="mt-2 text-body font-medium text-fg">No scheduled routines yet</p>
          <p className="mt-0.5 max-w-md text-caption text-fg-muted">
            Automate daily reconciles, weekly reviews, security sweeps, or custom agent prompts on a local schedule.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="control mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 text-caption font-medium text-surface transition hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> Create Schedule
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {schedules.map((s) => {
            const isEnabled = s.enabled > 0;
            const isBusy = busyId === s.id;
            const meta = kindMeta(s.kind as Kind);
            const KindIcon = meta.icon;
            const proj = s.project_id ? projectMap.get(s.project_id) : null;
            const humanCadence = formatHumanCadence(s.schedule_preset, s.cron_expr);
            const targetHint =
              s.kind === "skill"
                ? s.skill_id
                : s.kind === "make"
                  ? `make ${s.make_target || ""}`
                  : null;

            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <Switch
                  checked={isEnabled}
                  onChange={() => void handleToggle(s)}
                  label={`${s.name}: auto-run`}
                  hideLabel
                  disabled={isBusy}
                />

                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption font-medium ${meta.badgeCls}`}
                    >
                      <KindIcon className="h-3 w-3" aria-hidden />
                      {meta.label}
                    </span>
                    <span className="truncate text-body font-semibold text-fg">{s.name}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-fg-muted">
                    <Tooltip content={`Cron: ${s.cron_expr}`}>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden />
                        {humanCadence}
                      </span>
                    </Tooltip>
                    {isEnabled && s.next_run_at ? (
                      <span>Next: {formatShortTime(s.next_run_at)}</span>
                    ) : (
                      <span>Paused · manual run only</span>
                    )}
                    {s.last_run_at &&
                      (s.last_run_id ? (
                        <Tooltip content="Open last run">
                          <button
                            type="button"
                            onClick={() => onSelectRun(s.last_run_id!)}
                            className="cursor-pointer underline-offset-2 transition hover:text-fg hover:underline"
                          >
                            Last: {formatShortTime(s.last_run_at)}
                          </button>
                        </Tooltip>
                      ) : (
                        <span>Last: {formatShortTime(s.last_run_at)}</span>
                      ))}
                    {targetHint && <span className="max-w-full truncate font-mono">{targetHint}</span>}
                    {proj && (
                      <span className="inline-flex max-w-[140px] items-center gap-1 truncate">
                        <FolderGit2 className="h-3 w-3 shrink-0" aria-hidden />
                        <span className="truncate">{proj.name}</span>
                      </span>
                    )}
                    {s.kind !== "make" && (
                      <span>
                        {s.engine === "hermes" ? "Hermes" : s.model || s.effort ? `${agentLabel(agents, s.engine)} · ${choiceSummary(s)}` : agentLabel(agents, s.engine)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {(s.kind === "skill" || s.kind === "prompt") && (
                    <PermissionModeChip mode={s.permission_mode} />
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRunNow(s)}
                    disabled={isBusy}
                    aria-label={`Run ${s.name} now`}
                    className="control inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 text-caption font-medium text-fg transition hover:border-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                    ) : (
                      <Play className="h-3 w-3 fill-current" aria-hidden />
                    )}
                    Run now
                  </button>
                  <IconButton label={`Edit ${s.name}`} onClick={() => openEdit(s)}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                  </IconButton>
                  {s.builtin === 0 && (
                    <IconButton
                      label={`Delete ${s.name}`}
                      tone="danger"
                      disabled={isBusy}
                      onClick={() => void handleDelete(s)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </IconButton>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Create / Edit Modal */}
      <Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        variant="modal"
        label={editing ? `Edit schedule · ${editing.name}` : "New scheduled routine"}
        className="sm:max-w-xl"
        footer={
          <>
            {formErr && (
              <p role="alert" className="mr-auto text-caption text-danger">
                {formErr}
              </p>
            )}
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="control cursor-pointer rounded-lg border border-line px-3.5 text-caption font-medium text-fg-muted transition hover:text-fg"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="control inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-4 text-caption font-semibold text-surface transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {saving ? "Saving…" : editing ? "Save Changes" : "Create Schedule"}
            </button>
          </>
        }
      >
        <div className="space-y-5 px-4 py-4">
          <p className="text-caption text-fg-muted">
            Runs in the server&apos;s local time zone. * required
          </p>

          {/* Basics */}
          <div className="space-y-3">
            <Field label="Name" required error={nameErr}>
              <input
                ref={nameInputRef}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameErr) setNameErr("");
                }}
                className={INPUT_CLS}
                placeholder="e.g. Morning Dependency Audit"
              />
            </Field>

            <Field label="Description (optional)">
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={INPUT_CLS}
                placeholder="Short note shown on the routine"
              />
            </Field>
          </div>

          {/* What to run */}
          <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5">
            <div className="space-y-1.5">
              <span className="text-caption font-medium text-fg">Action Type</span>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-line bg-surface p-1 sm:grid-cols-4">
                {(["skill", "prompt", "frontdoor", "make"] as const).map((k) => {
                  const m = kindMeta(k);
                  const Icon = m.icon;
                  const active = kind === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setKind(k);
                        if (k === "frontdoor") setEngine("hermes");
                        else if (engine === "hermes") {
                          setEngine(defaultEngine);
                          setModel("");
                          setEffort("");
                        }
                      }}
                      className={`hit-target inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-caption font-medium transition ${
                        active ? "bg-accent text-surface" : "text-fg-muted hover:bg-raised hover:text-fg"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {kind === "skill" && (
              <div className="space-y-2.5">
                {skillOptions.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-caption text-fg-muted">Pick Installed Skill</span>
                    <SearchableSelect
                      value={skillOptions.some((o) => o.value === skillId) ? skillId : ""}
                      onChange={(val) => setSkillId(val)}
                      options={skillOptions}
                      placeholder="Search skills catalog…"
                      searchPlaceholder="Filter skills…"
                      className="w-full"
                    />
                  </div>
                )}
                <Field label="Skill ID / Command" required>
                  <input
                    value={skillId}
                    onChange={(e) => setSkillId(e.target.value)}
                    placeholder="blubird:day-end-reconcile"
                    className={`${INPUT_CLS} font-mono`}
                  />
                </Field>
              </div>
            )}

            {kind !== "make" ? (
              <div className="space-y-1">
                <span className="block text-caption text-fg-muted">
                  {kind === "skill" ? "Arguments (optional)" : "Prompt *"}
                </span>
                <VoiceTextarea
                  value={prompt}
                  onValueChange={setPrompt}
                  rows={kind === "prompt" || kind === "frontdoor" ? 3 : 2}
                  autoGrow
                  maxAutoGrowHeight={160}
                  placeholder={
                    kind === "skill"
                      ? "Optional arguments passed to the skill…"
                      : "Describe what the agent should do on each run…"
                  }
                  className={`${TEXTAREA_CLS} resize-none leading-relaxed`}
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="block text-caption text-fg-muted">Make Source</span>
                  <Select
                    value={makeSource}
                    onChange={(e) => setMakeSource(e.target.value)}
                    className={SELECT_CLS}
                  >
                    <option value="workbench">Workbench</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <Field label="Make Target" required>
                  <input
                    value={makeTarget}
                    onChange={(e) => setMakeTarget(e.target.value)}
                    placeholder="test"
                    className={`${INPUT_CLS} font-mono`}
                  />
                </Field>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={`space-y-1 ${kind === "make" ? "sm:col-span-2" : ""}`}>
                <span className="block text-caption text-fg-muted">Project (optional)</span>
                <SearchableSelect
                  value={projectId}
                  onChange={setProjectId}
                  options={projectOptions}
                  placeholder="Home directory"
                  searchPlaceholder="Filter projects…"
                  className="w-full"
                />
              </div>

              {kind !== "make" && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span className="block text-caption text-fg-muted">Engine</span>
                    {kind === "frontdoor" ? (
                      <Select
                        value={engine}
                        onChange={(e) => setEngine(e.target.value as Engine | "hermes")}
                        className={SELECT_CLS}
                      >
                        <option value="hermes">Hermes (Free)</option>
                        <option value="claude">Claude</option>
                      </Select>
                    ) : (
                      <AgentPicker
                        value={{ engine, model: model || undefined, effort: effort || undefined }}
                        onChange={(c) => {
                          setEngine(c.engine);
                          setModel(c.model ?? "");
                          setEffort(c.effort ?? "");
                        }}
                      />
                    )}
                  </div>
                  <div className="space-y-1">
                    <span className="block text-caption text-fg-muted">Permissions</span>
                    <PermissionModeSelect value={perm} onChange={setPerm} className={SELECT_CLS} />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Cadence & Schedule */}
          <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5">
            <div className="space-y-1.5">
              <span className="text-caption font-medium text-fg">Schedule Cadence</span>
              <div className="grid grid-cols-5 gap-1 rounded-lg border border-line bg-surface p-1">
                {CADENCE_OPTIONS.map((opt) => {
                  const active = preset === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPreset(opt.value)}
                      className={`hit-target cursor-pointer rounded-md px-2 py-1.5 text-caption font-medium transition ${
                        active ? "bg-raised text-fg ring-1 ring-line" : "text-fg-muted hover:text-fg"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {preset === "weekly" && (
              <div className="space-y-1.5">
                <span className="text-caption text-fg-muted">Day of Week</span>
                <div className="grid grid-cols-7 gap-1">
                  {DAY_PILLS.map((d) => {
                    const active = dow === d.value;
                    return (
                      <button
                        key={d.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDow(d.value)}
                        className={`control cursor-pointer rounded-lg border text-caption font-medium transition ${
                          active
                            ? "border-accent/60 bg-accent/20 text-accent"
                            : "border-line bg-surface text-fg-muted hover:text-fg"
                        }`}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {preset === "monthly" && (
              <div className="space-y-1">
                <span className="block text-caption text-fg-muted">Day of Month (1–28)</span>
                <Select value={dom} onChange={(e) => setDom(e.target.value)} className={SELECT_CLS}>
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={String(d)}>
                      {ordinal(d)} of every month
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {preset !== "cron" ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption text-fg-muted">Time (server local)</span>
                  <div className="flex flex-wrap items-center gap-1">
                    {QUICK_TIMES.map((qt) => (
                      <button
                        key={qt.value}
                        type="button"
                        onClick={() => setTime(qt.value)}
                        className={`cursor-pointer rounded-md border px-2 py-0.5 text-caption transition ${
                          time === qt.value
                            ? "border-accent/50 bg-accent/15 text-accent"
                            : "border-line bg-surface text-fg-muted hover:text-fg"
                        }`}
                      >
                        {qt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="time"
                  aria-label="Time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
            ) : (
              <Field label="5-field cron expression (min hr dom mon dow)">
                <input
                  value={rawCron}
                  onChange={(e) => setRawCron(e.target.value)}
                  placeholder="30 18 * * 1-5"
                  className={`${INPUT_CLS} font-mono`}
                />
              </Field>
            )}

            {/* Live Schedule Preview */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/25 bg-accent/10 px-3 py-2 text-caption">
              <span className="inline-flex items-center gap-1.5 text-accent">
                <Clock className="h-3.5 w-3.5" aria-hidden />
                {previewHuman}
              </span>
              <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-caption text-fg-muted">
                {previewCron || "—"}
              </span>
            </div>
          </div>

          {/* Enabled Toggle Row */}
          <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
            <Switch
              checked={enabled}
              onChange={setEnabled}
              label="Enable auto-run on schedule"
              description="When paused, you can still trigger this routine manually anytime."
            />
          </div>
        </div>
      </Dialog>
    </div>
  );
}
