import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CircleDot, ExternalLink, MessageSquare, RefreshCw, Rocket, X } from "lucide-react";
import { api } from "../api";
import type { GitHubIssue } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { timeAgo } from "./pr/prUtils";
import { nextStepFor } from "../lib/issueFlow";

interface IssueDetailDrawerProps {
  projectId: string;
  /** The row from the issue list: shown at once while the full issue loads. */
  issue: GitHubIssue;
  onClose: () => void;
  onRunNextStep: (issue: GitHubIssue) => void;
  stepBusy: boolean;
}

export function IssueDetailDrawer({ projectId, issue, onClose, onRunNextStep, stepBusy }: IssueDetailDrawerProps) {
  const { data: detail, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["issue-detail", projectId, issue.github_repo, issue.number],
    queryFn: () => api.issueDetail(projectId, issue.number, issue.github_repo),
    staleTime: 60_000,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const body = detail?.body ?? issue.body ?? "";
  const labels = detail?.labels ?? issue.labels;
  const assignees = (detail?.assignees ?? issue.assignees).map((a) => a.login).filter(Boolean);
  const state = (detail?.state ?? issue.state).toUpperCase();
  const step = nextStepFor(issue);
  const comments = detail?.comments ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 animate-fade" onClick={onClose}>
      <aside
        role="dialog"
        aria-label={`Issue #${issue.number}`}
        className="flex h-full w-full max-w-2xl flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 border-b border-zinc-800 px-4 sm:px-5 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-mono text-xs text-zinc-500 break-all">
                {issue.github_repo}#{issue.number}
              </div>
              <h2 className="mt-0.5 text-base font-semibold text-zinc-100 break-words">
                {detail?.title ?? issue.title}
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() => refetch()}
                title="Reload"
                className="rounded-md p-2.5 md:p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
              </button>
              <a
                href={issue.url}
                target="_blank"
                rel="noreferrer"
                title="Open on GitHub"
                className="rounded-md p-2.5 md:p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                onClick={onClose}
                aria-label="Close"
                className="rounded-md p-2.5 md:p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-zinc-400">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                state === "OPEN"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-violet-500/30 bg-violet-500/10 text-violet-300"
              }`}
            >
              <CircleDot className="h-3 w-3" />
              {state === "OPEN" ? "Open" : "Closed"}
              {detail?.stateReason && state !== "OPEN" ? ` · ${detail.stateReason.toLowerCase().replace(/_/g, " ")}` : ""}
            </span>
            {detail?.author?.login && (
              <span>
                opened by <span className="text-zinc-200">{detail.author.login}</span>{" "}
                {timeAgo(detail.createdAt)}
              </span>
            )}
            <span>updated {timeAgo(detail?.updatedAt ?? issue.updatedAt)}</span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {/* Meta */}
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-xs">
            <dt className="text-zinc-500">Board</dt>
            <dd className="text-zinc-200">{step.board ?? <span className="text-zinc-600">—</span>}</dd>
            <dt className="text-zinc-500">Assignees</dt>
            <dd className="text-zinc-200">
              {assignees.length ? assignees.join(", ") : <span className="text-zinc-600">None</span>}
            </dd>
            <dt className="text-zinc-500">Milestone</dt>
            <dd className="text-zinc-200">
              {detail?.milestone?.title ?? <span className="text-zinc-600">{isLoading ? "…" : "None"}</span>}
            </dd>
            <dt className="text-zinc-500">Labels</dt>
            <dd className="flex flex-wrap gap-1.5">
              {labels.length ? (
                labels.map((l, i) => (
                  <span
                    key={i}
                    className="rounded-full border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[10px] text-zinc-300"
                  >
                    {l.name}
                  </span>
                ))
              ) : (
                <span className="text-zinc-600">None</span>
              )}
            </dd>
            <dt className="text-zinc-500">Next step</dt>
            <dd className="flex flex-wrap items-center gap-2 text-zinc-300">
              <span>{step.reason}</span>
              {step.skill && (
                <button
                  disabled={stepBusy || issue.coordinator_claimed}
                  onClick={() => onRunNextStep(issue)}
                  className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"
                >
                  <Rocket className="h-3 w-3" /> {step.label}
                </button>
              )}
            </dd>
          </dl>

          {/* Body */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            {body.trim() ? (
              <MarkdownContent content={body} compact />
            ) : (
              <p className="text-xs italic text-zinc-500">No description provided.</p>
            )}
          </section>

          {/* Comments */}
          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <MessageSquare className="h-3.5 w-3.5" />
              Comments {detail ? `(${comments.length})` : ""}
            </h3>
            {isLoading ? (
              <p className="text-xs text-zinc-500">Loading comments via gh…</p>
            ) : isError ? (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words font-mono text-[11px]">
                  {error instanceof Error ? error.message : "Failed to load issue"}
                </span>
              </div>
            ) : comments.length === 0 ? (
              <p className="text-xs text-zinc-500">No comments.</p>
            ) : (
              <ol className="space-y-3">
                {comments.map((c, i) => (
                  <li key={c.id ?? i} className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                    <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400">
                      <span>
                        <span className="font-medium text-zinc-200">{c.author?.login ?? "ghost"}</span>
                        {c.authorAssociation && c.authorAssociation !== "NONE" && (
                          <span className="ml-1.5 rounded border border-zinc-700 px-1 text-[10px] text-zinc-500">
                            {c.authorAssociation.toLowerCase()}
                          </span>
                        )}
                      </span>
                      {c.url ? (
                        <a href={c.url} target="_blank" rel="noreferrer" className="hover:text-zinc-200">
                          {timeAgo(c.createdAt)}
                        </a>
                      ) : (
                        <span>{timeAgo(c.createdAt)}</span>
                      )}
                    </div>
                    <div className="px-3 py-2.5">
                      <MarkdownContent content={c.body} compact />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
