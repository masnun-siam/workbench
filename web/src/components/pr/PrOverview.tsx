import { useMemo, useState, type ReactElement } from "react";
import { VoiceTextarea } from "../DictationControls";
import {
  AlertCircle,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  ExternalLink,
  GitBranch,
  GitMerge,
  Link2,
  MessageSquare,
  RotateCcw,
  Send,
  XCircle,
} from "lucide-react";
import { api } from "../../api";
import type { CommentKind, PrCheck, PrDetailResponse } from "../../types";
import { MarkdownContent } from "../MarkdownContent";
import { MergeDialog, type MergeMethod } from "./MergeDialog";
import {
  checkName,
  checkState,
  checkUrl,
  KIND_CHIP,
  KIND_MIN_CONFIDENCE,
  reviewDecisionLabel,
  summarizeChecks,
  timeAgo,
  type CheckState,
} from "./prUtils";

interface Props {
  projectId: string;
  prDetail: PrDetailResponse;
  onChanged: () => Promise<void> | void;
  onNotify: (kind: "success" | "error", text: string) => void;
  /** jev comment kinds keyed by conversation item key (advisory) */
  commentKinds?: Record<string, CommentKind>;
  blockingCount?: number;
}

const CHECK_ICON: Record<CheckState, ReactElement> = {
  pass: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
  fail: <XCircle className="h-3.5 w-3.5 text-rose-400" />,
  pending: <CircleDashed className="h-3.5 w-3.5 animate-spin text-amber-400" />,
  skipped: <CircleSlash className="h-3.5 w-3.5 text-zinc-500" />,
  neutral: <CircleSlash className="h-3.5 w-3.5 text-zinc-500" />,
};

const STATE_ORDER: Record<CheckState, number> = { fail: 0, pending: 1, pass: 2, neutral: 3, skipped: 4 };

const MERGE_STATE_TEXT: Record<string, string> = {
  CLEAN: "Ready to merge",
  BLOCKED: "Blocked by branch rules (approvals or required checks)",
  BEHIND: "Branch is behind the base branch",
  DIRTY: "Has merge conflicts",
  UNSTABLE: "Mergeable, but some checks are failing",
  HAS_HOOKS: "Mergeable (pre-receive hooks will run)",
  DRAFT: "Draft: mark it ready before merging",
  UNKNOWN: "GitHub is still computing mergeability",
};

export function PrOverview({ projectId, prDetail, onChanged, onNotify, commentKinds, blockingCount = 0 }: Props) {
  const d = prDetail.detail;
  const repo = prDetail.github_repo;
  const [busy, setBusy] = useState<string | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [comment, setComment] = useState("");

  const checks = useMemo(
    () => [...(d.statusCheckRollup || [])].sort((a, b) => STATE_ORDER[checkState(a)] - STATE_ORDER[checkState(b)]),
    [d.statusCheckRollup]
  );
  const sum = summarizeChecks(checks);
  const isOpen = d.state === "OPEN";
  const decision = reviewDecisionLabel(d.reviewDecision);
  const conflict = d.mergeable === "CONFLICTING" || d.mergeStateStatus === "DIRTY";

  const mergeWarnings = useMemo(() => {
    const w: string[] = [];
    if (d.isDraft) w.push("This PR is a draft.");
    if (conflict) w.push("GitHub reports merge conflicts.");
    if (sum.fail) w.push(`${sum.fail} check${sum.fail === 1 ? " is" : "s are"} failing.`);
    if (sum.pending) w.push(`${sum.pending} check${sum.pending === 1 ? " is" : "s are"} still running.`);
    if (d.reviewDecision && d.reviewDecision !== "APPROVED") w.push(`Review status: ${decision?.text || d.reviewDecision}.`);
    if (d.mergeStateStatus === "BEHIND") w.push("Branch is behind the base branch.");
    return w;
  }, [d, conflict, sum.fail, sum.pending, decision]);

  const run = async (key: string, fn: () => Promise<unknown>, ok: string | ((r: unknown) => string)) => {
    setBusy(key);
    try {
      const r = await fn();
      onNotify("success", typeof ok === "string" ? ok : ok(r));
      await onChanged();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : `${key} failed`);
    } finally {
      setBusy(null);
    }
  };

  const doMerge = async (method: MergeMethod, deleteBranch: boolean) => {
    const res = await api.mergePr(projectId, d.number, {
      repo,
      method,
      expected_head_sha: d.headRefOid,
      delete_branch: deleteBranch,
    });
    setMergeOpen(false);
    onNotify(
      "success",
      `Merged #${d.number} into ${d.baseRefName}.` +
        (deleteBranch ? (res.branch_deleted ? ` Branch ${d.headRefName} deleted.` : ` Branch not deleted: ${res.branch_error}`) : "")
    );
    await onChanged();
  };

  const linked = d.closingIssuesReferences || [];
  const timeline = useMemo(() => {
    type Item = { key: string; who: string; at: string; kind: "review" | "comment"; state?: string; body: string; url?: string };
    const items: Item[] = [];
    (d.reviews || []).forEach((r, i) => {
      if (!r.body?.trim() && r.state === "COMMENTED") return; // inline-only review: shown on Files
      items.push({ key: `r${r.id || i}`, who: r.author?.login || "reviewer", at: r.submittedAt || "", kind: "review", state: r.state, body: r.body || "" });
    });
    (d.comments || []).forEach((c, i) =>
      items.push({ key: `c${c.id || i}`, who: c.author?.login || "user", at: c.createdAt || "", kind: "comment", body: c.body || "", url: c.url })
    );
    return items.sort((a, b) => a.at.localeCompare(b.at));
  }, [d.reviews, d.comments]);

  const btn =
    "inline-flex min-h-10 md:min-h-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-50";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-4 p-3 sm:p-5">
        {/* Merge readiness */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <ReadinessPill d={d} conflict={conflict} />
            <span className="text-zinc-600">·</span>
            <span className="inline-flex items-center gap-1 text-zinc-300">
              {sum.total === 0 ? (
                "No checks"
              ) : (
                <>
                  {CHECK_ICON[sum.overall === "none" ? "neutral" : sum.overall]}
                  <span>
                    {sum.pass}/{sum.total} checks passed
                    {sum.fail ? <span className="text-rose-300">, {sum.fail} failed</span> : null}
                    {sum.pending ? <span className="text-amber-300">, {sum.pending} pending</span> : null}
                  </span>
                </>
              )}
            </span>
            {decision && (
              <>
                <span className="text-zinc-600">·</span>
                <span className={`rounded border px-1.5 py-0.5 text-[11px] ${decision.cls}`}>{decision.text}</span>
              </>
            )}
            {blockingCount > 0 && (
              <>
                <span className="text-zinc-600">·</span>
                <span
                  className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[11px] text-rose-300"
                  title="Comments jev classified as must-change-before-merge"
                >
                  {blockingCount} blocking
                </span>
              </>
            )}
            {(d.reviewRequests || []).length > 0 && (
              <span className="text-[11px] text-zinc-500">
                waiting on {(d.reviewRequests || []).map((r) => r.login || r.name || r.slug).join(", ")}
              </span>
            )}
          </div>

          {isOpen && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button
                onClick={() => setMergeOpen(true)}
                disabled={busy !== null}
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                <GitMerge className="h-3.5 w-3.5" /> Merge…
              </button>
              <button
                className={btn}
                disabled={busy !== null}
                onClick={() =>
                  run("ready", () => api.setPrReady(projectId, d.number, { repo, ready: d.isDraft }), d.isDraft ? "Marked ready for review." : "Converted to draft.")
                }
              >
                {d.isDraft ? "Mark ready for review" : "Convert to draft"}
              </button>
              <button
                className={btn}
                disabled={busy !== null}
                title="Merge the base branch into this PR's branch"
                onClick={() => run("update", () => api.updatePrBranch(projectId, d.number, repo), "Branch update requested.")}
              >
                <GitBranch className="h-3.5 w-3.5" /> {busy === "update" ? "Updating…" : "Update branch"}
              </button>
              <button
                className={btn}
                disabled={busy !== null || sum.fail === 0}
                title={sum.fail ? "Re-run failed jobs in every failed workflow run of the head commit" : "No failed checks"}
                onClick={() =>
                  run(
                    "rerun",
                    () => api.rerunFailedChecks(projectId, d.number, repo),
                    (r) => {
                      const res = r as { rerun: string[]; errors: string[] };
                      if (!res.rerun.length && !res.errors.length) return "No failed workflow runs to re-run (non-Actions checks can't be re-run here).";
                      return `Re-running: ${res.rerun.join(", ") || "none"}${res.errors.length ? `. Errors: ${res.errors.join("; ")}` : ""}`;
                    }
                  )
                }
              >
                <RotateCcw className="h-3.5 w-3.5" /> {busy === "rerun" ? "Re-running…" : "Re-run failed"}
              </button>
            </div>
          )}
        </section>

        {/* Description */}
        <section className="rounded-xl border border-zinc-800 p-3 sm:p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
            <span className="font-medium text-zinc-300">{d.author?.login}</span>
            <span>opened {timeAgo(d.createdAt)}</span>
            <span>·</span>
            <span>{(d.commits || []).length} commit{(d.commits || []).length === 1 ? "" : "s"}</span>
            {d.additions != null && (
              <span className="font-mono">
                <span className="text-emerald-400">+{d.additions}</span> <span className="text-rose-400">-{d.deletions}</span>
              </span>
            )}
            {(d.labels || []).map((l) => (
              <span
                key={l.name}
                className="rounded-full border px-1.5 py-0.5 text-[10px]"
                style={l.color ? { borderColor: `#${l.color}80`, color: `#${l.color}` } : undefined}
              >
                {l.name}
              </span>
            ))}
          </div>
          {linked.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
              <Link2 className="h-3.5 w-3.5 text-zinc-500" />
              <span className="text-zinc-500">Closes</span>
              {linked.map((i) => (
                <a
                  key={`${i.repository?.name}-${i.number}`}
                  href={i.url}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[11px] text-indigo-300 hover:bg-zinc-800"
                >
                  {i.repository?.name && repo.split("/")[1] !== i.repository.name ? `${i.repository.name}` : ""}#{i.number}
                </a>
              ))}
            </div>
          )}
          <div className="text-sm">
            {d.body?.trim() ? <MarkdownContent content={d.body} /> : <p className="text-xs italic text-zinc-500">No description.</p>}
          </div>
        </section>

        {/* Checks */}
        {checks.length > 0 && (
          <section className="rounded-xl border border-zinc-800">
            <h3 className="border-b border-zinc-800 px-3 sm:px-4 py-2 text-xs font-semibold text-zinc-300">Checks</h3>
            <ul className="divide-y divide-zinc-800/70">
              {checks.map((c: PrCheck, i) => {
                const st = checkState(c);
                const url = checkUrl(c);
                const dur =
                  c.startedAt && c.completedAt
                    ? Math.max(0, Math.round((new Date(c.completedAt).getTime() - new Date(c.startedAt).getTime()) / 1000))
                    : null;
                return (
                  <li key={`${checkName(c)}-${i}`} className="flex items-center gap-2 px-3 sm:px-4 py-2 text-xs">
                    {CHECK_ICON[st]}
                    <span className="min-w-0 flex-1 truncate text-zinc-200">
                      {c.workflowName && c.workflowName !== checkName(c) ? (
                        <span className="text-zinc-500">{c.workflowName} / </span>
                      ) : null}
                      {checkName(c)}
                    </span>
                    {dur != null && <span className="shrink-0 font-mono text-[10px] text-zinc-500">{dur >= 60 ? `${Math.floor(dur / 60)}m ${dur % 60}s` : `${dur}s`}</span>}
                    {url && (
                      <a href={url} target="_blank" rel="noreferrer" className="shrink-0 p-1 text-zinc-500 hover:text-zinc-200" aria-label="Open check logs">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Conversation */}
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
            <MessageSquare className="h-3.5 w-3.5" /> Conversation
          </h3>
          {timeline.length === 0 && <p className="text-xs text-zinc-500">No reviews or comments yet.</p>}
          {timeline.map((it) => (
            <div key={it.key} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-zinc-200">{it.who}</span>
                {it.kind === "review" && <ReviewStateTag state={it.state} />}
                {(() => {
                  const k = commentKinds?.[it.key];
                  if (!k || k.confidence < KIND_MIN_CONFIDENCE || !KIND_CHIP[k.kind]) return null;
                  return (
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${KIND_CHIP[k.kind]}`} title={`jev ${k.confidence.toFixed(2)}`}>
                      {k.kind}
                    </span>
                  );
                })()}
                <span className="text-[10px] text-zinc-500">{timeAgo(it.at)}</span>
              </div>
              {it.body.trim() && (
                <div className="mt-1.5 text-sm">
                  <MarkdownContent content={it.body} compact />
                </div>
              )}
            </div>
          ))}
          <div className="rounded-xl border border-zinc-800 p-2">
            <VoiceTextarea
              value={comment}
              onValueChange={setComment}
              rows={3}
              placeholder="Leave a comment on the PR (posts immediately, not part of a review)…"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
            <div className="mt-1.5 flex justify-end">
              <button
                disabled={!comment.trim() || busy !== null}
                onClick={() =>
                  run(
                    "comment",
                    async () => {
                      await api.postPrComment(projectId, d.number, { repo, body: comment.trim() });
                      setComment("");
                    },
                    "Comment posted."
                  )
                }
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" /> {busy === "comment" ? "Posting…" : "Comment"}
              </button>
            </div>
          </div>
        </section>
      </div>

      {mergeOpen && (
        <MergeDialog detail={d} repo={repo} warnings={mergeWarnings} onCancel={() => setMergeOpen(false)} onConfirm={doMerge} />
      )}
    </div>
  );
}

function ReadinessPill({ d, conflict }: { d: PrDetailResponse["detail"]; conflict: boolean }) {
  if (d.state === "MERGED")
    return <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/15 px-2 py-0.5 text-violet-300"><GitMerge className="h-3 w-3" /> Merged {timeAgo(d.mergedAt)}</span>;
  if (d.state === "CLOSED") return <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-rose-300">Closed {timeAgo(d.closedAt)}</span>;
  const text = MERGE_STATE_TEXT[d.mergeStateStatus || "UNKNOWN"] || d.mergeStateStatus;
  const good = d.mergeStateStatus === "CLEAN" || d.mergeStateStatus === "HAS_HOOKS";
  const cls = conflict
    ? "bg-rose-500/15 text-rose-300"
    : good
      ? "bg-emerald-500/15 text-emerald-300"
      : "bg-amber-500/15 text-amber-300";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${cls}`}>
      {conflict ? <AlertCircle className="h-3 w-3" /> : good ? <CheckCircle2 className="h-3 w-3" /> : <CircleDashed className="h-3 w-3" />}
      {text}
    </span>
  );
}

function ReviewStateTag({ state }: { state?: string }) {
  const map: Record<string, string> = {
    APPROVED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    CHANGES_REQUESTED: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    COMMENTED: "border-zinc-700 bg-zinc-800 text-zinc-300",
    DISMISSED: "border-zinc-700 bg-zinc-800 text-zinc-500",
  };
  const label: Record<string, string> = {
    APPROVED: "approved",
    CHANGES_REQUESTED: "requested changes",
    COMMENTED: "reviewed",
    DISMISSED: "review dismissed",
  };
  if (!state) return null;
  return <span className={`rounded border px-1.5 py-0.5 text-[10px] ${map[state] || map.COMMENTED}`}>{label[state] || state.toLowerCase()}</span>;
}
