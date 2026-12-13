// @ui-tokens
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
import { useConfirm } from "../../lib/confirm";
import { Time } from "../ui/Time";
import { Tooltip } from "../ui/Tooltip";
import { MergeDialog, type MergeMethod } from "./MergeDialog";
import {
  checkName,
  checkState,
  checkUrl,
  KIND_CHIP,
  KIND_MIN_CONFIDENCE,
  reviewDecisionLabel,
  mergeButtonTone,
  summarizeChecks,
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
  pass: <CheckCircle2 className="h-3.5 w-3.5 text-success" />,
  fail: <XCircle className="h-3.5 w-3.5 text-danger" />,
  pending: <CircleDashed className="h-3.5 w-3.5 animate-spin text-warning" />,
  skipped: <CircleSlash className="h-3.5 w-3.5 text-fg-muted" />,
  neutral: <CircleSlash className="h-3.5 w-3.5 text-fg-muted" />,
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
  const confirm = useConfirm();

  const checks = useMemo(
    () => [...(d.statusCheckRollup || [])].sort((a, b) => STATE_ORDER[checkState(a)] - STATE_ORDER[checkState(b)]),
    [d.statusCheckRollup]
  );
  const sum = summarizeChecks(checks);
  const isOpen = d.state === "OPEN";
  const mergeTone = mergeButtonTone(d);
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
    "hit-target inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-caption text-fg hover:bg-line disabled:opacity-50";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-4 p-3 sm:p-5">
        {/* Merge readiness */}
        <section className="rounded-xl border border-line bg-raised/40 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2 text-caption">
            <ReadinessPill d={d} conflict={conflict} />
            <span className="text-fg-muted">·</span>
            <span className="inline-flex items-center gap-1 text-fg-muted">
              {sum.total === 0 ? (
                "No checks"
              ) : (
                <>
                  {CHECK_ICON[sum.overall === "none" ? "neutral" : sum.overall]}
                  <span>
                    {sum.pass}/{sum.total} checks passed
                    {sum.fail ? <span className="text-danger">, {sum.fail} failed</span> : null}
                    {sum.pending ? <span className="text-warning">, {sum.pending} pending</span> : null}
                  </span>
                </>
              )}
            </span>
            {decision && (
              <>
                <span className="text-fg-muted">·</span>
                <span className={`rounded border px-1.5 py-0.5 text-caption ${decision.cls}`}>{decision.text}</span>
              </>
            )}
            {blockingCount > 0 && (
              <>
                <span className="text-fg-muted">·</span>
                <Tooltip content="Comments jev classified as must-change-before-merge">
                  <span className="rounded border border-danger/30 bg-danger/10 px-1.5 py-0.5 text-caption text-danger">
                    {blockingCount} blocking
                  </span>
                </Tooltip>
              </>
            )}
            {(d.reviewRequests || []).length > 0 && (
              <span className="text-caption text-fg-muted">
                waiting on {(d.reviewRequests || []).map((r) => r.login || r.name || r.slug).join(", ")}
              </span>
            )}
          </div>

          {isOpen && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(() => {
                const mergeBtn = (
                  <button
                    type="button"
                    onClick={() => setMergeOpen(true)}
                    disabled={busy !== null}
                    className={`hit-target inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-semibold disabled:opacity-50 ${
                      mergeTone === "danger"
                        ? "border border-danger bg-transparent text-danger hover:bg-danger/10"
                        : "bg-accent text-surface hover:bg-accent/90"
                    }`}
                  >
                    <GitMerge className="h-3.5 w-3.5" aria-hidden /> Merge…
                  </button>
                );
                return mergeTone === "danger" ? <Tooltip content="Checks are failing or still running">{mergeBtn}</Tooltip> : mergeBtn;
              })()}
              <button
                className={btn}
                disabled={busy !== null}
                onClick={async () => {
                  const toReady = d.isDraft;
                  const ok = await confirm({
                    title: toReady ? "Mark ready for review" : "Convert to draft",
                    target: `#${d.number} ${d.title} (${repo})`,
                    body: toReady ? "Requests reviews on GitHub." : "Takes the PR out of review on GitHub until it is marked ready again.",
                    confirmLabel: toReady ? "Mark ready" : "Convert to draft",
                  });
                  if (ok) void run("ready", () => api.setPrReady(projectId, d.number, { repo, ready: toReady }), toReady ? "Marked ready for review." : "Converted to draft.");
                }}
              >
                {d.isDraft ? "Mark ready for review" : "Convert to draft"}
              </button>
              <button
                className={btn}
                disabled={busy !== null}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Update branch",
                    target: `#${d.number} ${d.title} (${repo})`,
                    body: `Merges ${d.baseRefName} into ${d.headRefName} on GitHub, adding a commit to the PR's branch.`,
                    confirmLabel: "Update branch",
                  });
                  if (ok) void run("update", () => api.updatePrBranch(projectId, d.number, repo), "Branch update requested.");
                }}
              >
                <GitBranch className="h-3.5 w-3.5" /> {busy === "update" ? "Updating…" : "Update branch"}
              </button>
              <Tooltip content={sum.fail ? "Re-run failed jobs in every failed workflow run of the head commit" : "No failed checks"}>
                <span className="inline-flex" tabIndex={sum.fail ? undefined : 0}>
              <button
                className={btn}
                disabled={busy !== null || sum.fail === 0}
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
                </span>
              </Tooltip>
            </div>
          )}
        </section>

        {/* Description */}
        <section className="rounded-xl border border-line p-3 sm:p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-caption text-fg-muted">
            <span className="font-medium text-fg-muted">{d.author?.login}</span>
            <span>
              opened <Time value={d.createdAt} />
            </span>
            <span>·</span>
            <span>{(d.commits || []).length} commit{(d.commits || []).length === 1 ? "" : "s"}</span>
            {d.additions != null && (
              <span className="font-mono">
                <span className="text-success">+{d.additions}</span> <span className="text-danger">-{d.deletions}</span>
              </span>
            )}
            {(d.labels || []).map((l) => (
              <span
                key={l.name}
                className="rounded-full border px-1.5 py-0.5 text-caption text-fg"
                style={l.color ? { borderColor: `#${l.color}` } : undefined}
              >
                {l.name}
              </span>
            ))}
          </div>
          {linked.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5 text-caption">
              <Link2 className="h-3.5 w-3.5 text-fg-muted" />
              <span className="text-fg-muted">Closes</span>
              {linked.map((i) => (
                <a
                  key={`${i.repository?.name}-${i.number}`}
                  href={i.url}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded border border-line px-1.5 py-0.5 font-mono text-caption text-accent hover:bg-line"
                >
                  {i.repository?.name && repo.split("/")[1] !== i.repository.name ? `${i.repository.name}` : ""}#{i.number}
                </a>
              ))}
            </div>
          )}
          <div className="text-body">
            {d.body?.trim() ? <MarkdownContent content={d.body} /> : <p className="text-caption italic text-fg-muted">No description.</p>}
          </div>
        </section>

        {/* Checks */}
        {checks.length > 0 && (
          <section className="rounded-xl border border-line">
            <h3 className="border-b border-line px-3 sm:px-4 py-2 text-caption font-semibold text-fg-muted">Checks</h3>
            <ul className="divide-y divide-line/70">
              {checks.map((c: PrCheck, i) => {
                const st = checkState(c);
                const url = checkUrl(c);
                const dur =
                  c.startedAt && c.completedAt
                    ? Math.max(0, Math.round((new Date(c.completedAt).getTime() - new Date(c.startedAt).getTime()) / 1000))
                    : null;
                return (
                  <li key={`${checkName(c)}-${i}`} className="flex items-center gap-2 px-3 sm:px-4 py-2 text-caption">
                    {CHECK_ICON[st]}
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {c.workflowName && c.workflowName !== checkName(c) ? (
                        <span className="text-fg-muted">{c.workflowName} / </span>
                      ) : null}
                      {checkName(c)}
                    </span>
                    {dur != null && <span className="shrink-0 font-mono text-caption text-fg-muted">{dur >= 60 ? `${Math.floor(dur / 60)}m ${dur % 60}s` : `${dur}s`}</span>}
                    {url && (
                      <a href={url} target="_blank" rel="noreferrer" className="shrink-0 p-1 text-fg-muted hover:text-fg" aria-label="Open check logs">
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
          <h3 className="flex items-center gap-1.5 text-caption font-semibold text-fg-muted">
            <MessageSquare className="h-3.5 w-3.5" /> Conversation
          </h3>
          {timeline.length === 0 && <p className="text-caption text-fg-muted">No reviews or comments yet.</p>}
          {timeline.map((it) => (
            <div key={it.key} className="rounded-xl border border-line bg-raised/40 p-3 text-caption">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-fg">{it.who}</span>
                {it.kind === "review" && <ReviewStateTag state={it.state} />}
                {(() => {
                  const k = commentKinds?.[it.key];
                  if (!k || k.confidence < KIND_MIN_CONFIDENCE || !KIND_CHIP[k.kind]) return null;
                  return (
                    <Tooltip content={`jev ${k.confidence.toFixed(2)}`}>
                      <span className={`rounded border px-1.5 py-0.5 text-caption ${KIND_CHIP[k.kind]}`}>{k.kind}</span>
                    </Tooltip>
                  );
                })()}
                <Time value={it.at} className="text-caption text-fg-muted" />
              </div>
              {it.body.trim() && (
                <div className="mt-1.5 text-body">
                  <MarkdownContent content={it.body} compact />
                </div>
              )}
            </div>
          ))}
          <div className="rounded-xl border border-line p-2">
            <VoiceTextarea
              value={comment}
              onValueChange={setComment}
              rows={3}
              aria-label="Leave a comment on the PR"
              placeholder="Leave a comment on the PR (posts immediately, not part of a review)…"
              className="w-full rounded-lg border border-line bg-surface p-2 text-caption text-fg placeholder:text-fg-muted focus:border-accent"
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
                className="hit-target inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-caption font-semibold text-surface disabled:opacity-50"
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
    return <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-accent"><GitMerge className="h-3 w-3" aria-hidden /> Merged <Time value={d.mergedAt} /></span>;
  if (d.state === "CLOSED") return <span className="rounded-full bg-danger/15 px-2 py-0.5 text-danger">Closed <Time value={d.closedAt} /></span>;
  const text = MERGE_STATE_TEXT[d.mergeStateStatus || "UNKNOWN"] || d.mergeStateStatus;
  const good = d.mergeStateStatus === "CLEAN" || d.mergeStateStatus === "HAS_HOOKS";
  const cls = conflict
    ? "bg-danger/15 text-danger"
    : good
      ? "bg-success/15 text-success"
      : "bg-warning/15 text-warning";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${cls}`}>
      {conflict ? <AlertCircle className="h-3 w-3" /> : good ? <CheckCircle2 className="h-3 w-3" /> : <CircleDashed className="h-3 w-3" />}
      {text}
    </span>
  );
}

function ReviewStateTag({ state }: { state?: string }) {
  const map: Record<string, string> = {
    APPROVED: "border-success/30 bg-success/10 text-success",
    CHANGES_REQUESTED: "border-danger/30 bg-danger/10 text-danger",
    COMMENTED: "border-line bg-line text-fg-muted",
    DISMISSED: "border-line bg-line text-fg-muted",
  };
  const label: Record<string, string> = {
    APPROVED: "approved",
    CHANGES_REQUESTED: "requested changes",
    COMMENTED: "reviewed",
    DISMISSED: "review dismissed",
  };
  if (!state) return null;
  return <span className={`rounded border px-1.5 py-0.5 text-caption ${map[state] || map.COMMENTED}`}>{label[state] || state.toLowerCase()}</span>;
}
