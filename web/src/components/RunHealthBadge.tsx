import { AlertTriangle, Repeat } from "lucide-react";
import type { RunRecord } from "../types";

export interface RunHealth {
  level: number;
  label: string;
  confidence: number;
  checked_at: string;
}

/** Parses `jev_health`; returns a verdict only worth showing (looping or stuck, confidence >= 0.5). */
export function visibleHealth(run: Pick<RunRecord, "status" | "jev_health">): RunHealth | null {
  if (run.status !== "running" || !run.jev_health) return null;
  try {
    const h = JSON.parse(run.jev_health) as RunHealth;
    return h.level >= 1 && h.confidence >= 0.5 ? h : null;
  } catch {
    return null;
  }
}

/** Subtle jev badge: amber when the run looks to be looping, rose when stuck. */
export function RunHealthBadge({ run }: { run: Pick<RunRecord, "status" | "jev_health"> }) {
  const h = visibleHealth(run);
  if (!h) return null;
  const stuck = h.level >= 2;
  const Icon = stuck ? AlertTriangle : Repeat;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
        stuck
          ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
          : "border-amber-500/30 bg-amber-500/10 text-amber-300"
      }`}
      title={`jev ${h.confidence.toFixed(2)} · checked ${new Date(h.checked_at).toLocaleTimeString()}`}
    >
      <Icon className="h-3 w-3" />
      {stuck ? "stuck?" : "looping?"}
    </span>
  );
}
