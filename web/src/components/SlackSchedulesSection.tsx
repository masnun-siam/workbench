// @ui-tokens
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Play, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import type { ScheduledRoutine, SlackTemplate } from "../types";
import { SlackRecipientPicker } from "./SlackRecipientPicker";
import Select from "./Select";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { IconButton } from "./ui/IconButton";
import { NumberInput } from "./ui/NumberInput";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Switch } from "./ui/Switch";
import { Time } from "./ui/Time";
import { useConfirm } from "../lib/confirm";
import { formatFullTime } from "../lib/format";
import { placeholdersIn } from "../lib/slackText";
import { useToast } from "../lib/toast";
import {
  DAY_PILLS,
  buildCron,
  formatHumanCadence,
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
  const names = placeholdersIn(tpl.body_template);
  if (names.length === 0) return "";
  return JSON.stringify(Object.fromEntries(names.map((n) => [n, ""])), null, 2);
}

const inputCls =
  "hit-target w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent";

/** The browser's time zone name, read from the long time format ("… (Asia/Dhaka)"). */
const browserZone = () => formatFullTime(new Date()).match(/\(([^)]+)\)$/)?.[1] ?? "";

type FieldKey = "name" | "extra" | "recipient";

/** Recurring Slack sends (scheduled_routines kind=slack). The server fills `{{date}}`, drafts
 * with the template's AI skill when it has one, and sends once per tick. */
export function SlackSchedulesSection({ templates }: { templates: SlackTemplate[] }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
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
  const [enabled, setEnabled] = useState(false);
  const [err, setErr] = useState("");
  const [fieldErr, setFieldErr] = useState<{ key: FieldKey; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const extraRef = useRef<HTMLTextAreaElement>(null);
  const recipientRef = useRef<HTMLDivElement>(null);

  const selectedTpl = templates.find((t) => t.id === templateId);
  const refresh = () => qc.invalidateQueries({ queryKey: ["schedules"] });
  const errFor = (key: FieldKey) => (fieldErr?.key === key ? fieldErr.message : null);

  const openForm = (s: ScheduledRoutine | null) => {
    setErr("");
    setFieldErr(null);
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
      setName("");
      setTemplateId(standup?.id || "");
      setRecipientId("");
      setRecipientLabel("");
      setExtra(varsSkeleton(standup));
      setPreset("weekdays");
      setTime("09:30");
      setDow("1");
      setDom("1");
      setRawCron("30 9 * * 1-5");
      // A new schedule starts paused: nothing posts until the user turns it on.
      setEnabled(false);
    }
    setOpen(true);
  };

  const invalid = (key: FieldKey, message: string) => {
    setFieldErr({ key, message });
    if (key === "name") nameRef.current?.focus();
    else if (key === "extra") extraRef.current?.focus();
    else recipientRef.current?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus();
  };

  const save = async () => {
    if (!name.trim()) return invalid("name", "Name is required.");
    if (!templateId && !extra.trim()) return invalid("extra", "Pick a template or write a message.");
    if (!templateId && !recipientId) return invalid("recipient", "Pick a recipient.");
    if (selectedTpl && !recipientId && !selectedTpl.recipient_id)
      return invalid("recipient", "This template has no default recipient; pick one.");
    setFieldErr(null);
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

  const toggle = async (s: ScheduledRoutine) => {
    const next = !s.enabled;
    const set = async (value: boolean) => {
      await api.updateSchedule(s.id, { enabled: value });
      refresh();
    };
    setBusy(s.id);
    try {
      await set(next);
      toast.undo({
        message: next ? `Enabled "${s.name}"` : `Paused "${s.name}"`,
        onUndo: () => set(!next).catch((e) => toast.error(e instanceof Error ? e.message : String(e), () => set(!next))),
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), () => toggle(s));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const sendNow = (s: ScheduledRoutine) =>
    confirm({
      title: "Send now",
      target: s.name,
      body: `Posts "${tplName(s.slack_template_id) ?? "the custom message"}" to ${s.slack_recipient_label || "the template's default recipient"} right now.`,
      confirmLabel: "Send now",
      onConfirm: async () => {
        await api.runScheduleNow(s.id);
        refresh();
        qc.invalidateQueries({ queryKey: ["slack-history"] });
      },
    });

  const remove = (s: ScheduledRoutine) =>
    confirm({
      title: "Delete schedule",
      target: s.name,
      body: "The schedule stops and is removed. Messages already sent stay in Slack.",
      confirmLabel: "Delete schedule",
      danger: true,
      onConfirm: async () => {
        await api.deleteSchedule(s.id);
        refresh();
      },
    });

  const extraHint = !selectedTpl
    ? "Message body ({{date}} is filled in)."
    : selectedTpl.ai_skill_id
      ? `Context for ${selectedTpl.ai_skill_id} (e.g. a PR URL). The AI drafts the message each run.`
      : 'Values for the template\'s placeholders as JSON, e.g. {"today": "…"}. {{date}} is automatic.';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-body font-semibold text-fg">
          <CalendarClock aria-hidden className="h-3.5 w-3.5" /> Scheduled sends
        </h2>
        <button
          onClick={() => openForm(null)}
          className="hit-target inline-flex items-center gap-1 rounded-md px-2 text-caption text-accent hover:bg-accent/10"
        >
          <Plus aria-hidden className="h-3 w-3" /> New schedule
        </button>
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {schedules.length === 0 && (
          <div className="p-5 text-center text-caption text-fg-muted">No scheduled Slack sends yet.</div>
        )}
        {schedules.map((s) => (
          <div key={s.id} className="flex flex-col gap-2 px-3 py-2.5 text-caption sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <div className="min-w-0 flex-1">
              <button onClick={() => openForm(s)} className="flex min-w-0 max-w-full items-center gap-2 text-left">
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.enabled ? "bg-success" : "bg-fg-muted"}`}
                />
                <span className="truncate font-medium text-fg">{s.name}</span>
                <span className="truncate text-fg-muted">
                  {tplName(s.slack_template_id) ?? "Custom message"} → {s.slack_recipient_label || "template default"}
                </span>
              </button>
              <div className="mt-0.5 pl-3.5 text-caption text-fg-muted">
                {formatHumanCadence(s.schedule_preset, s.cron_expr)}
                {s.enabled > 0 && s.next_run_at ? (
                  <>
                    {" · next "}
                    <Time value={s.next_run_at} />
                  </>
                ) : (
                  s.enabled > 0 || " · paused"
                )}
                {s.last_status && (
                  <span className={s.last_status === "sent" ? " text-success" : " text-danger"}>
                    {" "}· last {s.last_status.slice(0, 80)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                disabled={busy !== null}
                onClick={() => toggle(s)}
                className="hit-target rounded-md px-2 text-fg-muted hover:bg-line hover:text-fg disabled:opacity-50"
              >
                {s.enabled ? "Pause" : "Enable"}
              </button>
              <button
                disabled={busy !== null}
                onClick={() => sendNow(s)}
                title="Send now"
                aria-label={`Send "${s.name}" now`}
                className="hit-target inline-flex items-center justify-center gap-1 rounded-md px-2 text-success hover:bg-line disabled:opacity-50"
              >
                <Play aria-hidden className="h-3 w-3" /> Now
              </button>
              <IconButton label={`Delete schedule "${s.name}"`} tone="danger" disabled={busy !== null} onClick={() => remove(s)}>
                <Trash2 aria-hidden className="h-3 w-3" />
              </IconButton>
            </div>
          </div>
        ))}
      </div>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        variant="sheet"
        label={editing ? "Edit scheduled send" : "New scheduled send"}
        footer={
          <>
            <button
              onClick={() => setOpen(false)}
              className="hit-target rounded-lg border border-line bg-line px-3 text-caption text-fg"
            >
              Cancel
            </button>
            <button
              disabled={busy === "save"}
              onClick={save}
              className="hit-target rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
            >
              {busy === "save" ? "Saving…" : "Save schedule"}
            </button>
          </>
        }
      >
        <div className="space-y-3 p-4">
          <Field label="Name" required error={errFor("name")}>
            <input
              ref={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Weekday standup"
              className={inputCls}
            />
          </Field>
          <Field label="Template">
            <Select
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
            </Select>
          </Field>
          <div ref={recipientRef}>
            <div className="mb-1 text-caption font-medium text-fg">
              Recipient{selectedTpl?.recipient_label ? ` (default: ${selectedTpl.recipient_label})` : ""}
            </div>
            <SlackRecipientPicker
              recipientId={recipientId}
              recipientLabel={recipientLabel}
              onChange={(id, label) => {
                setRecipientId(id);
                setRecipientLabel(label);
              }}
            />
            {errFor("recipient") && (
              <p role="alert" className="mt-1 text-caption text-danger">
                {errFor("recipient")}
              </p>
            )}
          </div>
          <Field
            label={selectedTpl ? "Variables / extra context" : "Message"}
            required={!selectedTpl}
            help={extraHint}
            error={errFor("extra")}
          >
            <textarea
              ref={extraRef}
              rows={4}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              className={`${inputCls} py-2 font-mono`}
            />
          </Field>
          <div className="space-y-2">
            <SegmentedControl
              label="Cadence"
              options={PRESETS}
              value={preset}
              onChange={(v) => setPreset(v as Preset)}
              className="flex-wrap"
            />
            {preset === "cron" ? (
              <Field
                label="Cron expression"
                help="Five fields: minute hour day-of-month month day-of-week. For example 30 9 * * 1-5 is 09:30 on weekdays."
              >
                <input value={rawCron} onChange={(e) => setRawCron(e.target.value)} placeholder="30 9 * * 1-5" className={`${inputCls} font-mono`} />
              </Field>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Time">
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="hit-target rounded-lg border border-line bg-surface px-2 text-caption text-fg"
                  />
                </Field>
                {preset === "weekly" && (
                  <Field label="Day of week">
                    <Select value={dow} onChange={(e) => setDow(e.target.value)} className="hit-target rounded-lg border border-line bg-surface px-2 text-caption text-fg">
                      {DAY_PILLS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.full}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {preset === "monthly" && (
                  <NumberInput
                    label="Day of month"
                    value={Number(dom) || null}
                    min={1}
                    max={28}
                    onChange={(v) => setDom(String(v ?? 1))}
                    className="w-28"
                  />
                )}
              </div>
            )}
            <p className="text-caption text-fg-muted">
              Runs in the server's local time zone{browserZone() ? ` (this browser is in ${browserZone()})` : ""}.
            </p>
          </div>
          <Switch
            label="Enabled"
            checked={enabled}
            onChange={setEnabled}
            description={editing ? undefined : "New schedules start paused."}
          />
          <p className="text-caption text-warning">
            Scheduled sends post without a per-send confirmation. Check the recipient.
          </p>
          {err && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              {err}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
