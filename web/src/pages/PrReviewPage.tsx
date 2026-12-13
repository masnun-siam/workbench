import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ChevronLeft, ExternalLink, GitPullRequest, Keyboard, RefreshCw, X } from "lucide-react";
import { api } from "../api";
import { setPageContext } from "../lib/pageContext";
import type { Engine, GitHubPr, PermissionMode, ProjectRecord } from "../types";
import { AgentMenu, type LaunchOptions, type PrAgent } from "../components/pr/AgentMenu";
import { PrAgents } from "../components/pr/PrAgents";
import { PrFiles, type DraftInlineComment, type DraftReply } from "../components/pr/PrFiles";
import { applyPrFilters, EMPTY_FILTERS, PrList, sortPrsByPriority, type PrFilters } from "../components/pr/PrList";
import { PrOverview } from "../components/pr/PrOverview";
import { ReviewPopover, type ReviewEvent } from "../components/pr/ReviewPopover";
import { ShortcutsHelp } from "../components/pr/ShortcutsHelp";
import {
  buildFileTree,
  buildThreads,
  conversationComments,
  isRunActive,
  loadLocal,
  reviewDecisionLabel,
  saveLocal,
  summarizeChecks,
  treeFileOrder,
  triageInput,
  viewedKey,
} from "../components/pr/prUtils";

type PrTab = "overview" | "files" | "agents";

interface PrReviewPageProps {
  projects: ProjectRecord[];
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  /** true while this page is the visible tab (keyboard shortcuts only fire then) */
  isActive?: boolean;
  onLaunchSkillRun: (params: {
    project_id?: string | null;
    skill_id: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title: string;
    github_repo?: string;
    pr_number?: number;
  }) => Promise<void>;
  onOpenRun: (runId: string) => void;
}

const SPLIT_KEY = "wb.pr.split";
const PRIO_SORT_KEY = "wb.pr.sortPriority";
const WS_KEY = "wb.pr.ignoreWs";

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

export function PrReviewPage({
  projects,
  selectedProjectId,
  onSelectProjectId,
  defaultEngine,
  defaultPermissionMode,
  isActive = true,
  onLaunchSkillRun,
  onOpenRun,
}: PrReviewPageProps) {
  const [mobilePane, setMobilePane] = useState<"prs" | "detail">("prs");
  const [prState, setPrState] = useState("open");
  const [selectedPr, setSelectedPr] = useState<GitHubPr | null>(null);
  useEffect(() => {
    setPageContext("pr", selectedPr?.number);
  }, [selectedPr]);
  const [tab, setTab] = useState<PrTab>("overview");
  const [filters, setFilters] = useState<PrFilters>(EMPTY_FILTERS);
  const [activeFileIdx, setActiveFileIdx] = useState(-1);
  const [drafts, setDrafts] = useState<DraftInlineComment[]>([]);
  const [replies, setReplies] = useState<DraftReply[]>([]);
  const [sortByPriority, setSortByPriority] = useState<boolean>(() => loadLocal(PRIO_SORT_KEY, false));
  const [split, setSplit] = useState<boolean>(() => loadLocal(SPLIT_KEY, false));
  const [ignoreWs, setIgnoreWs] = useState<boolean>(() => loadLocal(WS_KEY, false));
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [focusThread, setFocusThread] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [reviewSignal, setReviewSignal] = useState(0);
  const [agentSignal, setAgentSignal] = useState(0);

  const activeProject = useMemo(
    () =>
      (selectedProjectId ? projects.find((p) => p.id === selectedProjectId) : null) ||
      projects.find((p) => p.github_repo || p.repos_json) ||
      projects[0] ||
      null,
    [projects, selectedProjectId]
  );
  const hasRemoteRepo = Boolean(activeProject?.github_repo || activeProject?.repos_json);

  const resetPrState = useCallback(() => {
    setActiveFileIdx(-1); // picked once the diff arrives (first file in tree order)
    setDrafts([]);
    setReplies([]);
    setFocusThread(null);
    setNotice(null);
    setTab("overview");
  }, []);

  const {
    data: prs = [],
    isLoading: prsLoading,
    error: prsError,
    refetch: refetchPrs,
  } = useQuery({
    queryKey: ["project-prs", activeProject?.id, prState],
    queryFn: () => api.projectPrs(activeProject!.id, prState),
    enabled: Boolean(activeProject && hasRemoteRepo),
  });

  const { data: viewerData } = useQuery({
    queryKey: ["github-viewer"],
    queryFn: api.githubViewer,
    staleTime: Infinity,
    retry: false,
  });
  const viewer = viewerData?.login ?? null;

  // jev review priority (advisory; any failure just means no chips).
  const triageKey = prs.map((p) => `${p.github_repo}#${p.number}:${p.updatedAt}`).join(",");
  const { data: priorities } = useQuery({
    queryKey: ["pr-triage", activeProject?.id, triageKey],
    queryFn: () => api.prTriage(activeProject!.id, prs.slice(0, 60).map((p) => triageInput(p, viewer))),
    enabled: Boolean(activeProject && hasRemoteRepo && prState === "open" && prs.length > 0),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const visiblePrs = useMemo(() => {
    const f = applyPrFilters(prs, filters, viewer);
    return sortByPriority ? sortPrsByPriority(f, priorities) : f;
  }, [prs, filters, viewer, sortByPriority, priorities]);

  useEffect(() => {
    if (!hasRemoteRepo || prs.length === 0) {
      setSelectedPr(null);
      return;
    }
    if (!selectedPr || !prs.some((p) => p.number === selectedPr.number && p.github_repo === selectedPr.github_repo)) {
      setSelectedPr(prs[0]);
      resetPrState();
    } else {
      // keep list-level fields (CI, mergeable) fresh
      const fresh = prs.find((p) => p.number === selectedPr.number && p.github_repo === selectedPr.github_repo);
      if (fresh && fresh !== selectedPr) setSelectedPr(fresh);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prs, hasRemoteRepo]);

  const {
    data: prDetail,
    isLoading: detailLoading,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ["pr-detail", activeProject?.id, selectedPr?.github_repo, selectedPr?.number],
    queryFn: () => api.projectPrDetail(activeProject!.id, selectedPr!.number, selectedPr!.github_repo),
    enabled: Boolean(activeProject && hasRemoteRepo && selectedPr),
  });

  // Agent runs: one query per repo feeds both the list badges and the Agents tab.
  const repos = useMemo(() => [...new Set(prs.map((p) => p.github_repo))], [prs]);
  const { data: repoRuns = [], isLoading: runsLoading } = useQuery({
    queryKey: ["pr-runs", repos],
    queryFn: async () => (await Promise.all(repos.map((r) => api.listPrRuns(r)))).flat(),
    enabled: repos.length > 0,
    refetchInterval: 10_000,
  });
  const activeRuns = useMemo(() => {
    const m = new Map<string, number>();
    repoRuns.filter(isRunActive).forEach((r) => {
      const k = `${r.github_repo}#${r.pr_number}`;
      m.set(k, (m.get(k) || 0) + 1);
    });
    return m;
  }, [repoRuns]);
  const prRuns = useMemo(
    () => (selectedPr ? repoRuns.filter((r) => r.github_repo === selectedPr.github_repo && r.pr_number === selectedPr.number) : []),
    [repoRuns, selectedPr]
  );

  // jev comment kinds (advisory; chips only at confidence >= 0.6).
  const convoComments = useMemo(() => (prDetail ? conversationComments(prDetail.detail) : []), [prDetail]);
  const { data: commentKinds } = useQuery({
    queryKey: ["pr-comment-kinds", activeProject?.id, prDetail?.github_repo, prDetail?.detail.number, convoComments.map((c) => c.id).join(",")],
    queryFn: () => api.prCommentKinds(activeProject!.id, prDetail!.detail.number, convoComments),
    enabled: Boolean(activeProject && prDetail && convoComments.length > 0),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const blockingCount = useMemo(
    () => Object.values(commentKinds || {}).filter((k) => k.kind === "blocking" && k.confidence >= 0.6).length,
    [commentKinds]
  );
  const questionCount = useMemo(
    () => Object.values(commentKinds || {}).filter((k) => k.kind === "question" && k.confidence >= 0.6).length,
    [commentKinds]
  );

  // jev pick of the most fitting agent action, once comment kinds are known.
  const agentState = prDetail
    ? {
        title: prDetail.detail.title,
        is_draft: prDetail.detail.isDraft,
        review_decision: prDetail.detail.reviewDecision || null,
        ci: (() => {
          const o = summarizeChecks(prDetail.detail.statusCheckRollup).overall;
          return o === "pass" ? "passing" : o === "fail" ? "failing" : o === "pending" ? "pending" : "none";
        })(),
        conflicting: prDetail.detail.mergeable === "CONFLICTING" || prDetail.detail.mergeStateStatus === "DIRTY",
        blocking_comments: blockingCount,
        unanswered_questions: questionCount,
        total_comments: convoComments.length,
        is_own: Boolean(viewer && prDetail.detail.author?.login === viewer),
        active_runs: prRuns.filter(isRunActive).length,
      }
    : null;
  const { data: agentSuggestion } = useQuery({
    queryKey: ["pr-agent-suggest", activeProject?.id, prDetail?.github_repo, prDetail?.detail.number, JSON.stringify(agentState)],
    queryFn: () => api.prSuggestAgent(activeProject!.id, prDetail!.detail.number, agentState),
    enabled: Boolean(activeProject && prDetail && agentState && prDetail.detail.state === "OPEN" && (convoComments.length === 0 || commentKinds)),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const files = prDetail?.diff_files || [];
  const threads = useMemo(() => buildThreads(prDetail?.inline_comments || []), [prDetail]);
  const fileOrder = useMemo(() => treeFileOrder(buildFileTree(files)), [files]);
  const headSha = prDetail?.detail.headRefOid;
  const vKey = selectedPr ? viewedKey(selectedPr.github_repo, selectedPr.number, headSha) : "";

  useEffect(() => {
    setViewed(new Set(vKey ? loadLocal<string[]>(vKey, []) : []));
  }, [vKey]);

  // Start on the first file in tree order once the diff arrives.
  useEffect(() => {
    if (fileOrder.length && !fileOrder.includes(activeFileIdx)) setActiveFileIdx(fileOrder[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileOrder]);

  const toggleViewed = useCallback(
    (path: string) => {
      setViewed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        if (vKey) saveLocal(vKey, [...next]);
        return next;
      });
    },
    [vKey]
  );

  const setSplitPersist = (v: boolean) => {
    setSplit(v);
    saveLocal(SPLIT_KEY, v);
  };
  const setWsPersist = (v: boolean) => {
    setIgnoreWs(v);
    saveLocal(WS_KEY, v);
  };

  const selectPr = (pr: GitHubPr) => {
    setSelectedPr(pr);
    resetPrState();
    setMobilePane("detail");
  };

  const refreshAll = async () => {
    await Promise.all([refetchDetail(), refetchPrs()]);
  };

  const notify = (kind: "success" | "error", text: string) => setNotice({ kind, text });

  const submitReview = async (event: ReviewEvent, body: string): Promise<boolean> => {
    if (!activeProject || !selectedPr) return false;
    try {
      const res = await api.submitPrReview(activeProject.id, selectedPr.number, {
        repo: selectedPr.github_repo,
        event,
        body,
        comments: drafts.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body })),
        replies: replies.map((r) => ({ comment_id: r.commentId, body: r.body })),
      });
      setDrafts([]);
      setReplies([]);
      const label = event === "APPROVE" ? "Approved" : event === "REQUEST_CHANGES" ? "Requested changes on" : "Commented on";
      notify(
        res.reply_errors?.length ? "error" : "success",
        `${label} #${selectedPr.number}.` +
          (res.replies_posted ? ` ${res.replies_posted} repl${res.replies_posted === 1 ? "y" : "ies"} posted.` : "") +
          (res.reply_errors?.length ? ` Some replies failed: ${res.reply_errors.join("; ")}` : "")
      );
      await refreshAll();
      return true;
    } catch (e) {
      notify("error", e instanceof Error ? e.message : "Failed to submit review");
      return false;
    }
  };

  const replyNow = async (commentId: number, body: string) => {
    if (!activeProject || !selectedPr) return;
    await api.replyPrComment(activeProject.id, selectedPr.number, commentId, { repo: selectedPr.github_repo, body });
    await refetchDetail();
  };

  // PR skills run in the PR's own code repo (PLAYBOOK flow 7), not the product's docs repo.
  const prProject =
    (selectedPr && projects.find((p) => p.kind === "repo" && p.github_repo === selectedPr.github_repo)) || activeProject;

  const launchAgent = async (agent: PrAgent, opts: LaunchOptions) => {
    if (!selectedPr) return;
    try {
      await onLaunchSkillRun({
        project_id: prProject?.id,
        skill_id: agent.skill_id,
        prompt: agent.prompt(selectedPr, opts.mode),
        engine: opts.engine,
        permission_mode: opts.permission_mode,
        title: agent.title(selectedPr.number),
        github_repo: selectedPr.github_repo,
        pr_number: selectedPr.number,
      });
    } catch (e) {
      notify("error", e instanceof Error ? e.message : "Failed to launch agent");
      throw e;
    }
  };

  /* ---------- keyboard ---------- */

  const orderedThreads = useMemo(() => {
    const pathIdx = new Map(files.map((f, i) => [f.new_path, i]));
    return threads
      .filter((t) => pathIdx.has(t.path))
      .map((t) => ({ t, fi: pathIdx.get(t.path)! }))
      .sort((a, b) => fileOrder.indexOf(a.fi) - fileOrder.indexOf(b.fi) || (a.t.line ?? 0) - (b.t.line ?? 0));
  }, [threads, files, fileOrder]);

  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      if (document.querySelector('[role="dialog"]') && e.key !== "?") return;
      const k = e.key;
      const file = files[activeFileIdx];
      const pos = fileOrder.indexOf(activeFileIdx);
      const moveThread = (delta: number) => {
        if (!orderedThreads.length) return;
        const cur = orderedThreads.findIndex((x) => x.t.rootId === focusThread);
        const nextIdx = cur < 0 ? (delta > 0 ? 0 : orderedThreads.length - 1) : (cur + delta + orderedThreads.length) % orderedThreads.length;
        const next = orderedThreads[nextIdx];
        setTab("files");
        setActiveFileIdx(next.fi);
        setFocusThread(next.t.rootId);
      };
      const movePr = (delta: number) => {
        if (!visiblePrs.length) return;
        const cur = visiblePrs.findIndex((p) => p.number === selectedPr?.number && p.github_repo === selectedPr?.github_repo);
        const next = visiblePrs[Math.min(visiblePrs.length - 1, Math.max(0, cur + delta))];
        if (next && next !== selectedPr) {
          setSelectedPr(next);
          resetPrState();
        }
      };
      let handled = true;
      switch (k) {
        case "?":
          setShowHelp((v) => !v);
          break;
        case "1":
          setTab("overview");
          break;
        case "2":
          setTab("files");
          break;
        case "3":
          setTab("agents");
          break;
        case "[":
          movePr(-1);
          break;
        case "]":
          movePr(1);
          break;
        case "/":
          (document.querySelector("[data-pr-search]") as HTMLInputElement | null)?.focus();
          break;
        case "j":
          if (fileOrder[pos + 1] !== undefined) {
            setTab("files");
            setActiveFileIdx(fileOrder[pos + 1]);
          }
          break;
        case "k":
          if (pos > 0) {
            setTab("files");
            setActiveFileIdx(fileOrder[pos - 1]);
          }
          break;
        case "n":
          moveThread(1);
          break;
        case "p":
          moveThread(-1);
          break;
        case "v":
          if (tab === "files" && file) toggleViewed(file.new_path);
          else handled = false;
          break;
        case "s":
          setSplitPersist(!split);
          break;
        case "w":
          setWsPersist(!ignoreWs);
          break;
        case "r":
          if (selectedPr?.state === "OPEN") setReviewSignal((x) => x + 1);
          break;
        case "g":
          if (selectedPr) setAgentSignal((x) => x + 1);
          break;
        default:
          handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, files, activeFileIdx, fileOrder, orderedThreads, focusThread, visiblePrs, selectedPr, tab, split, ignoreWs, toggleViewed]);

  /* ---------- render ---------- */

  const queued = drafts.length + replies.length;
  const decision = reviewDecisionLabel(prDetail?.detail.reviewDecision);
  const isOwnPr = Boolean(viewer && prDetail?.detail.author?.login === viewer);
  const tabBtn = (id: PrTab, label: string, count?: number) => (
    <button
      key={id}
      onClick={() => setTab(id)}
      className={`relative min-h-10 md:min-h-0 px-3 py-2 text-xs font-medium ${
        tab === id ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
      }`}
    >
      {label}
      {count != null && count > 0 && <span className="ml-1.5 rounded-full bg-zinc-800 px-1.5 text-[10px] text-zinc-300">{count}</span>}
      {tab === id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded bg-indigo-500" />}
    </button>
  );

  return (
    <div className="flex h-full flex-col md:flex-row overflow-hidden">
      {/* PR list */}
      <div
        className={`${
          mobilePane === "prs" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
        } w-full md:w-80 shrink-0 flex-col md:border-r border-zinc-800 bg-zinc-950/60 overflow-hidden`}
      >
        <PrList
          projects={projects}
          activeProject={activeProject}
          hasRemoteRepo={hasRemoteRepo}
          onSelectProject={(v) => {
            onSelectProjectId(v);
            setSelectedPr(null);
            resetPrState();
          }}
          prState={prState}
          onPrState={setPrState}
          prs={prs}
          loading={prsLoading}
          error={prsError}
          onRefresh={() => refetchPrs()}
          selected={selectedPr}
          onSelect={selectPr}
          filters={filters}
          onFilters={setFilters}
          viewer={viewer}
          activeRuns={activeRuns}
          priorities={priorities}
          sortByPriority={sortByPriority}
          onSortByPriority={(v) => {
            setSortByPriority(v);
            saveLocal(PRIO_SORT_KEY, v);
          }}
        />
      </div>

      {/* Detail */}
      <div className={`${mobilePane === "detail" ? "flex" : "hidden md:flex"} flex-1 min-w-0 flex-col overflow-hidden`}>
        <div className="flex shrink-0 items-center border-b border-zinc-800 px-2 py-1 md:hidden">
          <button
            onClick={() => setMobilePane("prs")}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" /> Pull requests
          </button>
        </div>

        {!hasRemoteRepo && activeProject ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-zinc-500">
            No GitHub repository configured for <span className="mx-1 font-medium text-zinc-300">{activeProject.name}</span>. Select a
            project with a GitHub remote or <code className="mx-1">.blubird/repos.json</code>.
          </div>
        ) : selectedPr && detailError ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-2">
              <div className="flex items-center gap-2 font-semibold text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0" /> Failed to load PR #{selectedPr.number}
              </div>
              <p className="font-mono text-[11px] text-rose-200/80 break-words">
                {detailError instanceof Error ? detailError.message : "gh pr view/diff failed"}
              </p>
              <button
                onClick={() => refetchDetail()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-xs font-medium text-rose-100"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          </div>
        ) : selectedPr && prDetail && activeProject ? (
          <>
            {/* Header */}
            <div className="shrink-0 border-b border-zinc-800 px-3 sm:px-5 pt-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 basis-full sm:basis-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    <span className="min-w-0 break-all font-mono text-zinc-400">
                      {prDetail.github_repo}#{selectedPr.number}
                    </span>
                    {prDetail.detail.isDraft && <span className="rounded bg-zinc-800 px-1.5 text-zinc-400">Draft</span>}
                    {decision && <span className={`rounded border px-1.5 ${decision.cls}`}>{decision.text}</span>}
                  </div>
                  <h1 className="mt-1 text-base font-semibold text-zinc-100 break-words">{prDetail.detail.title}</h1>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                    {prDetail.detail.headRefName} → {prDetail.detail.baseRefName}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <AgentMenu
                    defaultEngine={defaultEngine}
                    defaultPermissionMode={defaultPermissionMode}
                    onLaunch={launchAgent}
                    openSignal={agentSignal}
                    suggestion={agentSuggestion && agentSuggestion.confidence >= 0.6 ? agentSuggestion : null}
                  />
                  {prDetail.detail.state === "OPEN" && (
                    <ReviewPopover queued={queued} isOwnPr={isOwnPr} onSubmit={submitReview} openSignal={reviewSignal} />
                  )}
                  <a
                    href={selectedPr.url}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg border border-zinc-800 p-2.5 md:p-1.5 text-zinc-400 hover:text-zinc-200"
                    title="Open on GitHub"
                    aria-label="Open on GitHub"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>
              </div>
              <div className="mt-2 -mb-px flex items-center overflow-x-auto scrollbar-none">
                {tabBtn("overview", "Overview")}
                {tabBtn("files", "Files", files.length)}
                {tabBtn("agents", "Agents", prRuns.length)}
                <div className="ml-auto flex items-center gap-1">
                  <button
                    onClick={() => refreshAll()}
                    className="hidden md:inline-flex rounded-md p-1.5 text-zinc-500 hover:text-zinc-200"
                    title="Refresh PR"
                    aria-label="Refresh PR"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setShowHelp(true)}
                    className="hidden md:inline-flex rounded-md p-1.5 text-zinc-500 hover:text-zinc-200"
                    title="Keyboard shortcuts (?)"
                    aria-label="Keyboard shortcuts"
                  >
                    <Keyboard className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {notice && (
              <div
                role="status"
                className={`flex items-start gap-2 border-b px-4 py-2 text-xs ${
                  notice.kind === "error" ? "border-rose-500/30 bg-rose-500/10 text-rose-200" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                }`}
              >
                {notice.kind === "error" ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span className="min-w-0 flex-1 break-words">{notice.text}</span>
                <button onClick={() => setNotice(null)} className="shrink-0 p-0.5 opacity-70 hover:opacity-100" aria-label="Dismiss">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {tab === "overview" && (
              <PrOverview
                projectId={activeProject.id}
                prDetail={prDetail}
                onChanged={refreshAll}
                onNotify={notify}
                commentKinds={commentKinds}
                blockingCount={blockingCount}
              />
            )}
            {tab === "files" && (
              <PrFiles
                files={files}
                threads={threads}
                cacheKey={`${prDetail.github_repo}#${selectedPr.number}@${headSha || ""}`}
                activeIdx={activeFileIdx}
                onActiveIdx={(i) => {
                  setActiveFileIdx(i);
                  setFocusThread(null);
                }}
                viewed={viewed}
                onToggleViewed={toggleViewed}
                split={split}
                onSplit={setSplitPersist}
                ignoreWs={ignoreWs}
                onIgnoreWs={setWsPersist}
                drafts={drafts}
                onAddDraft={(d) => setDrafts((prev) => [...prev, { ...d, id: crypto.randomUUID() }])}
                onRemoveDraft={(id) => setDrafts((prev) => prev.filter((x) => x.id !== id))}
                replies={replies}
                onQueueReply={(r) => setReplies((prev) => [...prev, { ...r, id: crypto.randomUUID() }])}
                onRemoveReply={(id) => setReplies((prev) => prev.filter((x) => x.id !== id))}
                onReplyNow={replyNow}
                focusThread={focusThread}
              />
            )}
            {tab === "agents" && <PrAgents runs={prRuns} loading={runsLoading} onOpenRun={onOpenRun} />}
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-zinc-500">
            {detailLoading ? "Loading PR…" : "Select a pull request to review it."}
          </div>
        )}
      </div>

      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
    </div>
  );
}
