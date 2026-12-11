import type { RunStatus } from "../types";

const STATUS_STYLES: Record<RunStatus | string, string> = {
  queued: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  running: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  waiting_for_input: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  completed: "bg-zinc-700/40 text-zinc-200 border-zinc-600/40",
  succeeded: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  lost: "bg-zinc-800 text-zinc-400 border-zinc-700",
  failed: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  cancelled: "bg-zinc-800 text-zinc-400 border-zinc-700",
  interactive: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  handed_off: "bg-violet-500/15 text-violet-300 border-violet-500/30",
};

const LIVE_STYLES: Record<string, { label: string; cls: string; dot: string; pulse: boolean }> = {
  working: { label: "Running", cls: STATUS_STYLES.running, dot: "bg-emerald-400", pulse: true },
  blocked: { label: "Needs you", cls: STATUS_STYLES.waiting_for_input, dot: "bg-amber-400", pulse: true },
  done: { label: "Done", cls: "bg-sky-500/15 text-sky-300 border-sky-500/30", dot: "bg-sky-400", pulse: false },
  idle: { label: "Idle", cls: "bg-zinc-800 text-zinc-300 border-zinc-700", dot: "bg-zinc-500", pulse: false },
};

/**
 * Run status pill. For a run that lives in a terminal (interactive / handed off) the bare
 * status says nothing, so pass `activity` and `hasPendingQuestion` to show what it is doing.
 */
export function StatusBadge({
  status,
  activity,
  hasPendingQuestion,
}: {
  status: string;
  activity?: string | null;
  hasPendingQuestion?: boolean;
}) {
  const inTerminal = status === "interactive" || status === "handed_off";
  const live = inTerminal ? LIVE_STYLES[hasPendingQuestion ? "blocked" : activity || "working"] : undefined;
  const cls = live?.cls ?? STATUS_STYLES[status] ?? STATUS_STYLES.completed;
  const label = live?.label ?? status.replace(/_/g, " ");
  const dot =
    live ? { color: live.dot, pulse: live.pulse }
    : status === "running" ? { color: "bg-emerald-400", pulse: true }
    : status === "waiting_for_input" ? { color: "bg-amber-400", pulse: true }
    : null;
  return (
    <span
      title={inTerminal ? (status === "handed_off" ? "In your terminal" : "In Workbench terminal") : undefined}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${cls}`}
    >
      {dot && (
        <span className={`h-1.5 w-1.5 rounded-full ${dot.color} ${dot.pulse ? "animate-pulse" : ""}`} />
      )}
      {label}
    </span>
  );
}

export function EngineBadge({ engine }: { engine: string }) {
  const isClaude = engine === "claude";
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider border ${
        isClaude
          ? "bg-orange-500/10 text-orange-300 border-orange-500/25"
          : "bg-sky-500/10 text-sky-300 border-sky-500/25"
      }`}
    >
      {isClaude ? "Claude" : "AGY"}
    </span>
  );
}
