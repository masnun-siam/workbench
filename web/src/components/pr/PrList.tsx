// @ui-tokens
import { useMemo, useState } from "react";
import Select from "../Select";
import {
  ArrowDownWideNarrow,
  Bot,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  GitMerge,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
  XCircle,
} from "lucide-react";
import { formatFullTime, formatTime } from "../../lib/format";
import type { GitHubPr, PrPriority, ProjectRecord } from "../../types";
import { IconButton } from "../ui/IconButton";
import { EmptyState, ErrorState } from "../ui/ListState";
import { ProjectLabel } from "../ui/ProjectScope";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Tooltip } from "../ui/Tooltip";
import { ListSkeleton } from "../ui/Skeleton";
import {
  canonicalPrKey,
  dedupePrs,
  EMPTY_FILTER_FLAGS,
  PRIORITY_CHIP,
  prAwaitingReview,
  prCiFailing,
  prReadyToMerge,
  reviewDecisionLabel,
  summarizeChecks,
  type PrFilterFlags,
} from "./prUtils";

export interface PrFilters extends PrFilterFlags {
  text: string;
  author: string;
  label: string;
}

export const EMPTY_FILTERS: PrFilters = {
  ...EMPTY_FILTER_FLAGS,
  text: "",
  author: "",
  label: "",
};

interface Props {
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  hasRemoteRepo: boolean;
  onSelectProject: (id: string) => void;
  prState: string;
  onPrState: (s: string) => void;
  prs: GitHubPr[];
  loading: boolean;
  error: unknown;
  onRefresh: () => void;
  selected: { number: number; github_repo: string } | null;
  onSelect: (pr: GitHubPr) => void;
  filters: PrFilters;
  onFilters: (f: PrFilters) => void;
  viewer: string | null;
  /** `${repo}#${number}` -> number of active agent runs */
  activeRuns: Map<string, number>;
  /** jev review priority keyed by `${repo}#${number}` (empty when unavailable) */
  priorities?: Record<string, PrPriority>;
  sortByPriority?: boolean;
  onSortByPriority?: (v: boolean) => void;
}

/** Stable sort by jev priority (urgent first); PRs without a priority keep their order after. */
export function sortPrsByPriority(prs: GitHubPr[], priorities: Record<string, PrPriority> | undefined): GitHubPr[] {
  if (!priorities) return prs;
  const lvl = (p: GitHubPr) => priorities[`${p.github_repo}#${p.number}`]?.level ?? -1;
  return prs.map((p, i) => ({ p, i })).sort((a, b) => lvl(b.p) - lvl(a.p) || a.i - b.i).map((x) => x.p);
}

export function applyPrFilters(prs: GitHubPr[], f: PrFilters, viewer: string | null): GitHubPr[] {
  const q = f.text.trim().toLowerCase();
  return prs.filter((pr) => {
    if (f.hideDrafts && pr.isDraft) return false;
    if (f.author && pr.author?.login !== f.author) return false;
    if (f.label && !(pr.labels || []).some((l) => l.name === f.label)) return false;
    if (f.mine && (!viewer || pr.author?.login !== viewer)) return false;
    if (f.reviewRequested && (!viewer || !(pr.reviewRequests || []).some((r) => r.login === viewer))) return false;
    if (f.awaitingReview && !prAwaitingReview(pr)) return false;
    if (f.ciFailing && !prCiFailing(pr)) return false;
    if (f.readyToMerge && !prReadyToMerge(pr)) return false;
    if (q) {
      const hay = `#${pr.number} ${pr.title} ${pr.headRefName} ${pr.author?.login || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const CI_VIEW = {
  pass: { Icon: CheckCircle2, text: "Passing", cls: "text-success" },
  fail: { Icon: XCircle, text: "Failing", cls: "text-danger" },
  pending: { Icon: CircleDashed, text: "Pending", cls: "text-warning" },
  none: { Icon: CircleSlash, text: "No CI", cls: "text-fg-muted" },
} as const;

export function PrList(props: Props) {
  const { filters, onFilters, viewer } = props;
  const prs = useMemo(() => dedupePrs(props.prs), [props.prs]);

  const authors = useMemo(
    () => [...new Set(prs.map((p) => p.author?.login).filter(Boolean) as string[])].sort(),
    [prs]
  );
  const labels = useMemo(
    () => [...new Set(prs.flatMap((p) => (p.labels || []).map((l) => l.name)).filter(Boolean) as string[])].sort(),
    [prs]
  );
  const visible = useMemo(() => {
    const f = applyPrFilters(prs, filters, viewer);
    return props.sortByPriority ? sortPrsByPriority(f, props.priorities) : f;
  }, [prs, filters, viewer, props.sortByPriority, props.priorities]);
  const hasPriorities = Boolean(props.priorities && Object.keys(props.priorities).length > 0);
  const activeFilterCount =
    (filters.author ? 1 : 0) +
    (filters.label ? 1 : 0) +
    (filters.mine ? 1 : 0) +
    (filters.reviewRequested ? 1 : 0) +
    (filters.hideDrafts ? 1 : 0) +
    (filters.awaitingReview ? 1 : 0) +
    (filters.ciFailing ? 1 : 0) +
    (filters.readyToMerge ? 1 : 0);
  const badgeCount = activeFilterCount + (props.sortByPriority ? 1 : 0);
  // A filter that arrived in the URL shows its panel open so it can be seen and cleared.
  const [showFilters, setShowFilters] = useState(activeFilterCount > 0);

  const set = (patch: Partial<PrFilters>) => onFilters({ ...filters, ...patch });
  const chip = (on: boolean) =>
    `control rounded-md border px-2 text-caption ${
      on ? "border-accent/50 bg-accent/15 text-accent" : "border-line bg-raised text-fg-muted hover:text-fg"
    }`;
  const clearFilters = () => onFilters({ ...EMPTY_FILTERS, text: filters.text });

  return (
    <>
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center justify-between gap-2">
          <ProjectLabel className="flex-1" />
          <IconButton label="Refresh PRs" onClick={props.onRefresh} disabled={!props.hasRemoteRepo}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
        </div>
        <SegmentedControl
          label="Pull request state"
          value={props.prState}
          onChange={(st) => {
            setShowFilters(false);
            props.onPrState(st);
          }}
          className="w-full [&>button]:flex-1 [&>button]:capitalize"
          options={["open", "merged", "closed"].map((st) => ({ value: st, label: st }))}
        />
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" aria-hidden />
            <input
              value={filters.text}
              onChange={(e) => set({ text: e.target.value })}
              placeholder="Search title, branch, #, author"
              aria-label="Search pull requests"
              data-pr-search
              className="control w-full rounded-lg border border-line bg-raised pl-7 pr-2 text-caption text-fg placeholder:text-fg-muted focus:border-accent"
            />
          </div>
          <div className="relative shrink-0">
            <IconButton
              label="Filters"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`border ${showFilters || badgeCount ? "border-accent/50 text-accent" : "border-line"} bg-raised`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            </IconButton>
            {badgeCount > 0 && (
              <span
                aria-label={`${badgeCount} active`}
                className="pointer-events-none absolute -right-1 -top-1 rounded-full bg-accent px-1 text-caption text-surface"
              >
                {badgeCount}
              </span>
            )}
          </div>
        </div>
        {showFilters && (
          <div className="space-y-2 rounded-lg border border-line bg-raised/50 p-2">
            <div className="flex flex-wrap gap-1.5">
              <Tooltip content={viewer ? `Review requested from ${viewer}` : "GitHub user unknown"}>
                <span className="inline-flex" tabIndex={viewer ? undefined : 0}>
                  <button
                    type="button"
                    className={chip(filters.reviewRequested)}
                    aria-pressed={filters.reviewRequested}
                    onClick={() => set({ reviewRequested: !filters.reviewRequested })}
                    disabled={!viewer}
                  >
                    Review requested
                  </button>
                </span>
              </Tooltip>
              <button type="button" className={chip(filters.mine)} aria-pressed={filters.mine} onClick={() => set({ mine: !filters.mine })} disabled={!viewer}>
                Mine
              </button>
              <button type="button" className={chip(filters.hideDrafts)} aria-pressed={filters.hideDrafts} onClick={() => set({ hideDrafts: !filters.hideDrafts })}>
                Hide drafts
              </button>
              <button type="button" className={chip(filters.awaitingReview)} aria-pressed={filters.awaitingReview} onClick={() => set({ awaitingReview: !filters.awaitingReview })}>
                Awaiting review
              </button>
              <button type="button" className={chip(filters.ciFailing)} aria-pressed={filters.ciFailing} onClick={() => set({ ciFailing: !filters.ciFailing })}>
                CI failing
              </button>
              <button type="button" className={chip(filters.readyToMerge)} aria-pressed={filters.readyToMerge} onClick={() => set({ readyToMerge: !filters.readyToMerge })}>
                Ready to merge
              </button>
              {props.onSortByPriority && (
                <Tooltip content={hasPriorities ? "Order by jev review priority" : "Priorities not available (jev off or still loading)"}>
                  <span className="inline-flex" tabIndex={hasPriorities ? undefined : 0}>
                    <button
                      type="button"
                      className={`${chip(Boolean(props.sortByPriority))} inline-flex items-center gap-1`}
                      aria-pressed={Boolean(props.sortByPriority)}
                      onClick={() => props.onSortByPriority?.(!props.sortByPriority)}
                      disabled={!hasPriorities}
                    >
                      <ArrowDownWideNarrow className="h-3 w-3" aria-hidden /> Sort by priority
                    </button>
                  </span>
                </Tooltip>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <Select
                value={filters.author}
                onChange={(e) => set({ author: e.target.value })}
                className="rounded-md border border-line bg-raised px-2 text-caption text-fg"
                aria-label="Author"
              >
                <option value="">Any author</option>
                {authors.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </Select>
              <Select
                value={filters.label}
                onChange={(e) => set({ label: e.target.value })}
                className="rounded-md border border-line bg-raised px-2 text-caption text-fg"
                aria-label="Label"
              >
                <option value="">Any label</option>
                {labels.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
            {activeFilterCount > 0 && (
              <button type="button" onClick={clearFilters} className="control inline-flex items-center gap-1 text-caption text-fg-muted hover:text-fg">
                <X className="h-3 w-3" aria-hidden /> Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {!props.activeProject ? (
          <EmptyState title="No projects configured yet." />
        ) : !props.hasRemoteRepo ? (
          <EmptyState
            title="No GitHub repository"
            body={
              <>
                No GitHub repository is configured for <span className="text-fg">{props.activeProject.name}</span>.
              </>
            }
          />
        ) : props.loading ? (
          <ListSkeleton rows={6} label="Loading pull requests…" />
        ) : props.error ? (
          <ErrorState message="Couldn't load pull requests. Check your GitHub connection and try again." onRetry={props.onRefresh} />
        ) : visible.length === 0 ? (
          <EmptyState
            title={prs.length === 0 ? `No ${props.prState} PRs found.` : "No PRs match the filters"}
            action={
              prs.length > 0 && (activeFilterCount > 0 || filters.text) ? (
                <button
                  type="button"
                  onClick={() => onFilters({ ...EMPTY_FILTERS })}
                  className="control inline-flex items-center justify-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line"
                >
                  Clear
                </button>
              ) : undefined
            }
          />
        ) : (
          visible.map((pr) => {
            const active = props.selected?.number === pr.number && props.selected?.github_repo === pr.github_repo;
            const checks = summarizeChecks(pr.statusCheckRollup);
            const decision = reviewDecisionLabel(pr.reviewDecision);
            const runs = props.activeRuns.get(`${pr.github_repo}#${pr.number}`) || 0;
            const isOpen = !pr.state || pr.state === "OPEN";
            const conflict = isOpen && pr.mergeable === "CONFLICTING";
            const prio = props.priorities?.[`${pr.github_repo}#${pr.number}`];
            const prioChip = prio ? PRIORITY_CHIP[prio.level] : undefined;
            const showPrio = Boolean(prio && prioChip && prio.level !== 1);
            const showMergeBadges = pr.isDraft || conflict || runs > 0;
            const ci = CI_VIEW[checks.overall as keyof typeof CI_VIEW] ?? CI_VIEW.none;
            return (
              <button
                key={canonicalPrKey(pr)}
                type="button"
                onClick={() => props.onSelect(pr)}
                aria-current={active ? "true" : undefined}
                className={`w-full min-h-12 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  active ? "border-accent/40 bg-accent/15" : "border-transparent hover:bg-raised"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-caption text-accent">#{pr.number}</span>
                  {isOpen && (
                    <Tooltip
                      content={
                        checks.total
                          ? `CI: ${checks.pass} passed, ${checks.fail} failed, ${checks.pending} pending`
                          : "No CI checks"
                      }
                    >
                      <span className={`inline-flex items-center gap-1 text-caption ${ci.cls}`}>
                        <ci.Icon className="h-3 w-3" aria-hidden /> {ci.text}
                      </span>
                    </Tooltip>
                  )}
                  <Tooltip content={formatFullTime(pr.updatedAt)}>
                    <span className="ml-auto shrink-0 text-caption text-fg-muted">{formatTime(pr.updatedAt)}</span>
                  </Tooltip>
                </div>
                <div className="mt-1 line-clamp-2 text-caption font-medium text-fg">
                  {pr.title}
                </div>
                <div className="mt-1 flex items-center gap-2 text-caption text-fg-muted">
                  <span className="truncate">{pr.author?.login || "unknown"}</span>
                  {pr.additions != null && (
                    <span className="shrink-0 font-mono">
                      <span className="text-success">+{pr.additions}</span>{" "}
                      <span className="text-danger">-{pr.deletions ?? 0}</span>
                    </span>
                  )}
                  {decision && (
                    <span className={`ml-auto shrink-0 rounded border px-1 ${decision.cls}`}>{decision.text}</span>
                  )}
                </div>
                {(showMergeBadges || showPrio) && (
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {pr.isDraft && <span className="rounded bg-line px-1 text-caption text-fg-muted">Draft</span>}
                    {conflict && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-danger/15 px-1 text-caption text-danger">
                        <GitMerge className="h-3 w-3" aria-hidden /> Conflict
                      </span>
                    )}
                    {runs > 0 && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-accent/20 px-1 text-caption text-accent">
                        <Bot className="h-3 w-3 animate-pulse" aria-hidden /> {runs} running
                      </span>
                    )}
                    {showPrio && prio && prioChip && (
                      <Tooltip content={`Review priority (jev ${prio.confidence.toFixed(2)}): ${prio.label}`}>
                        <span className={`ml-auto rounded border px-1 text-caption ${prioChip.cls}`}>{prioChip.text}</span>
                      </Tooltip>
                    )}
                  </div>
                )}
              </button>
            );
          })
        )}
      </div>
    </>
  );
}
