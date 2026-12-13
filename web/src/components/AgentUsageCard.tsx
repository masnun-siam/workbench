// @ui-tokens
import { Tooltip } from "./ui/Tooltip";
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Gauge, Info, RefreshCw } from "lucide-react";
import { api } from "../api";
import { formatFullTime, formatTime } from "../lib/format";
import { IconButton } from "./ui/IconButton";
import type { AgentUsage, AgentUsageWindow, AgentsUsageSnapshot } from "../types";

const POLL_MS = 60_000;

function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  return formatTime(iso, new Date(now));
}

function resetsIn(iso: string | null, now: number): string {
  if (!iso) return "not started";
  const mins = Math.round((new Date(iso).getTime() - now) / 60_000);
  if (mins <= 0) return "resetting";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `resets in ${d}d ${h}h`;
  if (h > 0) return `resets in ${h}h ${m}m`;
  return `resets in ${m}m`;
}

function severity(pct: number, snap: AgentsUsageSnapshot) {
  if (pct >= snap.critical_at) return { bar: "bg-danger", text: "text-danger" };
  if (pct >= snap.warning_at) return { bar: "bg-warning", text: "text-warning" };
  return { bar: "bg-success", text: "text-fg" };
}

function UsageBar({
  w,
  snap,
  now,
  stale,
  label,
}: {
  w: AgentUsageWindow;
  snap: AgentsUsageSnapshot;
  now: number;
  stale: boolean;
  label: string;
}) {
  const pct = Math.min(100, Math.max(0, w.used_percent));
  const sev = severity(pct, snap);
  const resetLabel = resetsIn(w.resets_at, now);
  return (
    <Tooltip content={w.resets_at ? formatFullTime(w.resets_at) : null}>
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-caption">
        <span className="font-medium text-fg-muted">{w.window === "5h" ? "5-hour" : "7-day"}</span>
        <span className={stale ? "text-fg-muted" : sev.text}>
          <span className="font-semibold tabular-nums">{Math.round(pct)}%</span>
          <span className="ml-1.5 text-fg-muted">{resetLabel}</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${label} ${w.window === "5h" ? "5-hour" : "7-day"}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="h-1.5 overflow-hidden rounded-full bg-line"
      >
        <div
          className={`h-full rounded-full transition-all ${stale ? "bg-fg-muted" : sev.bar}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
    </Tooltip>
  );
}

function AgentBlock({ a, snap, now }: { a: AgentUsage; snap: AgentsUsageSnapshot; now: number }) {
  const stale = !!a.error;
  return (
    <div className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-body font-semibold text-fg">{a.label}</span>
        <span className="text-caption text-fg-muted">
          {stale && a.fetched_at ? `as of ${ago(a.fetched_at, now)}` : a.source === "statusline" ? "from statusline" : null}
        </span>
      </div>
      {a.error && (
        <div className="mb-2 flex items-start gap-1.5 text-caption text-warning">
          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">Unavailable: {a.error}</span>
        </div>
      )}
      <div className="space-y-3">
        {a.groups.map((g) => (
          <div key={g.name} className="space-y-1.5">
            {a.groups.length > 1 && <div className="text-caption text-fg-muted">{g.name}</div>}
            <div className="grid gap-2 sm:grid-cols-2">
              {g.windows.map((w) => (
                <UsageBar
                  key={w.window}
                  w={w}
                  snap={snap}
                  now={now}
                  stale={stale}
                  label={a.groups.length > 1 ? g.name : a.label}
                />
              ))}
            </div>
            {g.scoped?.map((s) => (
              <div key={s.label} className="text-caption text-fg-muted">
                7-day {s.label} only: <span className="tabular-nums text-fg">{Math.round(s.used_percent)}%</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Claude / Antigravity plan usage — 5-hour and 7-day limits, polled from the daemon's cache. */
export function AgentUsageCard() {
  const [snap, setSnap] = useState<AgentsUsageSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async (refresh = false) => {
    if (refresh) setBusy(true);
    try {
      setSnap(await api.agentsUsage(refresh));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), POLL_MS);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  return (
    <div className="rounded-xl border border-line bg-raised p-3 sm:p-4">
      <div className="mb-2.5 flex items-center justify-between gap-2 text-caption font-medium text-fg-muted">
        <span className="inline-flex items-center gap-2 text-body font-semibold text-fg">
          <Gauge className="h-4 w-4 text-accent" aria-hidden /> Agent plan usage
          <IconButton
            label={
              snap
                ? `Bars turn amber at ${snap.warning_at}% and red at ${snap.critical_at}% of a limit.`
                : "Bars turn amber and red as a limit fills."
            }
          >
            <Info className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
        </span>
        <span className="inline-flex items-center gap-2">
          {snap && <span className="text-caption text-fg-muted">updated {ago(snap.checked_at, now)}</span>}
          <IconButton label="Refresh agent usage" onClick={() => void load(true)} disabled={busy}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
        </span>
      </div>
      {err && !snap && <div className="text-caption text-danger">Could not load usage: {err}</div>}
      {!snap && !err && <div className="text-caption text-fg-muted">Checking limits…</div>}
      {snap && (
        <div className="grid items-start gap-2.5 lg:grid-cols-2">
          {snap.agents.map((a) => (
            <AgentBlock key={a.agent} a={a} snap={snap} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}
