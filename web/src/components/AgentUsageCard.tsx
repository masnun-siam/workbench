// @ui-tokens
import { Tooltip } from "./ui/Tooltip";
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Gauge, RefreshCw } from "lucide-react";
import { api } from "../api";
import { formatFullTime, formatTime } from "../lib/format";
import { IconButton } from "./ui/IconButton";
import type { AgentUsage, AgentUsageGroup, AgentUsageWindow, AgentsUsageSnapshot, HermesStatus } from "../types";

const POLL_MS = 60_000;

function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  return formatTime(iso, new Date(now));
}

function resetsLabel(iso: string | null, now: number): string {
  if (!iso) return "not started";
  const mins = Math.round((new Date(iso).getTime() - now) / 60_000);
  if (mins <= 0) return "resetting";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `resets ${d}d ${h}h`;
  if (h > 0) return `resets ${h}h ${m}m`;
  return `resets ${m}m`;
}

function severity(pct: number, snap: AgentsUsageSnapshot, inactive: boolean) {
  if (pct >= snap.critical_at) return { bar: "bg-danger", text: "text-danger" };
  if (pct >= snap.warning_at) return { bar: "bg-warning", text: "text-warning" };
  if (inactive) return { bar: "bg-success", text: "text-fg-muted" };
  return { bar: "bg-success", text: "text-fg" };
}

function UsageMeter({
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
  const inactive = pct === 0 && !w.resets_at;
  const sev = severity(pct, snap, inactive);
  const windowName = w.window === "5h" ? "5-hour" : w.window === "7d" ? "7-day" : "monthly";
  const resetText = resetsLabel(w.resets_at, now);
  const tip = w.resets_at
    ? `Resets ${formatFullTime(w.resets_at)} (amber at ${snap.warning_at}%, red at ${snap.critical_at}%)`
    : `Window starts on first request (amber at ${snap.warning_at}%, red at ${snap.critical_at}%)`;

  return (
    <Tooltip content={tip}>
      <div className="min-w-0">
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <span className="inline-flex items-baseline gap-1.5">
            <span className="text-caption text-fg-muted md:hidden">{windowName}</span>
            <span className={`text-body font-semibold tabular-nums ${stale ? "text-fg-muted" : sev.text}`}>
              {Math.round(pct)}%
            </span>
          </span>
          <span className="truncate text-caption tabular-nums text-fg-muted">{resetText}</span>
        </div>
        <div
          role="progressbar"
          aria-label={`${label} ${windowName}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct)}
          className="relative h-2 overflow-hidden rounded-sm bg-line"
        >
          <div
            className={`h-full rounded-sm transition-[width] duration-300 ${stale ? "bg-fg-muted" : sev.bar}`}
            style={{ width: `${pct}%` }}
          />
          {snap.warning_at > 0 && snap.warning_at < 100 && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-raised"
              style={{ left: `${snap.warning_at}%` }}
            />
          )}
          {snap.critical_at > 0 && snap.critical_at < 100 && snap.critical_at !== snap.warning_at && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-raised"
              style={{ left: `${snap.critical_at}%` }}
            />
          )}
        </div>
      </div>
    </Tooltip>
  );
}

function MeterPair({
  g,
  snap,
  now,
  stale,
  label,
  monthly,
}: {
  g: AgentUsageGroup;
  snap: AgentsUsageSnapshot;
  now: number;
  stale: boolean;
  label: string;
  monthly: boolean;
}) {
  const w5 = g.windows.find((w) => w.window === "5h");
  const w7 = g.windows.find((w) => w.window === "7d");
  const w30 = g.windows.find((w) => w.window === "30d");
  return (
    <>
      <div className="min-w-0">
        {w5 ? <UsageMeter w={w5} snap={snap} now={now} stale={stale} label={label} /> : null}
      </div>
      <div className="min-w-0">
        {w7 ? <UsageMeter w={w7} snap={snap} now={now} stale={stale} label={label} /> : null}
      </div>
      {monthly ? (
        <div className="min-w-0">
          {w30 ? <UsageMeter w={w30} snap={snap} now={now} stale={stale} label={label} /> : null}
        </div>
      ) : null}
    </>
  );
}

function ScopedNote({ g }: { g: AgentUsageGroup }) {
  if (!g.scoped?.length) return null;
  return (
    <div className="mt-1 space-y-0.5">
      {g.scoped.map((s) => (
        <div key={s.label} className="text-caption text-fg-muted">
          7-day {s.label} only: <span className="font-medium tabular-nums text-fg">{Math.round(s.used_percent)}%</span>
        </div>
      ))}
    </div>
  );
}

function AgentMeta({ a, now }: { a: AgentUsage; now: number }) {
  const stale = !!a.error;
  const note = stale && a.fetched_at ? `as of ${ago(a.fetched_at, now)}` : a.source === "statusline" ? "statusline" : null;
  if (!note) return null;
  return <span className="text-caption text-fg-muted">{note}</span>;
}

function AgentError({ error }: { error: string }) {
  return (
    <div className="mt-1 flex items-start gap-1.5 text-caption text-warning">
      <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0">Unavailable: {error}</span>
    </div>
  );
}

function pctOf(spend: number, cap: number): number {
  if (cap <= 0) return spend > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (spend / cap) * 100));
}

/** One labelled bar for the front-door rows (Token Harbor allowances, OpenRouter caps). */
function QuotaMeter({
  pct,
  value,
  note,
  label,
  snap,
}: {
  pct: number;
  value: string;
  note: string;
  label: string;
  snap: AgentsUsageSnapshot;
}) {
  const sev = severity(pct, snap, false);
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="inline-flex items-baseline gap-1.5">
          <span className="text-caption text-fg-muted md:hidden">{label}</span>
          <span className={`text-body font-semibold tabular-nums ${sev.text}`}>{value}</span>
        </span>
        <span className="truncate text-caption tabular-nums text-fg-muted">{note}</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="relative h-2 overflow-hidden rounded-sm bg-line"
      >
        <div className={`h-full rounded-sm transition-[width] duration-300 ${sev.bar}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function FrontdoorSection({
  h,
  snap,
  now,
  monthly,
}: {
  h: HermesStatus;
  snap: AgentsUsageSnapshot;
  now: number;
  monthly: boolean;
}) {
  const th = h.tokenharbor;
  const openrouter = h.providers.find((p) => p.provider === "openrouter");
  const showTh = !!th?.configured;
  const showOr = !!openrouter?.configured;
  if (!showTh && !showOr) return null;

  const rowGrid = monthly ? ROW_GRID_MONTHLY : ROW_GRID;
  const usd = (n: number) => `$${n.toFixed(2)}`;
  return (
    <div aria-label="Front-door allowances" className="divide-y divide-line">
      {showTh && (
        <div className="py-3 last:pb-0">
          <div className={rowGrid}>
            <div className="min-w-0 sm:col-span-2 md:col-span-1">
              <span className="text-body font-semibold text-fg">Token Harbor</span>
              {th.plan_name && <span className="ml-2 text-caption text-fg-muted">{th.plan_name}</span>}
            </div>
            <QuotaMeter
              snap={snap}
              label="Token Harbor free allowance"
              pct={Math.min(100, Math.max(0, th.free_used_pct ?? 0))}
              value={th.free_disabled ? "disabled" : `${Math.round(th.free_used_pct ?? 0)}% free`}
              note={th.free_exhausted ? `exhausted, ${resetsLabel(th.reset_at, now)}` : resetsLabel(th.reset_at, now)}
            />
            <QuotaMeter
              snap={snap}
              label={`Token Harbor ${th.plan_name ?? "plan"} Pass`}
              pct={th.plan_exhausted ? 100 : Math.min(100, Math.max(0, th.plan_used_pct ?? 0))}
              value={th.plan_name ? `${Math.round(th.plan_exhausted ? 100 : (th.plan_used_pct ?? 0))}% Pass` : "no plan"}
              note={th.plan_exhausted ? `exhausted, ${resetsLabel(th.reset_at, now)}` : resetsLabel(th.reset_at, now)}
            />
          </div>
        </div>
      )}
      {showOr && (
        <div className="py-3 last:pb-0">
          <div className={rowGrid}>
            <div className="min-w-0 sm:col-span-2 md:col-span-1">
              <span className="text-body font-semibold text-fg">OpenRouter</span>
              <span className="ml-2 text-caption text-fg-muted">paid cap</span>
            </div>
            <QuotaMeter
              snap={snap}
              label="OpenRouter month spend"
              pct={pctOf(h.monthly_spend_usd, h.monthly_budget_usd)}
              value={`month ${usd(h.monthly_spend_usd)} / ${usd(h.monthly_budget_usd)}`}
              note={h.monthly_spend_usd >= h.monthly_budget_usd ? "cap reached" : ""}
            />
            <QuotaMeter
              snap={snap}
              label="OpenRouter day spend"
              pct={pctOf(h.daily_spend_usd, h.daily_budget_usd)}
              value={`day ${usd(h.daily_spend_usd)} / ${usd(h.daily_budget_usd)}`}
              note={h.daily_spend_usd >= h.daily_budget_usd ? "cap reached" : ""}
            />
          </div>
        </div>
      )}
    </div>
  );
}

const ROW_GRID = "grid gap-3 sm:grid-cols-2 md:grid-cols-[minmax(160px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-x-6";
const ROW_GRID_MONTHLY = "grid gap-3 sm:grid-cols-2 md:grid-cols-[minmax(160px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-x-6";
const HEADER_GRID = "hidden border-b border-line pb-1.5 text-caption font-medium text-fg-muted md:grid md:grid-cols-[minmax(160px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)] md:gap-x-6";
const HEADER_GRID_MONTHLY = "hidden border-b border-line pb-1.5 text-caption font-medium text-fg-muted md:grid md:grid-cols-[minmax(160px,0.9fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:gap-x-6";

function AgentSection({
  a,
  snap,
  now,
  monthly,
}: {
  a: AgentUsage;
  snap: AgentsUsageSnapshot;
  now: number;
  monthly: boolean;
}) {
  const stale = !!a.error;
  const rowGrid = monthly ? ROW_GRID_MONTHLY : ROW_GRID;

  if (a.groups.length === 0) {
    return (
      <div className="py-3 first:pt-2.5 last:pb-0">
        <div className="flex items-baseline gap-2">
          <span className="text-body font-semibold text-fg">{a.label}</span>
          <AgentMeta a={a} now={now} />
        </div>
        {a.error && <AgentError error={a.error} />}
      </div>
    );
  }

  if (a.groups.length === 1) {
    const g = a.groups[0];
    return (
      <div className="py-3 first:pt-2.5 last:pb-0">
        <div className={rowGrid}>
          <div className="min-w-0 sm:col-span-2 md:col-span-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-body font-semibold text-fg">{a.label}</span>
              <AgentMeta a={a} now={now} />
            </div>
            {a.error && <AgentError error={a.error} />}
            <ScopedNote g={g} />
          </div>
          <MeterPair g={g} snap={snap} now={now} stale={stale} label={a.label} monthly={monthly} />
        </div>
      </div>
    );
  }

  return (
    <div className="py-3 first:pt-2.5 last:pb-0">
      <div className="mb-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-body font-semibold text-fg">{a.label}</span>
          <AgentMeta a={a} now={now} />
        </div>
        {a.error && <AgentError error={a.error} />}
      </div>
      <div className="space-y-3">
        {a.groups.map((g) => (
          <div key={g.name} className={rowGrid}>
            <div className="min-w-0 border-l-2 border-line pl-2.5 sm:col-span-2 md:col-span-1">
              <div className="text-body text-fg">{g.name}</div>
              <ScopedNote g={g} />
            </div>
            <MeterPair g={g} snap={snap} now={now} stale={stale} label={g.name} monthly={monthly} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Claude / Antigravity / OpenCode Go plan usage — 5-hour and 7-day limits (plus monthly for Go), polled from the daemon's cache. */
export function AgentUsageCard() {
  const [snap, setSnap] = useState<AgentsUsageSnapshot | null>(null);
  const [hermes, setHermes] = useState<HermesStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async (refresh = false) => {
    if (refresh) setBusy(true);
    try {
      const [next, h] = await Promise.all([
        api.agentsUsage(refresh),
        // Front-door allowances are optional; a failure must not hide the agent limits.
        Promise.resolve(api.hermesStatus?.()).catch(() => null),
      ]);
      setSnap(next);
      setHermes(h ?? null);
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

  const monthly = !!snap?.agents.some((a) => a.groups.some((g) => g.windows.some((w) => w.window === "30d")));

  return (
    <section aria-label="Agent plan usage" className="rounded-xl border border-line bg-raised p-3.5 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-body font-semibold text-fg">
          <Gauge className="h-4 w-4 text-accent" aria-hidden />
          Agent plan usage
        </h2>
        <span className="inline-flex items-center gap-1.5">
          {snap && <span className="text-caption text-fg-muted">Updated {ago(snap.checked_at, now)}</span>}
          <IconButton label="Refresh agent usage" onClick={() => void load(true)} disabled={busy}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
        </span>
      </div>

      {err && !snap && <div className="mt-2.5 text-caption text-danger">Could not load usage: {err}</div>}
      {!snap && !err && <div className="mt-2.5 text-caption text-fg-muted">Checking limits…</div>}

      {snap && (
        <div className="mt-2.5">
          <div className={monthly ? HEADER_GRID_MONTHLY : HEADER_GRID}>
            <span aria-hidden />
            <span>5-hour limit</span>
            <span>7-day limit</span>
            {monthly && <span>Monthly limit</span>}
          </div>
          <div className="divide-y divide-line">
            {snap.agents.map((a) => (
              <AgentSection key={a.agent} a={a} snap={snap} now={now} monthly={monthly} />
            ))}
            {hermes && <FrontdoorSection h={hermes} snap={snap} now={now} monthly={monthly} />}
          </div>
        </div>
      )}
    </section>
  );
}
