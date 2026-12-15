// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClockOff, Bell, BellRing, Check, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { TskReminder } from "../types";
import Select from "./Select";
import { Time } from "./ui/Time";
import { IconButton } from "./ui/IconButton";

const INPUT =
  "control rounded-lg border border-line bg-surface px-2.5 text-caption text-fg outline-none focus:border-accent";
const CHIP =
  "control inline-flex items-center rounded-lg border border-line bg-surface px-2.5 text-caption text-fg hover:border-accent/50 hover:bg-accent/10 disabled:opacity-50";
const GHOST =
  "control inline-flex items-center gap-1 rounded-lg px-2 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-50";
const BTN_PRIMARY =
  "control inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50";

export const REMINDERS_KEY = ["tsk-reminders"] as const;

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "Today 18:00", "Tomorrow 09:00", "Mon 21 Dec, 09:00" in local time. */
export function reminderWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(d) - startOf(now)) / DAY);
  if (days === 0) return `Today ${clock(d)}`;
  if (days === 1) return `Tomorrow ${clock(d)}`;
  if (days === -1) return `Yesterday ${clock(d)}`;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${clock(d)}`;
}

/** Now + `ms`, rounded up to the next quarter hour so presets land on clean times. */
export function inRounded(ms: number, now: number = Date.now()) {
  const q = 15 * 60 * 1000;
  return new Date(Math.ceil((now + ms) / q) * q);
}

function atHour(daysAhead: number, hour: number) {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Quick picks. "This evening" only while it's still ahead. */
function presets(): { label: string; at: () => Date }[] {
  const out = [
    { label: "In 1 hour", at: () => inRounded(60 * 60 * 1000) },
    { label: "In 3 hours", at: () => inRounded(3 * 60 * 60 * 1000) },
  ];
  if (new Date().getHours() < 17) out.push({ label: "This evening", at: () => atHour(0, 18) });
  out.push({ label: "Tomorrow 09:00", at: () => atHour(1, 9) });
  const ahead = ((8 - new Date().getDay()) % 7) || 7;
  out.push({ label: "Next Monday", at: () => atHour(ahead, 9) });
  return out;
}

/** 15-minute slots for the custom time picker. */
const TIMES = Array.from({ length: 96 }, (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`);

/** All live reminders, shared by the list badges and the detail section. */
export function useTskReminders() {
  return useQuery({
    queryKey: REMINDERS_KEY,
    queryFn: () => api.listTskReminders(),
    refetchInterval: 30000,
  });
}

/** Soonest pending reminder per task number, for list-row badges. */
export function nextReminderByTask(reminders: TskReminder[] | undefined) {
  const m = new Map<number, TskReminder>();
  const rank = (x: TskReminder) => (x.state === "due" ? 0 : 1);
  for (const r of reminders ?? []) {
    if (r.task_number == null || r.state === "done") continue;
    const cur = m.get(r.task_number);
    if (!cur || rank(r) < rank(cur) || (rank(r) === rank(cur) && r.remind_at < cur.remind_at)) {
      m.set(r.task_number, r);
    }
  }
  return m;
}

export function ReminderBadge({ r }: { r: TskReminder }) {
  const due = r.state === "due";
  return (
    <span className={`inline-flex items-center gap-1 ${due ? "font-semibold text-warning" : ""}`}>
      {due ? <BellRing className="h-3 w-3" aria-hidden /> : <Bell className="h-3 w-3" aria-hidden />}
      <span className="sr-only">Reminder</span>
      {due ? "reminder due" : <Time value={r.remind_at} />}
    </span>
  );
}

function ReminderRow({
  r,
  busy,
  onDelete,
  onSnooze,
  onDone,
}: {
  r: TskReminder;
  busy: boolean;
  onDelete: () => void;
  onSnooze: () => void;
  onDone: () => void;
}) {
  const due = r.state === "due";
  return (
    <li
      className={`group flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 text-caption ${
        due ? "bg-warning/10" : ""
      }`}
    >
      {due ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-warning/20 px-1.5 py-0.5 font-semibold text-warning">
          <BellRing className="h-3 w-3" aria-hidden /> Due
        </span>
      ) : (
        <span className="font-medium tabular-nums text-fg" title={new Date(r.remind_at).toString()}>
          {reminderWhen(r.remind_at)}
        </span>
      )}
      <span className={`min-w-0 flex-1 truncate ${due ? "text-fg" : "text-fg-muted"}`} title={r.note || undefined}>
        {r.note || (due ? reminderWhen(r.remind_at) : "")}
        {r.state === "snoozed" && r.snoozed_until && (
          <span className="text-fg-muted"> (snoozed until {clock(new Date(r.snoozed_until))})</span>
        )}
      </span>
      {due ? (
        <span className="flex items-center gap-1">
          <button disabled={busy} onClick={onSnooze} className={GHOST}>
            <AlarmClockOff className="h-3 w-3" aria-hidden /> Snooze 1h
          </button>
          <button disabled={busy} onClick={onDone} className={GHOST}>
            <Check className="h-3 w-3" aria-hidden /> Done
          </button>
        </span>
      ) : (
        <IconButton
          label="Delete reminder"
          disabled={busy}
          onClick={onDelete}
          className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </IconButton>
      )}
    </li>
  );
}

/** Reminders section of a task's detail pane: the list, and a composer behind "Remind me". */
export function TaskReminders({ taskNumber, disabled }: { taskNumber: number; disabled?: boolean }) {
  const qc = useQueryClient();
  const { data: all } = useTskReminders();
  const reminders = (all ?? []).filter((r) => r.task_number === taskNumber);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState("");
  const [day, setDay] = useState(() => dateInput(new Date(Date.now() + DAY)));
  const [time, setTime] = useState("09:00");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const noteRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) noteRef.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    setPicking(false);
    setNote("");
    setErr("");
  };

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: REMINDERS_KEY });
      after?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the reminder");
    } finally {
      setBusy(false);
    }
  };

  const add = (at: Date) =>
    run(() => api.createTskReminder({ task: taskNumber, remind_at: at.toISOString(), note: note.trim() || undefined }), close);

  const custom = new Date(`${day}T${time}`);
  const customValid = !Number.isNaN(custom.getTime()) && custom.getTime() > Date.now();

  return (
    <section aria-labelledby={`reminders-${taskNumber}`} className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h4 id={`reminders-${taskNumber}`} className="text-caption font-semibold text-fg-muted">
          Reminders
        </h4>
        {!open && (
          <button disabled={disabled} onClick={() => setOpen(true)} className={GHOST}>
            <Plus className="h-3 w-3" aria-hidden /> Remind me
          </button>
        )}
      </div>

      {reminders.length > 0 ? (
        <ul className="space-y-0.5">
          {reminders.map((r) => (
            <ReminderRow
              key={r.id}
              r={r}
              busy={busy}
              onDelete={() => run(() => api.deleteTskReminder(r.id))}
              onSnooze={() => run(() => api.snoozeAttention(`reminder:${r.id}`, 60))}
              onDone={() => run(() => api.dismissAttention(`reminder:${r.id}`))}
            />
          ))}
        </ul>
      ) : (
        !open && (
          <p className="text-caption text-fg-muted">
            {disabled ? "Done tasks can't get new reminders." : "None set. When one is due you get a desktop and phone alert."}
          </p>
        )
      )}

      {open && (
        <div
          className="space-y-2 rounded-xl border border-line bg-raised/50 p-2.5"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          <div className="flex items-center gap-1.5">
            <input
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              placeholder="What should it say? (optional)"
              aria-label="Reminder note"
              className={`${INPUT} min-w-0 flex-1`}
            />
            <IconButton label="Cancel" onClick={close}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets().map((p) => (
              <button key={p.label} disabled={busy} onClick={() => add(p.at())} className={CHIP}>
                {p.label}
              </button>
            ))}
            <button
              disabled={busy}
              onClick={() => setPicking((v) => !v)}
              aria-expanded={picking}
              className={`${CHIP} ${picking ? "border-accent/50 bg-accent/10" : ""}`}
            >
              Pick a time…
            </button>
          </div>
          {picking && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={day}
                min={dateInput(new Date())}
                onChange={(e) => setDay(e.target.value)}
                aria-label="Reminder day"
                className={INPUT}
              />
              <Select
                value={time}
                onChange={(e) => setTime(e.target.value)}
                aria-label="Reminder time"
                className="rounded-lg border border-line bg-surface px-2.5 text-caption text-fg"
              >
                {TIMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
              <button disabled={busy || !customValid} onClick={() => add(custom)} className={BTN_PRIMARY}>
                Set reminder
              </button>
              {!customValid && <span className="text-caption text-fg-muted">Pick a time in the future.</span>}
            </div>
          )}
        </div>
      )}
      {err && (
        <p role="alert" className="text-caption text-danger">
          {err}
        </p>
      )}
    </section>
  );
}
