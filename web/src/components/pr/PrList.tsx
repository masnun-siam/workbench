import { useMemo, useState } from "react";
import Select from "../Select";
import { AlertCircle, ArrowDownWideNarrow, Bot, GitMerge, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import type { GitHubPr, PrPriority, ProjectRecord } from "../../types";
import SearchableSelect from "../SearchableSelect";
import { CHECK_DOT, PRIORITY_CHIP, reviewDecisionLabel, summarizeChecks, timeAgo } from "./prUtils";

export interface PrFilters {
  text: string;
  author: string;
  label: string;
  mine: boolean;
  reviewRequested: boolean;
  hideDrafts: boolean;
}

export const EMPTY_FILTERS: PrFilters = {
  text: "",
  author: "",
  label: "",
  mine: false,
  reviewRequested: false,
  hideDrafts: false,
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
  selected: GitHubPr | null;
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
    if (q) {
      const hay = `#${pr.number} ${pr.title} ${pr.headRefName} ${pr.author?.login || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function PrList(props: Props) {
  const { prs, filters, onFilters, viewer } = props;
  const [showFilters, setShowFilters] = useState(false);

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
    (filters.hideDrafts ? 1 : 0);

  const set = (patch: Partial<PrFilters>) => onFilters({ ...filters, ...patch });
  const chip = (on: boolean) =>
    `rounded-md border px-2 py-1.5 md:py-1 text-[11px] ${
      on ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200" : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
    }`;

  return (
    <>
      <div className="space-y-2 border-b border-zinc-800 p-3">
        <div className="flex items-center justify-between gap-2">
          <SearchableSelect
            value={props.activeProject?.id || ""}
            placeholder="Select project"
            searchPlaceholder="Search projects…"
            className="flex-1 !bg-zinc-900 !text-zinc-100"
            options={props.projects.map((p) => ({ value: p.id, label: p.name, hint: p.github_repo || p.path }))}
            onChange={props.onSelectProject}
          />
          <button
            onClick={props.onRefresh}
            disabled={!props.hasRemoteRepo}
            className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 md:p-1.5 text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
            title="Refresh PRs"
            aria-label="Refresh PRs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1 text-[11px]">
          {["open", "merged", "closed"].map((st) => (
            <button
              key={st}
              onClick={() => props.onPrState(st)}
              className={`flex-1 rounded-md py-2 md:py-1 capitalize ${
                props.prState === st ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {st}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={filters.text}
              onChange={(e) => set({ text: e.target.value })}
              placeholder="Search title, branch, #, author"
              data-pr-search
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 md:py-1.5 pl-7 pr-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>
          <button
            onClick={() => setShowFilters((v) => !v)}
            className={`relative shrink-0 rounded-lg border p-2.5 md:p-1.5 ${
              showFilters || activeFilterCount ? "border-indigo-500/50 text-indigo-300" : "border-zinc-800 text-zinc-400"
            } bg-zinc-900 hover:text-zinc-200`}
            title="Filters"
            aria-label="Filters"
            aria-expanded={showFilters}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {activeFilterCount > 0 && (
              <span className="absolute -right-1 -top-1 rounded-full bg-indigo-600 px-1 text-[9px] text-white">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
        {showFilters && (
          <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
            <div className="flex flex-wrap gap-1.5">
              <button
                className={chip(filters.reviewRequested)}
                onClick={() => set({ reviewRequested: !filters.reviewRequested })}
                disabled={!viewer}
                title={viewer ? `Review requested from ${viewer}` : "GitHub user unknown"}
              >
                Review requested
              </button>
              <button className={chip(filters.mine)} onClick={() => set({ mine: !filters.mine })} disabled={!viewer}>
                Mine
              </button>
              <button className={chip(filters.hideDrafts)} onClick={() => set({ hideDrafts: !filters.hideDrafts })}>
                Hide drafts
              </button>
              {props.onSortByPriority && (
                <button
                  className={`${chip(Boolean(props.sortByPriority))} inline-flex items-center gap-1`}
                  onClick={() => props.onSortByPriority?.(!props.sortByPriority)}
                  disabled={!hasPriorities}
                  title={hasPriorities ? "Order by jev review priority" : "Priorities not available (jev off or still loading)"}
                >
                  <ArrowDownWideNarrow className="h-3 w-3" /> Sort by priority
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <Select
                value={filters.author}
                onChange={(e) => set({ author: e.target.value })}
                className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-[11px] text-zinc-200"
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
                className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-[11px] text-zinc-200"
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
              <button
                onClick={() => onFilters({ ...EMPTY_FILTERS, text: filters.text })}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
              >
                <X className="h-3 w-3" /> Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {!props.activeProject ? (
          <Empty>No projects configured yet.</Empty>
        ) : !props.hasRemoteRepo ? (
          <Empty>
            No GitHub repository configured for <span className="text-zinc-300">{props.activeProject.name}</span>.
          </Empty>
        ) : props.loading ? (
          <Empty>Loading PRs…</Empty>
        ) : props.error ? (
          <div className="m-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-2">
            <div className="flex items-center gap-1.5 font-semibold text-rose-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" /> Failed to load PRs
            </div>
            <p className="font-mono text-[11px] text-rose-200/80 break-words">
              {props.error instanceof Error ? props.error.message : "gh pr list failed"}
            </p>
            <button
              onClick={props.onRefresh}
              className="rounded border border-rose-500/40 bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-100"
            >
              Retry
            </button>
          </div>
        ) : visible.length === 0 ? (
          <Empty>{prs.length === 0 ? `No ${props.prState} PRs found.` : "No PRs match the filters."}</Empty>
        ) : (
          visible.map((pr) => {
            const active = props.selected?.number === pr.number && props.selected?.github_repo === pr.github_repo;
            const checks = summarizeChecks(pr.statusCheckRollup);
            const decision = reviewDecisionLabel(pr.reviewDecision);
            const runs = props.activeRuns.get(`${pr.github_repo}#${pr.number}`) || 0;
            const conflict = pr.mergeable === "CONFLICTING";
            const prio = props.priorities?.[`${pr.github_repo}#${pr.number}`];
            const prioChip = prio ? PRIORITY_CHIP[prio.level] : undefined;
            return (
              <button
                key={`${pr.github_repo}#${pr.number}`}
                onClick={() => props.onSelect(pr)}
                className={`w-full min-h-12 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  active ? "border-indigo-500/40 bg-indigo-500/15" : "border-transparent hover:bg-zinc-900"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${CHECK_DOT[checks.overall]}`}
                    title={
                      checks.total
                        ? `CI: ${checks.pass} passed, ${checks.fail} failed, ${checks.pending} pending`
                        : "No CI checks"
                    }
                  />
                  <span className="font-mono text-[11px] text-indigo-300">#{pr.number}</span>
                  {pr.isDraft && <span className="rounded bg-zinc-800 px-1 text-[10px] text-zinc-400">Draft</span>}
                  {conflict && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/15 px-1 text-[10px] text-rose-300" title="Merge conflicts">
                      <GitMerge className="h-2.5 w-2.5" /> Conflict
                    </span>
                  )}
                  {runs > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded bg-indigo-500/20 px-1 text-[10px] text-indigo-200"
                      title={`${runs} agent run${runs === 1 ? "" : "s"} active`}
                    >
                      <Bot className="h-2.5 w-2.5 animate-pulse" /> {runs}
                    </span>
                  )}
                  {prio && prioChip && prio.level !== 1 && (
                    <span
                      className={`rounded border px-1 text-[10px] ${prioChip.cls}`}
                      title={`jev ${prio.confidence.toFixed(2)}: ${prio.label}`}
                    >
                      {prioChip.text}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 text-[10px] text-zinc-500">{timeAgo(pr.updatedAt)}</span>
                </div>
                <div className="mt-1 line-clamp-2 text-xs font-medium text-zinc-100">{pr.title}</div>
                <div className="mt-1 flex items-center gap-2 text-[10px] text-zinc-500">
                  <span className="truncate">{pr.author?.login || "unknown"}</span>
                  {pr.additions != null && (
                    <span className="shrink-0 font-mono">
                      <span className="text-emerald-400">+{pr.additions}</span>{" "}
                      <span className="text-rose-400">-{pr.deletions ?? 0}</span>
                    </span>
                  )}
                  {decision && (
                    <span className={`ml-auto shrink-0 rounded border px-1 ${decision.cls}`}>{decision.text}</span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="p-4 text-center text-xs text-zinc-500">{children}</div>;
}
