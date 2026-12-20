// @ui-tokens
import { Server } from "lucide-react";

export interface HostBadgeProps {
  /** null/undefined = the hub: nothing is shown. */
  hostName?: string | null;
  hostState?: string | null;
  className?: string;
}

/** The machine a run is on; hidden for the hub. Warning style, with "offline", when the machine is unreachable. */
export function HostBadge({ hostName, hostState, className = "" }: HostBadgeProps) {
  if (!hostName) return null;
  const offline = hostState === "offline";
  return (
    <span
      data-host-badge
      data-offline={offline ? "true" : undefined}
      title={offline ? `${hostName} is offline; the run is paused until it reconnects` : `Running on ${hostName}`}
      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-caption font-medium ${
        offline ? "border-warning/40 bg-warning/10 text-warning" : "border-line bg-raised text-fg-muted"
      } ${className}`}
    >
      <Server className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">{hostName}</span>
      {offline && <span className="shrink-0">offline</span>}
    </span>
  );
}
