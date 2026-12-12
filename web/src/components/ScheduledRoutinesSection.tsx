import { useEffect, useMemo, useRef, useState } from "react";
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
  X,
} from "lucide-react";
import { api } from "../api";
import Select from "./Select";
import SearchableSelect, { type SearchableOption } from "./SearchableSelect";
import { VoiceTextarea } from "./DictationControls";
import type {
  Engine,
  PermissionMode,
  ProjectRecord,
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
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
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
    return {
      label: "Skill",
      icon: Sparkles,
      badgeCls: "border-indigo-500/30 bg-indigo-500/10 text-indigo-300",
    };
  }
  if (kind === "prompt") {
    return {
      label: "Prompt",
      icon: MessageSquare,
      badgeCls: "border-sky-500/30 bg-sky-500/10 text-sky-300",
    };
  }
  if (kind === "frontdoor") {
    return {
      label: "Front-door",
      icon: MessageSquare,
      badgeCls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    };
  }
  return {
    label: "Make",
    icon: Hammer,
    badgeCls: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  };
}

export function ScheduledRoutinesSection({
  projects,
  defaultEngine,
  defaultPermissionMode,
  onSelectRun,
  onNavigate,
}: ScheduledRoutinesSectionProps) {
  const qc = useQueryClient();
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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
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
  const [perm, setPerm] = useState<PermissionMode>(defaultPermissionMode);
  const [preset, setPreset] = useState<Preset>("weekdays");
  const [time, setTime] = useState("18:30");
  const [dow, setDow] = useState("1");
  const [dom, setDom] = useState("1");
  const [rawCron, setRawCron] = useState("30 18 * * 1-5");
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");

  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => nameInputRef.current?.focus(), 40);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(t);
    };
  }, [modalOpen]);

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
    setPerm(defaultPermissionMode);
    setPreset("weekdays");
    setTime("09:00");
    setDow("1");
    setDom("1");
    setRawCron("0 9 * * 1-5");
    setEnabled(true);
    setFormErr("");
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
    setPerm(s.permission_mode);
    setPreset(s.schedule_preset);
    const parsed = parseTimeFromCron(s.cron_expr);
    setTime(parsed.time);
    setDow(parsed.dow);
    setDom(parsed.dom);
    setRawCron(s.cron_expr);
    setEnabled(s.enabled > 0);
    setFormErr("");
    setModalOpen(true);
  };

  const handleToggle = async (s: ScheduledRoutine) => {
    setBusyId(s.id);
    setError("");
    try {
      await api.updateSchedule(s.id, { enabled: s.enabled === 0 });
      await qc.invalidateQueries({ queryKey: ["schedules"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to toggle schedule");
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (s: ScheduledRoutine) => {
    setBusyId(s.id);
    setError("");
    try {
      const res = await api.runScheduleNow(s.id);
      await qc.invalidateQueries({ queryKey: ["schedules"] });
      await qc.invalidateQueries({ queryKey: ["runs"] });
      if (res.kind === "make") {
        onNavigate("make");
      } else if (res.kind === "frontdoor") {
        onNavigate("ask");
      } else if (res.id) {
        onSelectRun(res.id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to launch routine");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (s: ScheduledRoutine) => {
    setBusyId(s.id);
    setConfirmDeleteId(null);
    try {
      await api.deleteSchedule(s.id);
      await qc.invalidateQueries({ queryKey: ["schedules"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete schedule");
    } finally {
      setBusyId(null);
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setFormErr("Name is required");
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
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <CalendarClock className="h-3.5 w-3.5 text-indigo-400" />
            Scheduled Routines
          </h2>
          {schedules.length > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/80 px-2 py-0.5 text-[11px] text-zinc-400">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeCount > 0 ? "bg-emerald-400" : "bg-zinc-600"
                }`}
              />
              {activeCount > 0 ? `${activeCount} active` : "All paused"} · {schedules.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {error && <span className="text-xs text-rose-400">{error}</span>}
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:border-indigo-400/60 hover:bg-indigo-500/25"
          >
            <Plus className="h-3.5 w-3.5" /> New Schedule
          </button>
        </div>
      </div>

      {/* Empty state */}
      {schedules.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-6 py-8 text-center">
          <CalendarClock className="h-6 w-6 text-zinc-600" />
          <p className="mt-2 text-sm font-medium text-zinc-300">No scheduled routines yet</p>
          <p className="mt-0.5 max-w-md text-xs text-zinc-500">
            Automate daily reconciles, weekly reviews, security sweeps, or custom agent prompts on a local schedule.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" /> Create Schedule
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {schedules.map((s) => {
            const isEnabled = s.enabled > 0;
            const isBusy = busyId === s.id;
            const isConfirmingDelete = confirmDeleteId === s.id;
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
              <div
                key={s.id}
                className={`group flex min-w-0 flex-col justify-between rounded-xl border p-3.5 transition-all ${
                  isEnabled
                    ? "border-indigo-500/35 bg-gradient-to-b from-indigo-950/25 to-zinc-900/70 shadow-xs shadow-indigo-950/30 hover:border-indigo-400/50"
                    : "border-zinc-800/90 bg-zinc-900/55 hover:border-zinc-700/90 hover:bg-zinc-900/80"
                }`}
              >
                <div className="space-y-2.5">
                  {/* Top row: Kind + Human cadence + Switch */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeCls}`}
                      >
                        <KindIcon className="h-2.5 w-2.5" />
                        {meta.label}
                      </span>
                      <span
                        title={`Cron: ${s.cron_expr}`}
                        className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] font-medium text-zinc-300"
                      >
                        <Clock className="h-3 w-3 shrink-0 text-zinc-500" />
                        <span className="truncate">{humanCadence}</span>
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={isEnabled}
                      onClick={() => void handleToggle(s)}
                      disabled={isBusy}
                      title={isEnabled ? "Pause auto-run" : "Enable auto-run"}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 disabled:opacity-50 ${
                        isEnabled
                          ? "border-indigo-400/40 bg-indigo-500"
                          : "border-zinc-700 bg-zinc-800"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          isEnabled ? "translate-x-4" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Title + Description */}
                  <div>
                    <div className="truncate text-sm font-semibold text-zinc-100">
                      {s.name}
                    </div>
                    {s.description ? (
                      <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-zinc-400">
                        {s.description}
                      </p>
                    ) : (s.kind === "prompt" || s.kind === "frontdoor") && s.prompt ? (
                      <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-zinc-500">
                        {s.prompt}
                      </p>
                    ) : null}
                  </div>

                  {/* Metadata pills + Next/Last timing */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {targetHint && (
                      <span className="max-w-full truncate rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        {targetHint}
                      </span>
                    )}
                    {proj && (
                      <span className="inline-flex max-w-[140px] items-center gap-1 truncate rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        <FolderGit2 className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                        <span className="truncate">{proj.name}</span>
                      </span>
                    )}
                    {s.kind !== "make" && (
                      <span className="rounded-md border border-zinc-800/80 bg-zinc-950/50 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-zinc-500">
                        {s.engine === "hermes" ? "Hermes" : s.engine === "agy" ? "AGY" : "Claude"}
                      </span>
                    )}
                  </div>
                </div>

                {/* Timing + Action footer */}
                <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]">
                    {isEnabled && s.next_run_at ? (
                      <span className="inline-flex items-center gap-1.5 truncate text-indigo-300">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                        Next: {formatShortTime(s.next_run_at)}
                      </span>
                    ) : (
                      <span className="text-zinc-500">Paused · manual run only</span>
                    )}
                    {s.last_run_at &&
                      (s.last_run_id ? (
                        <button
                          type="button"
                          onClick={() => onSelectRun(s.last_run_id!)}
                          className="cursor-pointer truncate text-zinc-500 underline-offset-2 transition hover:text-zinc-300 hover:underline"
                          title="Open last run"
                        >
                          Last: {formatShortTime(s.last_run_at)}
                        </button>
                      ) : (
                        <span className="truncate text-zinc-500">
                          Last: {formatShortTime(s.last_run_at)}
                        </span>
                      ))}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRunNow(s)}
                      disabled={isBusy}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/90 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-indigo-500/50 hover:bg-indigo-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3 fill-current" />
                      )}
                      Run now
                    </button>

                    <div className="flex items-center gap-1">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleDelete(s)}
                            disabled={isBusy}
                            className="cursor-pointer rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white transition hover:bg-rose-500"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(s)}
                            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                            title="Edit schedule"
                            aria-label="Edit schedule"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          {s.builtin === 0 && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(s.id)}
                              disabled={isBusy}
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                              title="Delete schedule"
                              aria-label="Delete schedule"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4 backdrop-blur-xs animate-fade"
          onClick={() => setModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editing ? `Edit Schedule ${editing.name}` : "New Scheduled Routine"}
            className="animate-pop flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl shadow-black/70 ring-1 ring-white/5"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-800/90 px-5 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 text-indigo-300">
                  <CalendarClock className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-zinc-100">
                    {editing ? `Edit Schedule · ${editing.name}` : "New Scheduled Routine"}
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    Runs automatically on your machine in local time.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {/* Basics */}
              <div className="space-y-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">Name *</span>
                  <input
                    ref={nameInputRef}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    placeholder="e.g. Morning Dependency Audit"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">
                    Description <span className="font-normal text-zinc-500">(optional)</span>
                  </span>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    placeholder="Short note shown on the routine card"
                  />
                </label>
              </div>

              {/* What to run */}
              <div className="space-y-3 rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-3.5">
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">Action Type</span>
                  <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-1 sm:grid-cols-4">
                    {(["skill", "prompt", "frontdoor", "make"] as const).map((k) => {
                      const m = kindMeta(k);
                      const Icon = m.icon;
                      const active = kind === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setKind(k);
                            if (k === "frontdoor") setEngine("hermes");
                            else if (engine === "hermes") setEngine(defaultEngine);
                          }}
                          className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                            active
                              ? "bg-indigo-600 text-white shadow-xs"
                              : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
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
                        <span className="text-[11px] text-zinc-400">Pick Installed Skill</span>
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
                    <label className="block space-y-1">
                      <span className="text-[11px] text-zinc-400">Skill ID / Command *</span>
                      <input
                        value={skillId}
                        onChange={(e) => setSkillId(e.target.value)}
                        placeholder="blubird:day-end-reconcile"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </label>
                  </div>
                )}

                {kind !== "make" ? (
                  <div className="space-y-1">
                    <span className="block text-[11px] text-zinc-400">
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
                      className="w-full resize-none rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <span className="block text-[11px] text-zinc-400">Make Source</span>
                      <Select
                        value={makeSource}
                        onChange={(e) => setMakeSource(e.target.value)}
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                      >
                        <option value="workbench">Workbench</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-zinc-400">Make Target *</span>
                      <input
                        value={makeTarget}
                        onChange={(e) => setMakeTarget(e.target.value)}
                        placeholder="test"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </label>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className={`space-y-1 ${kind === "make" ? "sm:col-span-2" : ""}`}>
                    <span className="block text-[11px] text-zinc-400">Project (optional)</span>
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
                        <span className="block text-[11px] text-zinc-400">Engine</span>
                        <Select
                          value={engine}
                          onChange={(e) => setEngine(e.target.value as Engine | "hermes")}
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                        >
                          {kind === "frontdoor" ? (
                            <>
                              <option value="hermes">Hermes (Free)</option>
                              <option value="claude">Claude</option>
                            </>
                          ) : (
                            <>
                              <option value="claude">Claude Code</option>
                              <option value="agy">Antigravity</option>
                            </>
                          )}
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <span className="block text-[11px] text-zinc-400">Permissions</span>
                        <Select
                          value={perm}
                          onChange={(e) => setPerm(e.target.value as PermissionMode)}
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                        >
                          <option value="accept-edits">Accept Edits</option>
                          <option value="auto">Auto</option>
                          <option value="plan">Plan</option>
                          <option value="bypass">Bypass (YOLO)</option>
                        </Select>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Cadence & Schedule */}
              <div className="space-y-3 rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-3.5">
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">Schedule Cadence</span>
                  <div className="grid grid-cols-5 gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                    {CADENCE_OPTIONS.map((opt) => {
                      const active = preset === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setPreset(opt.value)}
                          className={`cursor-pointer rounded-md px-2 py-1.5 text-[11px] font-medium transition ${
                            active
                              ? "bg-zinc-800 text-zinc-100 shadow-xs ring-1 ring-zinc-700"
                              : "text-zinc-400 hover:text-zinc-200"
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
                    <span className="text-[11px] text-zinc-400">Day of Week</span>
                    <div className="grid grid-cols-7 gap-1">
                      {DAY_PILLS.map((d) => {
                        const active = dow === d.value;
                        return (
                          <button
                            key={d.value}
                            type="button"
                            onClick={() => setDow(d.value)}
                            className={`cursor-pointer rounded-lg border py-1.5 text-[11px] font-medium transition ${
                              active
                                ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-200"
                                : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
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
                    <span className="block text-[11px] text-zinc-400">Day of Month (1–28)</span>
                    <Select
                      value={dom}
                      onChange={(e) => setDom(e.target.value)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                    >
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
                      <span className="text-[11px] text-zinc-400">Time (Local)</span>
                      <div className="flex flex-wrap items-center gap-1">
                        {QUICK_TIMES.map((qt) => (
                          <button
                            key={qt.value}
                            type="button"
                            onClick={() => setTime(qt.value)}
                            className={`cursor-pointer rounded-md border px-2 py-0.5 text-[10px] transition ${
                              time === qt.value
                                ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                                : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                            }`}
                          >
                            {qt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="time"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 [color-scheme:dark]"
                    />
                  </div>
                ) : (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-zinc-400">
                      5-field Cron Expression <span className="font-mono text-zinc-500">(min hr dom mon dow)</span>
                    </span>
                    <input
                      value={rawCron}
                      onChange={(e) => setRawCron(e.target.value)}
                      placeholder="30 18 * * 1-5"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </label>
                )}

                {/* Live Schedule Preview */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/25 bg-indigo-950/20 px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-indigo-200">
                    <Clock className="h-3.5 w-3.5 text-indigo-400" />
                    {previewHuman}
                  </span>
                  <span className="rounded bg-zinc-950/80 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    {previewCron || "—"}
                  </span>
                </div>
              </div>

              {/* Enabled Toggle Row */}
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                onClick={() => setEnabled((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5 text-left transition hover:border-zinc-700"
              >
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    Enable auto-run on schedule
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    When paused, you can still trigger this routine manually anytime.
                  </div>
                </div>
                <span
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                    enabled
                      ? "border-indigo-400/40 bg-indigo-500"
                      : "border-zinc-700 bg-zinc-800"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                      enabled ? "translate-x-4" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>

              {formErr && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {formErr}
                </div>
              )}
            </div>

            {/* Sticky Footer */}
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-zinc-800/90 bg-zinc-900/95 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="cursor-pointer rounded-lg border border-zinc-700/80 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {saving ? "Saving…" : editing ? "Save Changes" : "Create Schedule"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
