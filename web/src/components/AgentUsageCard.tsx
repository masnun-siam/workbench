import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Gauge, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { AgentUsage, AgentUsageWindow, AgentsUsageSnapshot } from "../types";

const POLL_MS = 60_000;

function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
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
  if (pct >= snap.critical_at) return { bar: "bg-rose-500", text: "text-rose-300" };
  if (pct >= snap.warning_at) return { bar: "bg-amber-500", text: "text-amber-300" };
  return { bar: "bg-emerald-500", text: "text-zinc-200" };
}

function UsageBar({ w, snap, now, stale }: { w: AgentUsageWindow; snap: AgentsUsageSnapshot; now: number; stale: boolean }) {
  const pct = Math.min(100, Math.max(0, w.used_percent));
  const sev = severity(pct, snap);
  const resetLabel = resetsIn(w.resets_at, now);
  return (
    <div className="min-w-0" title={w.resets_at ? new Date(w.resets_at).toLocaleString() : undefined}>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px]">
        <span className="font-medium text-zinc-400">{w.window === "5h" ? "5-hour" : "7-day"}</span>
        <span className={stale ? "text-zinc-500" : sev.text}>
          <span className="font-semibold tabular-nums">{Math.round(pct)}%</span>
          <span className="ml-1.5 text-zinc-500">{resetLabel}</span>
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
        <div
          className={`h-full rounded-full transition-all ${stale ? "bg-zinc-600" : sev.bar}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function AgentBlock({ a, snap, now }: { a: AgentUsage; snap: AgentsUsageSnapshot; now: number }) {
  const stale = !!a.error;
  return (
    <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">{a.label}</span>
        <span className="text-[11px] text-zinc-500">
          {stale && a.fetched_at ? `as of ${ago(a.fetched_at, now)}` : a.source === "statusline" ? "from statusline" : null}
        </span>
      </div>
      {a.error && (
        <div className="mb-2 flex items-start gap-1.5 text-[11px] text-amber-300/90">
          <AlertCircle className="mt-px h-3 w-3 shrink-0" />
          <span className="min-w-0">Unavailable: {a.error}</span>
        </div>
      )}
      <div className="space-y-3">
        {a.groups.map((g) => (
          <div key={g.name} className="space-y-1.5">
            {a.groups.length > 1 && <div className="text-[11px] uppercase tracking-wider text-zinc-500">{g.name}</div>}
            <div className="grid gap-2 sm:grid-cols-2">
              {g.windows.map((w) => (
                <UsageBar key={w.window} w={w} snap={snap} now={now} stale={stale} />
              ))}
            </div>
            {g.scoped?.map((s) => (
              <div key={s.label} className="text-[11px] text-zinc-500">
                7-day {s.label} only: <span className="tabular-nums text-zinc-300">{Math.round(s.used_percent)}%</span>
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
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 sm:p-4">
      <div className="mb-2.5 flex items-center justify-between gap-2 text-xs font-medium text-zinc-400">
        <span className="inline-flex items-center gap-1.5">
          <Gauge className="h-3.5 w-3.5" /> Agent plan usage
        </span>
        <span className="inline-flex items-center gap-2">
          {snap && <span className="text-[11px] text-zinc-500">updated {ago(snap.checked_at, now)}</span>}
          <button
            onClick={() => void load(true)}
            disabled={busy}
            title="Refresh now"
            aria-label="Refresh agent usage"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 md:min-h-0 md:min-w-0 md:p-1"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </span>
      </div>
      {err && !snap && <div className="text-xs text-rose-300">Could not load usage: {err}</div>}
      {!snap && !err && <div className="text-xs text-zinc-500">Checking limits…</div>}
      {snap && (
        <div className="grid gap-2.5 lg:grid-cols-2">
          {snap.agents.map((a) => (
            <AgentBlock key={a.agent} a={a} snap={snap} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}
