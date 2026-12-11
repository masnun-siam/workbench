import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Link2Off, Loader2, ShieldCheck, Terminal as TerminalIcon, Trash2 } from "lucide-react";
import { api } from "../api";
import type { CoordinatorProxyView, CoordinatorRunSummary, ProxyAttachment, ProxyDecision } from "../types";

export function proxyQueryKey(run: Pick<CoordinatorRunSummary, "repo_dir" | "id">) {
  return ["coordinator-proxy", run.repo_dir, run.id] as const;
}

/** Proxy view of a run, polled every 5 s while the page is visible (the monitor only mounts on its tab). */
export function useCoordinatorProxy(run: Pick<CoordinatorRunSummary, "repo_dir" | "id">) {
  return useQuery({
    queryKey: proxyQueryKey(run),
    queryFn: () => api.coordinatorProxy(run.repo_dir, run.id),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });
}

/** "123", "#123" and "repo#123" all reduce to "123". */
export function issueNumberOf(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const m = ref.trim().match(/(\d+)\s*$/);
  return m ? m[1] : null;
}

/** Issue numbers whose latest proxy decision is "hold". Decisions are newest first. */
export function heldIssueNumbers(view?: CoordinatorProxyView | null): Set<string> {
  const held = new Set<string>();
  const seen = new Set<string>();
  for (const d of view?.decisions ?? []) {
    const n = issueNumberOf(d.issue);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    if (d.decision === "hold") held.add(n);
  }
  return held;
}

function shortId(id: string) {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function ago(iso?: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)}d ${h % 24}h ago`;
}

function fmtWhen(iso?: string | null) {
  if (!iso) return "-";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

const STATUS_TONE: Record<ProxyAttachment["status"], string> = {
  attached: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  detached: "border-zinc-700 bg-zinc-800/80 text-zinc-300",
  lost: "border-rose-500/30 bg-rose-500/10 text-rose-300",
};

function Flag({ tone, children, title }: { tone: "rose" | "fuchsia"; children: string; title?: string }) {
  const c =
    tone === "rose"
      ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
      : "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-300";
  return (
    <span title={title} className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${c}`}>
      {children}
    </span>
  );
}

function DecisionRow({ d, label }: { d: ProxyDecision; label: string }) {
  const hold = d.decision === "hold";
  const againstRec = !!d.asker_rec && d.decision !== "hold" && d.decision !== d.asker_rec;
  const opusOverride = !!d.opus && d.opus !== d.jev_choice;
  return (
    <tr className={`align-top ${hold ? "bg-amber-500/10" : ""}`}>
      <td className="whitespace-nowrap px-2 py-1.5 text-zinc-500" title={fmtWhen(d.received_at)}>
        {ago(d.received_at) || fmtWhen(d.received_at)}
        <div className="font-mono text-[10px] text-zinc-600">{label}</div>
      </td>
      <td className="px-2 py-1.5 font-mono text-zinc-300">
        {d.issue ?? "-"}
        {d.pr ? <div className="text-[10px] text-zinc-500">PR {d.pr}</div> : null}
      </td>
      <td className="max-w-[20rem] px-2 py-1.5 text-zinc-300">
        <div className="break-words">{d.question}</div>
        {d.asker_rec && <div className="mt-0.5 text-[10px] text-zinc-500">asker rec: {d.asker_rec}</div>}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[10px] text-zinc-400">
        {d.jev_choice ?? "-"}
        {d.jev_p != null ? ` · ${Math.round(d.jev_p * 100)}%` : ""}
        {d.opus ? <div>opus: {d.opus}</div> : null}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className={`font-semibold ${hold ? "text-amber-300" : "text-zinc-100"}`}>
            {hold ? "hold for owner" : d.decision}
          </span>
          {againstRec && <Flag tone="rose" title={`Asker recommended ${d.asker_rec}`}>against rec</Flag>}
          {opusOverride && <Flag tone="fuchsia" title={`jev chose ${d.jev_choice ?? "nothing"}`}>Opus override</Flag>}
        </div>
        {d.why && <div className="mt-0.5 break-words text-[10px] text-zinc-500">{d.why}</div>}
      </td>
    </tr>
  );
}

export function CoordinatorProxyPanel({
  run,
  onOpenPty,
}: {
  run: CoordinatorRunSummary;
  onOpenPty?: (ptyId: string) => void;
}) {
  const qc = useQueryClient();
  const { data: view, error: loadError, isLoading } = useCoordinatorProxy(run);
  const invalidate = () => qc.invalidateQueries({ queryKey: proxyQueryKey(run) });

  const attach = useMutation({
    mutationFn: () => api.attachCoordinatorProxy(run.repo_dir, run.id),
    onSettled: invalidate,
  });
  const detach = useMutation({
    mutationFn: () => api.detachCoordinatorProxy(run.repo_dir, run.id),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteCoordinatorProxy(id),
    onSettled: invalidate,
  });

  const labels = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of view?.attachments ?? []) m.set(a.id, `${shortId(a.id)} · ${fmtWhen(a.attached_at)}`);
    return m;
  }, [view?.attachments]);

  const active = view?.active ?? null;
  const past = (view?.attachments ?? []).filter((a) => a.status !== "attached");
  const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const errors = [
    loadError && `Could not load proxy state: ${errMsg(loadError)}`,
    attach.error && `Attach failed: ${errMsg(attach.error)}`,
    detach.error && `Disconnect failed: ${errMsg(detach.error)}`,
    remove.error && `Delete failed: ${errMsg(remove.error)}`,
  ].filter(Boolean) as string[];

  const btn =
    "inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-amber-300" />
        <span className="text-xs font-semibold text-zinc-100">Proxy owner</span>
        {isLoading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500" />
        ) : active ? (
          <>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${STATUS_TONE.attached}`}>attached</span>
            <span className="text-[11px] text-zinc-400">
              terminal <span className="font-mono text-zinc-300">{active.pty_id ?? "-"}</span> · since{" "}
              {fmtWhen(active.attached_at)} ({ago(active.attached_at)})
            </span>
          </>
        ) : (
          <span className="text-[11px] text-zinc-500">
            {past[0] ? `${past[0].status} ${ago(past[0].detached_at)}`.trim() : "not attached"}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {active?.pty_id && onOpenPty && (
            <button
              onClick={() => onOpenPty(active.pty_id!)}
              className={`${btn} border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800`}
            >
              <TerminalIcon className="h-3 w-3" /> Open proxy terminal
            </button>
          )}
          {active ? (
            <button
              onClick={() => detach.mutate()}
              disabled={detach.isPending}
              className={`${btn} border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20`}
            >
              {detach.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Link2Off className="h-3 w-3" />} Disconnect
            </button>
          ) : (
            <button
              onClick={() => attach.mutate()}
              disabled={!view?.eligible || attach.isPending}
              title={!view?.eligible ? (view?.ineligible_reason ?? "Not eligible") : "Attach a proxy owner session"}
              className={`${btn} border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25`}
            >
              {attach.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Link2 className="h-3 w-3" />} Attach
            </button>
          )}
        </div>
      </div>

      {errors.map((m) => (
        <div key={m} className="whitespace-pre-wrap rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          {m}
        </div>
      ))}
      {view && !view.eligible && !active && view.ineligible_reason && (
        <div className="text-[11px] text-zinc-500">{view.ineligible_reason}</div>
      )}
      {view && view.skipped_lines > 0 && (
        <div className="text-[11px] text-amber-300/80">{view.skipped_lines} unreadable log line(s) skipped.</div>
      )}

      {view && view.decisions.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950/60">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 bg-zinc-900 text-[10px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-2 py-1 font-medium">When / attachment</th>
                <th className="px-2 py-1 font-medium">Issue</th>
                <th className="px-2 py-1 font-medium">Question</th>
                <th className="px-2 py-1 font-medium">jev / Opus</th>
                <th className="px-2 py-1 font-medium">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {view.decisions.map((d) => (
                <DecisionRow key={`${d.proxy_id}/${d.id}`} d={d} label={labels.get(d.proxy_id) ?? shortId(d.proxy_id)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view && view.decisions.length === 0 && !isLoading && (
        <div className="text-[11px] text-zinc-600">No proxy decisions yet.</div>
      )}

      {past.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Previous attachments</div>
          <div className="divide-y divide-zinc-800/60 rounded-lg border border-zinc-800 bg-zinc-950/60">
            {past.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[11px]">
                <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_TONE[a.status]}`}>{a.status}</span>
                <span className="font-mono text-zinc-300">{shortId(a.id)}</span>
                <span className="text-zinc-500">
                  {fmtWhen(a.attached_at)}
                  {a.detached_at ? ` → ${fmtWhen(a.detached_at)}` : ""}
                  {a.detach_reason ? ` · ${a.detach_reason}` : ""}
                </span>
                <button
                  onClick={() => {
                    if (window.confirm(`Delete proxy attachment ${shortId(a.id)} and its decision log?`)) remove.mutate(a.id);
                  }}
                  disabled={remove.isPending}
                  title="Delete attachment"
                  className="ml-auto rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
