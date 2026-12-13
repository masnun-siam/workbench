// @ui-tokens
import { AlertTriangle, Repeat } from "lucide-react";
import type { RunRecord } from "../types";
import { formatTime } from "../lib/format";
import { Tooltip } from "./ui/Tooltip";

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
    <Tooltip content={`jev ${h.confidence.toFixed(2)} · checked ${formatTime(h.checked_at)}`}>
      <span
        tabIndex={0}
        className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption font-medium ${
          stuck ? "border-danger/30 bg-danger/10 text-danger" : "border-warning/30 bg-warning/10 text-warning"
        }`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {stuck ? "stuck?" : "looping?"}
      </span>
    </Tooltip>
  );
}
