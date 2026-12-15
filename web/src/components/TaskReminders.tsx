// @ui-tokens
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import type { TskReminder } from "../types";
import { Time } from "./ui/Time";
import { IconButton } from "./ui/IconButton";

const INPUT =
  "control rounded-lg border border-line bg-surface px-2.5 text-caption text-fg outline-none focus:border-accent";
const CHIP =
  "control inline-flex items-center rounded-lg border border-line bg-raised px-2.5 text-caption text-fg hover:bg-line disabled:opacity-50";
const BTN_PRIMARY =
  "control inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50";

export const REMINDERS_KEY = ["tsk-reminders"] as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** `Date` → value for `<input type="datetime-local">` in local time. */
function toLocalInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
    { label: "In 1 hour", at: () => new Date(Date.now() + 60 * 60 * 1000) },
    { label: "In 3 hours", at: () => new Date(Date.now() + 3 * 60 * 60 * 1000) },
  ];
  if (new Date().getHours() < 17) out.push({ label: "This evening", at: () => atHour(0, 18) });
  out.push({ label: "Tomorrow 9:00", at: () => atHour(1, 9) });
  const monday = new Date();
  const ahead = ((8 - monday.getDay()) % 7) || 7;
  out.push({ label: "Next Monday", at: () => atHour(ahead, 9) });
  return out;
}

const STATE_STYLE: Record<TskReminder["state"], string> = {
  scheduled: "text-fg-muted",
  due: "text-warning font-semibold",
  snoozed: "text-fg-muted",
  done: "text-fg-muted line-through",
};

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
  for (const r of reminders ?? []) {
    if (r.task_number == null || r.state === "done") continue;
    const cur = m.get(r.task_number);
    // Due beats scheduled; otherwise the soonest.
    const rank = (x: TskReminder) => (x.state === "due" ? 0 : 1);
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

/** Reminders section of a task's detail pane: list, quick picks, custom time. */
export function TaskReminders({ taskNumber, disabled }: { taskNumber: number; disabled?: boolean }) {
  const qc = useQueryClient();
  const { data: all } = useTskReminders();
  const reminders = (all ?? []).filter((r) => r.task_number === taskNumber);
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: REMINDERS_KEY });
      qc.invalidateQueries({ queryKey: ["attention"] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the reminder");
    } finally {
      setBusy(false);
    }
  };

  const add = (at: Date) =>
    run(async () => {
      await api.createTskReminder({ task: taskNumber, remind_at: at.toISOString(), note: note.trim() || undefined });
      setNote("");
      setCustom("");
    });

  const customDate = custom ? new Date(custom) : null;
  const customValid = customDate != null && !Number.isNaN(customDate.getTime()) && customDate.getTime() > Date.now();

  return (
    <div className="rounded-xl border border-line bg-raised/50 p-3 space-y-2.5">
      <div className="flex items-center gap-1.5 text-caption font-semibold text-fg-muted">
        <Bell className="h-3.5 w-3.5" aria-hidden /> Reminders
      </div>

      {reminders.length > 0 && (
        <ul className="space-y-1">
          {reminders.map((r) => (
            <li key={r.id} className="flex items-center gap-2 text-caption">
              {r.state === "due" ? (
                <BellRing className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
              ) : (
                <Bell className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
              )}
              <span className={STATE_STYLE[r.state]}>
                <Time value={r.remind_at} />
              </span>
              {r.state !== "scheduled" && <span className="font-mono text-fg-muted">{r.state}</span>}
              <span className="min-w-0 flex-1 truncate text-fg" title={r.note}>
                {r.note}
              </span>
              <IconButton
                label="Delete reminder"
                disabled={busy}
                onClick={() => run(() => api.deleteTskReminder(r.id))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={300}
        placeholder="What to remember (optional)"
        aria-label="Reminder note"
        className={`${INPUT} w-full`}
      />
      <div className="flex flex-wrap gap-1.5">
        {presets().map((p) => (
          <button key={p.label} disabled={busy || disabled} onClick={() => add(p.at())} className={CHIP}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="datetime-local"
          value={custom}
          min={toLocalInput(new Date())}
          onChange={(e) => setCustom(e.target.value)}
          aria-label="Custom reminder time"
          className={INPUT}
        />
        <button
          disabled={busy || disabled || !customValid}
          onClick={() => customDate && add(customDate)}
          className={BTN_PRIMARY}
        >
          <Plus className="h-3 w-3" aria-hidden /> Add reminder
        </button>
      </div>
      {err && <p className="text-caption text-danger">{err}</p>}
      <p className="text-caption text-fg-muted">
        When it's due you get a desktop and phone alert and a Needs Attention item; snooze or dismiss it there.
      </p>
    </div>
  );
}
