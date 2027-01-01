// @ui-tokens
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Link2Off, Loader2, ShieldCheck, Terminal as TerminalIcon, Trash2 } from "lucide-react";
import { api } from "../api";
import { useConfirm } from "../lib/confirm";
import { issueLabel } from "../lib/coordinatorActions";
import { formatTime } from "../lib/format";
import { IconButton } from "./ui/IconButton";
import { Time } from "./ui/Time";
import type { CoordinatorIssue, CoordinatorProxyView, CoordinatorRunSummary, ProxyAttachment, ProxyDecision, ProxyOutcome } from "../types";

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

/**
 * Issues (as `issueLabel`) whose latest proxy decision is "hold". Decisions are newest first. On a product run
 * two repos can share a number: the repo in the decision tells them apart, and without one it counts for both.
 */
export function heldIssues(
  view: CoordinatorProxyView | null | undefined,
  issues: Pick<CoordinatorIssue, "tag" | "repo" | "number">[],
): Set<string> {
  const held = new Set<string>();
  const seen = new Set<string>();
  for (const d of view?.decisions ?? []) {
    const n = issueNumberOf(d.issue);
    if (!n) continue;
    const same = issues.filter((i) => String(i.number) === n);
    const repo = d.issue?.split("#")[0].trim().toLowerCase();
    const named = repo ? same.filter((i) => [i.tag, i.repo, i.repo?.split("/").pop()].some((r) => r?.toLowerCase() === repo)) : [];
    for (const i of named.length ? named : same) {
      const key = issueLabel(i);
      if (seen.has(key)) continue;
      seen.add(key);
      if (d.decision === "hold") held.add(key);
    }
  }
  return held;
}

function shortId(id: string) {
  return id.length > 8 ? id.slice(0, 8) : id;
}

const STATUS_TONE: Record<ProxyAttachment["status"], string> = {
  attached: "border-success/30 bg-success/10 text-success",
  detached: "border-line bg-raised/80 text-fg",
  lost: "border-danger/30 bg-danger/10 text-danger",
};

function Flag({ tone, children, title }: { tone: "rose" | "fuchsia"; children: string; title?: string }) {
  const c =
    tone === "rose"
      ? "border-danger/30 bg-danger/10 text-danger"
      : "border-accent/30 bg-accent/10 text-accent";
  return (
    <span title={title} className={`rounded-full border px-1.5 py-0.5 text-caption font-medium ${c}`}>
      {children}
    </span>
  );
}

/** What the Decision column says when Workbench, not the proxy, settled the question. */
const OUTCOME_TEXT: Partial<Record<ProxyOutcome, string>> = {
  asking: "Deciding…",
  held: "Held for you",
  timed_out: "Held for you: proxy timed out",
  failed: "Held for you: not delivered",
  owner: "Answered by you",
  detached: "Proxy ended first",
};
const BACK_TO_OWNER: ReadonlySet<ProxyOutcome> = new Set(["held", "timed_out", "failed"]);

function decisionInfo(d: ProxyDecision) {
  const hold = d.outcome ? BACK_TO_OWNER.has(d.outcome) : d.decision === "hold";
  const decision = (d.outcome && OUTCOME_TEXT[d.outcome]) || (hold ? "hold for owner" : d.decision);
  const againstRec = !!d.asker_rec && d.decision !== "hold" && d.decision !== d.asker_rec;
  const opusOverride = !!d.opus && d.opus !== d.jev_choice;
  const flags = (
    <>
      {againstRec && <Flag tone="rose" title={`Asker recommended ${d.asker_rec}`}>against rec</Flag>}
      {opusOverride && <Flag tone="fuchsia" title={`jev chose ${d.jev_choice ?? "nothing"}`}>Opus override</Flag>}
    </>
  );
  return { hold, decision, flags };
}

/** One decision as a block, for the narrow popup: the answer first, then what it answered and why. */
function DecisionItem({ d }: { d: ProxyDecision }) {
  const { hold, decision, flags } = decisionInfo(d);
  const checks = [
    d.jev_choice && `jev: ${d.jev_choice}${d.jev_p != null ? ` (${Math.round(d.jev_p * 100)}%)` : ""}`,
    d.opus && `Opus: ${d.opus}`,
    d.asker_rec && `Recommended: ${d.asker_rec}`,
  ].filter(Boolean);
  return (
    <li className={`space-y-1 px-3 py-2.5 text-caption ${hold ? "bg-warning/10" : ""}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`font-semibold ${hold ? "text-warning" : "text-fg"}`}>{decision}</span>
        {flags}
        <span className="ml-auto text-fg-muted">
          <Time value={d.received_at} />
        </span>
      </div>
      <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-fg">{d.question}</div>
      {d.why && <div className="break-words text-fg-muted">{d.why}</div>}
      {checks.length > 0 && <div className="break-words text-fg-muted">{checks.join(" · ")}</div>}
    </li>
  );
}

function DecisionRow({ d, label }: { d: ProxyDecision; label: string }) {
  const { hold, decision, flags } = decisionInfo(d);
  return (
    <tr className={`align-top ${hold ? "bg-warning/10" : ""}`}>
      <td className="whitespace-nowrap px-2 py-1.5 text-fg-muted">
        <Time value={d.received_at} />
        <div className="font-mono text-caption text-fg-muted">{label}</div>
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-fg">
        {d.issue ?? "-"}
        {d.pr ? <div className="text-caption text-fg-muted">PR {d.pr}</div> : null}
      </td>
      <td className="max-w-[20rem] px-2 py-1.5 text-fg">
        <div className="whitespace-pre-wrap break-words">{d.question}</div>
        {d.asker_rec && <div className="mt-0.5 text-caption text-fg-muted">asker rec: {d.asker_rec}</div>}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-caption text-fg-muted">
        {d.jev_choice ?? "-"}
        {d.jev_p != null ? ` · ${Math.round(d.jev_p * 100)}%` : ""}
        {d.opus ? <div>opus: {d.opus}</div> : null}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className={`font-semibold ${hold ? "text-warning" : "text-fg"}`}>
            {decision}
          </span>
          {flags}
        </div>
        {d.why && <div className="mt-0.5 break-words text-caption text-fg-muted">{d.why}</div>}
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
  const { data: view, error, isLoading } = useCoordinatorProxy(run);
  return (
    <ProxyPanel
      view={view}
      loadError={error}
      isLoading={isLoading}
      queryKey={proxyQueryKey(run)}
      target={`Run ${run.id}`}
      asker="coordinator"
      detachLabel="Disconnect"
      onAttach={() => api.attachCoordinatorProxy(run.repo_dir, run.id)}
      onDetach={() => api.detachCoordinatorProxy(run.repo_dir, run.id)}
      onDelete={(id) => api.deleteCoordinatorProxy(id)}
      onOpenPty={onOpenPty}
    />
  );
}

/** Confirmation shown before any proxy is attached: it starts a session that acts for the owner. */
export function attachProxyConfirm(target: string, asker: string, onConfirm: () => Promise<unknown>) {
  return {
    title: "Attach proxy owner",
    target,
    body: `Starts a proxy-owner Claude session that answers this ${asker}'s owner questions for you.`,
    confirmLabel: "Attach",
    focusCancel: true,
    onConfirm,
  };
}

export function ProxyPanel({
  view,
  loadError,
  isLoading,
  queryKey,
  target,
  asker,
  detachLabel,
  layout = "table",
  onAttach,
  onDetach,
  onDelete,
  onOpenPty,
}: {
  view?: CoordinatorProxyView;
  loadError: unknown;
  isLoading: boolean;
  queryKey: readonly unknown[];
  target: string;
  /** Who asks the questions: "coordinator" or "run". */
  asker: string;
  detachLabel: string;
  layout?: "table" | "list";
  onAttach: () => Promise<unknown>;
  onDetach: () => Promise<unknown>;
  onDelete: (proxyId: string) => Promise<unknown>;
  onOpenPty?: (ptyId: string) => void;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const invalidate = () => qc.invalidateQueries({ queryKey });

  const attach = useMutation({
    mutationFn: onAttach,
    onSettled: invalidate,
  });
  const detach = useMutation({
    mutationFn: onDetach,
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: onDelete,
    onSettled: invalidate,
  });
  const askDisconnect = () =>
    confirm({
      title: detachLabel === "Disconnect" ? "Disconnect proxy owner" : detachLabel,
      target,
      body: `The proxy session is detached and its terminal is closed. The ${asker}'s owner questions wait for you again.`,
      confirmLabel: detachLabel,
      danger: true,
      onConfirm: () => detach.mutateAsync(),
    });
  // FR-8: Attach starts a Claude session on the owner's behalf; its permission mode is not known
  // to the UI, so it is always confirmed rather than one click away.
  const askAttach = () => confirm(attachProxyConfirm(target, asker, () => attach.mutateAsync()));
  const askDelete = (a: ProxyAttachment) =>
    confirm({
      title: "Delete proxy attachment",
      target: shortId(a.id),
      body: "The attachment and its decision log are deleted.",
      confirmLabel: "Delete",
      danger: true,
      onConfirm: () => remove.mutateAsync(a.id),
    });

  const labels = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of view?.attachments ?? []) m.set(a.id, `${shortId(a.id)} · ${formatTime(a.attached_at)}`);
    return m;
  }, [view?.attachments]);

  const active = view?.active ?? null;
  const past = (view?.attachments ?? []).filter((a) => a.status !== "attached");
  const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const errors = [
    loadError && `Could not load proxy state: ${errMsg(loadError)}`,
    attach.error && `Attach failed: ${errMsg(attach.error)}`,
    detach.error && `${detachLabel} failed: ${errMsg(detach.error)}`,
    remove.error && `Delete failed: ${errMsg(remove.error)}`,
  ].filter(Boolean) as string[];

  const btn =
    "control inline-flex items-center gap-1 rounded-md border px-2.5 text-caption font-medium disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="rounded-xl border border-line bg-surface/60 p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-warning" />
        <span className="text-caption font-semibold text-fg">Proxy owner</span>
        <span className="basis-full text-caption text-fg-muted">
          A Claude session that answers the {asker}'s owner questions for you.
        </span>
        {isLoading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-muted" />
        ) : active ? (
          <>
            <span className={`rounded-full border px-2 py-0.5 text-caption font-medium ${STATUS_TONE.attached}`}>attached</span>
            <span className="text-caption text-fg-muted">
              terminal <span className="font-mono text-fg">{active.pty_id ?? "-"}</span> · since{" "}
              <Time value={active.attached_at} />
            </span>
          </>
        ) : (
          <span className="text-caption text-fg-muted">
            {past[0] ? (
              <>
                {past[0].status} <Time value={past[0].detached_at} />
              </>
            ) : (
              "not attached"
            )}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {active?.pty_id && onOpenPty && (
            <button
              onClick={() => onOpenPty(active.pty_id!)}
              className={`${btn} border-line bg-surface text-fg hover:bg-line`}
            >
              <TerminalIcon className="h-3 w-3" /> Open proxy terminal
            </button>
          )}
          {active ? (
            <button
              onClick={() => void askDisconnect()}
              disabled={detach.isPending}
              className={`${btn} border-danger/30 bg-danger/10 text-danger hover:bg-danger/20`}
            >
              {detach.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Link2Off className="h-3 w-3" />} {detachLabel}
            </button>
          ) : (
            <button
              onClick={() => void askAttach()}
              disabled={!view?.eligible || attach.isPending}
              title={!view?.eligible ? (view?.ineligible_reason ?? "Not eligible") : "Attach a proxy owner session"}
              className={`${btn} border-accent/40 bg-accent/15 text-accent hover:bg-accent/25`}
            >
              {attach.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Link2 className="h-3 w-3" />} Attach
            </button>
          )}
        </div>
      </div>

      {errors.map((m) => (
        <div key={m} className="whitespace-pre-wrap rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-caption text-danger">
          {m}
        </div>
      ))}
      {view && !view.eligible && !active && view.ineligible_reason && (
        <div className="text-caption text-fg-muted">{view.ineligible_reason}</div>
      )}
      {view && view.skipped_lines > 0 && (
        <div className="text-caption text-warning/80">{view.skipped_lines} unreadable log line(s) skipped.</div>
      )}

      {view && view.decisions.length > 0 && layout === "list" && (
        <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line bg-surface/60">
          {view.decisions.map((d) => (
            <DecisionItem key={`${d.proxy_id}/${d.id}`} d={d} />
          ))}
        </ul>
      )}
      {view && view.decisions.length > 0 && layout === "table" && (
        <div className="max-h-96 overflow-auto rounded-lg border border-line bg-surface/60">
          <table className="w-full text-left text-caption">
            <thead className="sticky top-0 bg-surface text-caption text-fg-muted">
              <tr>
                <th className="px-2 py-1 font-medium">When / attachment</th>
                <th className="px-2 py-1 font-medium">Issue</th>
                <th className="px-2 py-1 font-medium">Question</th>
                <th className="px-2 py-1 font-medium">jev / Opus</th>
                <th className="px-2 py-1 font-medium">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {view.decisions.map((d) => (
                <DecisionRow key={`${d.proxy_id}/${d.id}`} d={d} label={labels.get(d.proxy_id) ?? shortId(d.proxy_id)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view && view.decisions.length === 0 && !isLoading && (
        <div className="text-caption text-fg-muted">No proxy decisions yet.</div>
      )}

      {past.length > 0 && (
        <div className="space-y-1">
          <div className="text-caption font-semibold text-fg-muted">Previous attachments</div>
          <div className="divide-y divide-line/60 rounded-lg border border-line bg-surface/60">
            {past.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-caption">
                <span className={`rounded-full border px-1.5 py-0.5 text-caption font-medium ${STATUS_TONE[a.status]}`}>{a.status}</span>
                <span className="font-mono text-fg">{shortId(a.id)}</span>
                <span className="text-fg-muted">
                  <Time value={a.attached_at} />
                  {a.detached_at && (
                    <>
                      {" → "}
                      <Time value={a.detached_at} />
                    </>
                  )}
                  {a.detach_reason ? ` · ${a.detach_reason}` : ""}
                </span>
                <IconButton
                  label={`Delete attachment ${shortId(a.id)}`}
                  tone="danger"
                  onClick={() => void askDelete(a)}
                  disabled={remove.isPending}
                  className="ml-auto"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
