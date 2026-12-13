// @ui-tokens
import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  CircleDot,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  Radio,
  X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { GitHubIssue } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { Skeleton } from "./ui/Skeleton";
import { EmptyState, ErrorState } from "./ui/ListState";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { Time } from "./ui/Time";
import { nextStepFor } from "../lib/issueFlow";
import type { PermissionMode } from "../types";

interface IssueDetailDrawerProps {
  projectId: string;
  /** From the URL: `owner/repo` and the issue number. A number of 0 means the URL value was malformed. */
  repo: string;
  number: number;
  /** The row from the issue list, when there is one: shown at once while the full issue loads. */
  seed?: GitHubIssue;
  /** The filtered list the drawer was opened from; enables previous / next and `j` / `k`. */
  issues?: GitHubIssue[];
  onNavigate?: (issue: GitHubIssue) => void;
  onClose: () => void;
  onRunNextStep: (issue: GitHubIssue) => void;
  stepBusy: boolean;
  mode: PermissionMode;
}

const STEP_ICON: Record<string, typeof Wrench> = {
  "blubird:implement-issue": Wrench,
  "blubird:reproduce-bug": Search,
  "blubird:refine-issues": Sparkles,
  "blubird:project-coordinator": Radio,
};

function isNotFound(error: unknown): boolean {
  if (error instanceof ApiError && error.status === 404) return true;
  return error instanceof Error && /not found|could not resolve/i.test(error.message);
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

export function IssueDetailDrawer({
  projectId,
  repo,
  number,
  seed,
  issues,
  onNavigate,
  onClose,
  onRunNextStep,
  stepBusy,
  mode,
}: IssueDetailDrawerProps) {
  const valid = number > 0 && repo !== "";
  const closeRef = useRef<HTMLButtonElement>(null);
  const { data: detail, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["issue-detail", projectId, repo, number],
    queryFn: () => api.issueDetail(projectId, number, repo),
    enabled: valid,
    staleTime: 60_000,
    retry: false,
  });

  const index = useMemo(
    () => (issues ?? []).findIndex((i) => i.number === number && i.github_repo === repo),
    [issues, number, repo]
  );
  const prev = index > 0 ? issues![index - 1] : null;
  const next = index >= 0 && issues && index < issues.length - 1 ? issues[index + 1] : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "j" && next) onNavigate?.(next);
      else if (e.key === "k" && prev) onNavigate?.(prev);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, onNavigate]);

  const notFound = !valid || (isError && isNotFound(error));
  const label = `Issue ${repo ? `${repo}#${number}` : "details"}`;

  const issue: GitHubIssue | null =
    detail || seed
      ? ({
          ...seed,
          ...detail,
          coordinator_claimed: seed?.coordinator_claimed ?? false,
        } as GitHubIssue)
      : null;
  const body = detail?.body ?? seed?.body ?? "";
  const labels = detail?.labels ?? seed?.labels ?? [];
  const assignees = (detail?.assignees ?? seed?.assignees ?? []).map((a) => a.login).filter(Boolean);
  const state = (detail?.state ?? seed?.state ?? "").toUpperCase();
  const step = issue ? nextStepFor(issue) : null;
  const StepIcon = step?.skill ? (STEP_ICON[step.skill] ?? Wrench) : Wrench;
  const comments = detail?.comments ?? [];
  const title = detail?.title ?? seed?.title ?? "";
  const url = detail?.url ?? seed?.url;

  return (
    <Dialog open onClose={onClose} label={label} hideHeader variant="drawer" initialFocusRef={closeRef} className="!max-w-2xl">
      <div className="shrink-0 border-b border-line px-4 py-3 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {repo && (
              <div className="flex min-w-0 items-baseline gap-0.5 font-mono text-caption text-fg-muted">
                <span className="min-w-0 truncate">{repo}</span>
                <span className="shrink-0 whitespace-nowrap">#{number}</span>
              </div>
            )}
            {title ? (
              <h2 className="mt-0.5 break-words text-body font-semibold text-fg">{title}</h2>
            ) : notFound ? (
              <h2 className="mt-0.5 text-body font-semibold text-fg">Issue not found</h2>
            ) : (
              <Skeleton className="mt-1 h-5 w-3/4" />
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton label="Previous issue" disabled={!prev} onClick={() => prev && onNavigate?.(prev)}>
              <ChevronUp className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton label="Next issue" disabled={!next} onClick={() => next && onNavigate?.(next)}>
              <ChevronDown className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton label="Refresh" disabled={!valid} onClick={() => refetch()}>
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden />
            </IconButton>
            {url && (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                aria-label="Open on GitHub"
                title="Open on GitHub"
                className="hit-target inline-flex shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-line hover:text-fg"
              >
                <ExternalLink className="h-4 w-4" aria-hidden />
              </a>
            )}
            <IconButton ref={closeRef} label="Close" onClick={onClose}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
        </div>

        {!notFound && (
          <div className="mt-2 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1.5 text-caption text-fg-muted">
            {state && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                  state === "OPEN" ? "border-success/30 bg-success/10 text-success" : "border-accent/30 bg-accent/10 text-accent"
                }`}
              >
                <CircleDot className="h-3 w-3" aria-hidden />
                {state === "OPEN" ? "Open" : "Closed"}
                {detail?.stateReason && state !== "OPEN" ? ` · ${detail.stateReason.toLowerCase().replace(/_/g, " ")}` : ""}
              </span>
            )}
            {isLoading ? (
              <Skeleton className="h-4 w-48" />
            ) : (
              <>
                {detail?.author?.login && (
                  <span>
                    opened by <span className="text-fg">{detail.author.login}</span> <Time value={detail.createdAt} />
                  </span>
                )}
                <span>
                  updated <Time value={detail?.updatedAt ?? seed?.updatedAt} />
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {notFound ? (
        <EmptyState
          title="Issue not found"
          body={
            <>
              Nothing matches <span className="font-mono">{repo ? `${repo}#${number}` : "this link"}</span>. It may have
              been deleted or moved.
            </>
          }
          action={
            <button
              type="button"
              onClick={onClose}
              className="hit-target inline-flex items-center justify-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line"
            >
              Back to list
            </button>
          }
        />
      ) : isError ? (
        <ErrorState message="Could not load this issue from GitHub." onRetry={() => refetch()} />
      ) : (
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-caption">
            <dt className="text-fg-muted">Board</dt>
            <dd className="text-fg">{step?.board ?? <span className="text-fg-muted">—</span>}</dd>
            <dt className="text-fg-muted">Assignees</dt>
            <dd className="text-fg">
              {assignees.length ? assignees.join(", ") : <span className="text-fg-muted">None</span>}
            </dd>
            <dt className="text-fg-muted">Milestone</dt>
            <dd className="text-fg">
              {isLoading ? (
                <Skeleton className="h-4 w-24" />
              ) : (
                (detail?.milestone?.title ?? <span className="text-fg-muted">None</span>)
              )}
            </dd>
            <dt className="text-fg-muted">Labels</dt>
            <dd className="flex flex-wrap gap-1.5">
              {labels.length ? (
                labels.map((l, i) => (
                  <span key={i} className="rounded-full border border-line px-2 py-0.5 text-caption text-fg-muted">
                    {l.name}
                  </span>
                ))
              ) : (
                <span className="text-fg-muted">None</span>
              )}
            </dd>
            <dt className="text-fg-muted">Next step</dt>
            <dd className="flex flex-wrap items-center gap-2 text-fg">
              {step ? (
                <>
                  <span>{step.reason}</span>
                  {step.skill && issue && (
                    <>
                      <button
                        type="button"
                        disabled={stepBusy || issue.coordinator_claimed}
                        onClick={() => onRunNextStep(issue)}
                        className="hit-target inline-flex items-center gap-1 rounded-lg border border-accent/40 bg-accent/15 px-2 text-caption font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
                      >
                        <StepIcon className="h-3.5 w-3.5" aria-hidden /> {step.label}
                      </button>
                      <PermissionModeChip mode={mode} />
                    </>
                  )}
                </>
              ) : (
                <Skeleton className="h-4 w-40" />
              )}
            </dd>
          </dl>

          <section className="rounded-xl border border-line bg-raised/40 p-4">
            <h3 className="visually-hidden">Description</h3>
            {isLoading && !body ? (
              <div className="space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
              </div>
            ) : body.trim() ? (
              <MarkdownContent content={body} compact />
            ) : (
              <p className="text-caption italic text-fg-muted">No description provided.</p>
            )}
          </section>

          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wider text-fg-muted">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden />
              Comments {detail ? `(${comments.length})` : ""}
            </h3>
            {isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : comments.length === 0 ? (
              <p className="text-caption text-fg-muted">No comments.</p>
            ) : (
              <ol className="space-y-3">
                {comments.map((c, i) => (
                  <li key={c.id ?? i} className="rounded-xl border border-line bg-raised/40">
                    <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-caption text-fg-muted">
                      <span className="min-w-0 truncate">
                        <span className="font-medium text-fg">{c.author?.login ?? "ghost"}</span>
                        {c.authorAssociation && c.authorAssociation !== "NONE" && (
                          <span className="ml-1.5 rounded border border-line px-1 text-caption text-fg-muted">
                            {c.authorAssociation.toLowerCase()}
                          </span>
                        )}
                      </span>
                      {c.url ? (
                        <a href={c.url} target="_blank" rel="noreferrer" className="shrink-0 hover:text-fg">
                          <Time value={c.createdAt} />
                        </a>
                      ) : (
                        <Time value={c.createdAt} className="shrink-0" />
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
      )}
    </Dialog>
  );
}
