import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Play, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { ScheduledRoutine, SlackTemplate } from "../types";
import { SlackRecipientPicker } from "./SlackRecipientPicker";
import {
  DAY_PILLS,
  buildCron,
  formatHumanCadence,
  formatShortTime,
  parseTimeFromCron,
  type Preset,
} from "./ScheduledRoutinesSection";

const PRESETS: { value: Preset; label: string }[] = [
  { value: "weekdays", label: "Weekdays" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "cron", label: "Cron" },
];

/** `{"name": ""}` skeleton for a template's placeholders ({{date}} is automatic). */
function varsSkeleton(tpl?: SlackTemplate): string {
  if (!tpl || tpl.ai_skill_id) return "";
  const names = [...new Set([...tpl.body_template.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]))].filter((n) => n !== "date");
  if (names.length === 0) return "";
  return JSON.stringify(Object.fromEntries(names.map((n) => [n, ""])), null, 2);
}

const inputCls =
  "mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 outline-none focus:border-indigo-500 sm:py-1.5";

/** Recurring Slack sends (scheduled_routines kind=slack). The server fills `{{date}}`, drafts
 * with the template's AI skill when it has one, and sends once per tick. */
export function SlackSchedulesSection({ templates }: { templates: SlackTemplate[] }) {
  const qc = useQueryClient();
  const { data: all = [] } = useQuery({ queryKey: ["schedules"], queryFn: api.listSchedules, refetchInterval: 60_000 });
  const schedules = useMemo(() => all.filter((s) => s.kind === "slack"), [all]);
  const tplName = (id?: string | null) => templates.find((t) => t.id === id)?.name;

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduledRoutine | null>(null);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [recipientLabel, setRecipientLabel] = useState("");
  const [extra, setExtra] = useState("");
  const [preset, setPreset] = useState<Preset>("weekdays");
  const [time, setTime] = useState("09:30");
  const [dow, setDow] = useState("1");
  const [dom, setDom] = useState("1");
  const [rawCron, setRawCron] = useState("30 9 * * 1-5");
  const [enabled, setEnabled] = useState(true);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const selectedTpl = templates.find((t) => t.id === templateId);
  const refresh = () => qc.invalidateQueries({ queryKey: ["schedules"] });

  const openForm = (s: ScheduledRoutine | null) => {
    setErr("");
    setEditing(s);
    if (s) {
      const t = parseTimeFromCron(s.cron_expr);
      setName(s.name);
      setTemplateId(s.slack_template_id || "");
      setRecipientId(s.slack_recipient_id || "");
      setRecipientLabel(s.slack_recipient_label || "");
      setExtra(s.prompt || "");
      setPreset(s.schedule_preset);
      setTime(t.time);
      setDow(t.dow);
      setDom(t.dom);
      setRawCron(s.cron_expr);
      setEnabled(s.enabled > 0);
    } else {
      const standup = templates.find((t) => t.id === "tpl-standup");
      setName(standup ? "Daily standup" : "");
      setTemplateId(standup?.id || "");
      setRecipientId("");
      setRecipientLabel("");
      setExtra(varsSkeleton(standup));
      setPreset("weekdays");
      setTime("09:30");
      setDow("1");
      setDom("1");
      setRawCron("30 9 * * 1-5");
      setEnabled(true);
    }
    setOpen(true);
  };

  const save = async () => {
    if (!name.trim()) return setErr("Name is required.");
    if (!templateId && !extra.trim()) return setErr("Pick a template or write a message.");
    if (!templateId && !recipientId) return setErr("Pick a recipient.");
    if (selectedTpl && !recipientId && !selectedTpl.recipient_id) return setErr("This template has no default recipient; pick one.");
    const cron_expr = buildCron(preset, time, dow, dom, rawCron);
    const body = {
      name: name.trim(),
      kind: "slack" as const,
      prompt: extra,
      schedule_preset: preset,
      cron_expr,
      enabled,
      slack_template_id: templateId,
      slack_recipient_id: recipientId,
      slack_recipient_label: recipientLabel,
    };
    setBusy("save");
    setErr("");
    try {
      if (editing) await api.updateSchedule(editing.id, body);
      else await api.createSchedule(body);
      setOpen(false);
      refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setBusy(null);
    }
  };

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      refresh();
      qc.invalidateQueries({ queryKey: ["slack-history"] });
    }
  };

  const extraHint = !selectedTpl
    ? "Message body ({{date}} is filled in)."
    : selectedTpl.ai_skill_id
      ? `Context for ${selectedTpl.ai_skill_id} (e.g. a PR URL). The AI drafts the message each run.`
      : 'Values for the template\'s placeholders as JSON, e.g. {"today": "…"}. {{date}} is automatic.';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <CalendarClock className="h-3.5 w-3.5" /> Scheduled Sends
        </h2>
        <button
          onClick={() => openForm(null)}
          className="inline-flex min-h-10 items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
        >
          <Plus className="h-3 w-3" /> New schedule
        </button>
      </div>
      <div className="divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
        {schedules.length === 0 && (
          <div className="p-5 text-center text-xs text-zinc-500">No scheduled Slack sends yet.</div>
        )}
        {schedules.map((s) => (
          <div key={s.id} className="flex flex-col gap-2 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <button onClick={() => openForm(s)} className="min-w-0 flex-1 text-left">
              <div className="flex items-center gap-2">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.enabled ? "bg-emerald-400" : "bg-zinc-600"}`} />
                <span className="truncate font-medium text-zinc-200">{s.name}</span>
                <span className="truncate text-zinc-500">
                  {tplName(s.slack_template_id) ?? "Custom message"} → {s.slack_recipient_label || "template default"}
                </span>
              </div>
              <div className="mt-0.5 pl-3.5 text-[11px] text-zinc-500">
                {formatHumanCadence(s.schedule_preset, s.cron_expr)}
                {s.enabled > 0 && s.next_run_at && ` · next ${formatShortTime(s.next_run_at)}`}
                {s.last_status && (
                  <span className={s.last_status === "sent" ? " text-emerald-400" : " text-rose-400"}>
                    {" "}· last {s.last_status.slice(0, 80)}
                  </span>
                )}
              </div>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <button
                disabled={busy !== null}
                onClick={() => act(s.id, () => api.updateSchedule(s.id, { enabled: !s.enabled }))}
                className="min-h-10 rounded-md px-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 md:min-h-0 md:py-0.5"
              >
                {s.enabled ? "Pause" : "Enable"}
              </button>
              <button
                disabled={busy !== null}
                onClick={() => window.confirm(`Send "${s.name}" to Slack now?`) && act(s.id, () => api.runScheduleNow(s.id))}
                title="Send now"
                className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-emerald-400 hover:bg-zinc-800 md:min-h-0 md:py-0.5"
              >
                <Play className="h-3 w-3" /> {busy === s.id ? "…" : "Now"}
              </button>
              <button
                disabled={busy !== null}
                onClick={() => window.confirm(`Delete schedule "${s.name}"?`) && act(s.id, () => api.deleteSchedule(s.id))}
                aria-label="Delete"
                className="min-h-10 rounded-md px-2 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 md:min-h-0 md:py-0.5"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4 animate-fade"
          onClick={() => setOpen(false)}
        >
          <div
            className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-zinc-800 bg-zinc-900 px-4 pt-3 pb-sheet animate-sheet sm:max-h-[90dvh] sm:rounded-xl sm:p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">{editing ? "Edit scheduled send" : "New scheduled send"}</h3>
              <button onClick={() => setOpen(false)} className="-mr-2 p-2.5 sm:mr-0 sm:p-0" aria-label="Close">
                <X className="h-4 w-4 text-zinc-400" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-zinc-400">Name *</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className="block text-xs text-zinc-400">Template</label>
                <select
                  value={templateId}
                  onChange={(e) => {
                    setTemplateId(e.target.value);
                    setExtra(varsSkeleton(templates.find((t) => t.id === e.target.value)));
                  }}
                  className={inputCls}
                >
                  <option value="">— Custom message —</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.ai_skill_id ? ` (AI: ${t.ai_skill_id})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Recipient{" "}
                  <span className="text-zinc-600">
                    {selectedTpl?.recipient_label ? `(default: ${selectedTpl.recipient_label})` : ""}
                  </span>
                </label>
                <SlackRecipientPicker
                  recipientId={recipientId}
                  recipientLabel={recipientLabel}
                  onChange={(id, label) => {
                    setRecipientId(id);
                    setRecipientLabel(label);
                  }}
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400">{selectedTpl ? "Vars / AI context" : "Message *"}</label>
                <textarea
                  rows={4}
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  className={`${inputCls} font-mono`}
                />
                <p className="mt-1 text-[11px] text-zinc-500">{extraHint}</p>
              </div>
              <div>
                <label className="block text-xs text-zinc-400">Cadence</label>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setPreset(p.value)}
                      className={`min-h-9 rounded-md border px-2.5 text-xs md:min-h-0 md:py-1 ${
                        preset === p.value ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200" : "border-zinc-800 text-zinc-400"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                {preset === "cron" ? (
                  <input value={rawCron} onChange={(e) => setRawCron(e.target.value)} placeholder="30 9 * * 1-5" className={`${inputCls} font-mono`} />
                ) : (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100" />
                    {preset === "weekly" && (
                      <select value={dow} onChange={(e) => setDow(e.target.value)} className="rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100">
                        {DAY_PILLS.map((d) => (
                          <option key={d.value} value={d.value}>
                            {d.full}
                          </option>
                        ))}
                      </select>
                    )}
                    {preset === "monthly" && (
                      <input
                        type="number"
                        min={1}
                        max={28}
                        value={dom}
                        onChange={(e) => setDom(e.target.value)}
                        className="w-20 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100"
                      />
                    )}
                  </div>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
              </label>
              <p className="text-[11px] text-amber-300/80">
                Scheduled sends post without a per-send confirmation. Check the recipient.
              </p>
              {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{err}</div>}
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button onClick={() => setOpen(false)} className="min-h-11 rounded-lg border border-zinc-700 bg-zinc-800 px-3 text-xs text-zinc-200 sm:min-h-0 sm:py-1.5">
                Cancel
              </button>
              <button
                disabled={busy === "save"}
                onClick={save}
                className="min-h-11 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 sm:min-h-0 sm:py-1.5"
              >
                {busy === "save" ? "Saving…" : "Save schedule"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
