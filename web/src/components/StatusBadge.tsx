import { Ban, CheckCircle2, CircleDot, Coffee, MessageCircleQuestion, XCircle, type LucideIcon } from "lucide-react";
import { RUN_STATE_LABELS, runDisplayState, type RunDisplayState } from "../lib/runDisplayState";

/** Each state has its own colour, icon and text (FR-10); Cancelled is distinct from Done. */
const STATE_STYLES: Record<RunDisplayState, { cls: string; Icon: LucideIcon; pulse: boolean }> = {
  live: { cls: "bg-sky-500/15 text-sky-300 border-sky-500/30", Icon: CircleDot, pulse: true },
  needs_you: { cls: "bg-amber-500/15 text-amber-300 border-amber-500/30", Icon: MessageCircleQuestion, pulse: true },
  done: { cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25", Icon: CheckCircle2, pulse: false },
  failed: { cls: "bg-rose-500/15 text-rose-300 border-rose-500/30", Icon: XCircle, pulse: false },
  cancelled: { cls: "bg-zinc-800 text-zinc-300 border-zinc-700", Icon: Ban, pulse: false },
};

/**
 * Run (or Make job) status pill, drawn from the shared `runDisplayState` rule so it
 * always matches the Runs filter. The raw status is in the tooltip.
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
  const state = runDisplayState({ status, activity, hasPendingQuestion });
  // An open terminal that finished its turn counts as Done but may need a follow-up: say Idle.
  const idle = state === "done" && (status === "interactive" || status === "handed_off");
  const { cls, Icon, pulse } = idle
    ? { cls: "bg-violet-500/10 text-violet-300 border-violet-500/25", Icon: Coffee, pulse: false }
    : STATE_STYLES[state];
  const where = status === "handed_off" ? " · in your terminal" : status === "interactive" ? " · in Workbench terminal" : "";
  const raw = `${status.replace(/_/g, " ")}${activity ? ` (${activity})` : ""}${where}`;
  return (
    <span
      title={raw}
      data-state={state}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption font-medium ${cls}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${pulse ? "motion-safe:animate-pulse" : ""}`} aria-hidden />
      {idle ? "Idle" : RUN_STATE_LABELS[state]}
    </span>
  );
}

const ENGINE_BADGE_LABELS: Record<string, string> = {
  claude: "Claude",
  agy: "Antigravity",
  opencode: "opencode",
  qwen: "Qwen",
};

/** The engine's display name, as the badge shows it. */
export const engineLabel = (engine: string) =>
  ENGINE_BADGE_LABELS[engine] ?? (engine.startsWith("claude:") ? `Claude · ${engine.slice("claude:".length)}` : engine);

export function EngineBadge({ engine }: { engine: string }) {
  const cls =
    engine === "claude" || engine.startsWith("claude:")
      ? "bg-orange-500/10 text-orange-300 border-orange-500/25"
      : engine === "qwen"
        ? "bg-teal-500/10 text-teal-300 border-teal-500/25"
        : "bg-sky-500/10 text-sky-300 border-sky-500/25";
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-caption font-medium ${cls}`}>
      {engineLabel(engine)}
    </span>
  );
}
