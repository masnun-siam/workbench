// @ui-tokens
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Bot, CheckCircle2, Copy, ExternalLink, GitPullRequest, Keyboard, Play, RefreshCw, Sparkles, X } from "lucide-react";
import { api, ApiError } from "../api";
import { setPageContext } from "../lib/pageContext";
import { usePaletteActions, type PaletteCommand } from "../lib/paletteActions";
import { openQuickPrompt } from "../lib/quickPromptDraft";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useShortcut } from "../lib/shortcuts";
import { closeView, setParams, useUrlParam } from "../lib/urlState";
import type { Engine, PermissionMode, ProjectRecord } from "../types";
import { AgentMenu, PR_AGENTS, type LaunchOptions, type PrAgent } from "../components/pr/AgentMenu";
import { PrAgents } from "../components/pr/PrAgents";
import { PrFiles, type DraftInlineComment, type DraftReply } from "../components/pr/PrFiles";
import { applyPrFilters, PrList, sortPrsByPriority, type PrFilters } from "../components/pr/PrList";
import { PrOverview } from "../components/pr/PrOverview";
import { ReviewPopover, type ReviewEvent } from "../components/pr/ReviewPopover";
import { ShortcutsHelp } from "../components/pr/ShortcutsHelp";
import { EmptyState, ErrorState } from "../components/ui/ListState";
import { DetailNotFound, ListDetail } from "../components/ui/ListDetail";
import { IconButton } from "../components/ui/IconButton";
import { PageHeader } from "../components/ui/PageHeader";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tooltip } from "../components/ui/Tooltip";
import {
  buildFileTree,
  buildThreads,
  conversationComments,
  dedupePrs,
  filterFromParam,
  filterToParam,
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

export function PrReviewPage({
  projects,
  selectedProjectId,
  defaultEngine,
  defaultPermissionMode,
  isActive = true,
  onOpenRun,
}: PrReviewPageProps) {
  // The URL is the selection: `pr` (+ `repo`), `view`, `file`, `filter` (D31, FR-11).
  const [prParam, setPrParam] = useUrlParam("pr");
  const [repoParam, setRepoParam] = useUrlParam("repo");
  const [viewParam, setViewParam] = useUrlParam("view");
  const [fileParam, setFileParam] = useUrlParam("file");
  const [filterParam, setFilterParam] = useUrlParam("filter");
  const prNumber = prParam && /^\d+$/.test(prParam) ? Number(prParam) : null;
  const hasSelection = Boolean(prParam);
  const tab: PrTab = viewParam === "files" || viewParam === "agents" ? viewParam : "overview";
  const setTab = (t: PrTab) => setViewParam(t === "overview" ? null : t);

  const [prState, setPrState] = useState("open");
  useEffect(() => {
    setPageContext("pr", prNumber ?? undefined);
  }, [prNumber]);
  const [localFilters, setLocalFilters] = useState({ text: "", author: "", label: "" });
  const urlFlags = useMemo(() => filterFromParam(filterParam), [filterParam]);
  const filters: PrFilters = useMemo(() => ({ ...localFilters, ...urlFlags }), [localFilters, urlFlags]);
  const onFilters = (f: PrFilters) => {
    setLocalFilters({ text: f.text, author: f.author, label: f.label });
    const next = filterToParam(f);
    if (next !== filterToParam(urlFlags)) setFilterParam(next, { push: false });
  };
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
  const launchRun = useAgentLaunch();
  const queryClient = useQueryClient();

  const activeProject = useMemo(
    () =>
      (selectedProjectId ? projects.find((p) => p.id === selectedProjectId) : null) ||
      projects.find((p) => p.github_repo || p.repos_json) ||
      projects[0] ||
      null,
    [projects, selectedProjectId]
  );
  const hasRemoteRepo = Boolean(activeProject?.github_repo || activeProject?.repos_json);

  // Another project: its PR ids do not apply (automatic, so replace). A link that sets the
  // project and the PR together (a github.com PR link) keeps its PR.
  const lastProjectId = useRef<string | null>(null);
  const lastPrSel = useRef<string>("");
  const prSel = `${repoParam ?? ""}#${prParam ?? ""}`;
  useEffect(() => {
    const id = activeProject?.id ?? null;
    if (!id) return;
    if (lastProjectId.current && lastProjectId.current !== id && prSel === lastPrSel.current) {
      setPrParam(null, { push: false });
      setRepoParam(null, { push: false });
      setViewParam(null, { push: false });
      setFileParam(null, { push: false });
    }
    lastProjectId.current = id;
    lastPrSel.current = prSel;
  }, [activeProject?.id, prSel, setPrParam, setRepoParam, setViewParam, setFileParam]);

  // No `pr`: the view keys that belonged to it go too.
  useEffect(() => {
    if (prParam) return;
    if (repoParam) setRepoParam(null, { push: false });
    if (viewParam) setViewParam(null, { push: false });
    if (fileParam) setFileParam(null, { push: false });
  }, [prParam, repoParam, viewParam, fileParam, setRepoParam, setViewParam, setFileParam]);

  // Drafts and notices belong to one PR.
  const selKey = `${repoParam ?? ""}#${prParam ?? ""}`;
  useEffect(() => {
    setDrafts([]);
    setReplies([]);
    setFocusThread(null);
    setNotice(null);
  }, [selKey]);

  const {
    data: rawPrs = [],
    isLoading: prsLoading,
    error: prsError,
    refetch: refetchPrs,
  } = useQuery({
    queryKey: ["project-prs", activeProject?.id, prState],
    queryFn: () => api.projectPrs(activeProject!.id, prState),
    enabled: Boolean(activeProject && hasRemoteRepo),
  });
  const prs = useMemo(() => dedupePrs(rawPrs), [rawPrs]);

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

  // The detail is driven by the URL, not by membership in the list: a PR that is not
  // in the current list (merged while the list shows Open) still opens.
  const listMatch = useMemo(
    () => (prNumber == null ? null : prs.find((p) => p.number === prNumber && (!repoParam || p.github_repo === repoParam)) ?? null),
    [prs, prNumber, repoParam]
  );
  const detailRepo = repoParam || listMatch?.github_repo || undefined;
  const {
    data: prDetail,
    isLoading: detailLoading,
    error: detailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ["pr-detail", activeProject?.id, repoParam, prNumber],
    queryFn: () => api.projectPrDetail(activeProject!.id, prNumber!, detailRepo),
    enabled: Boolean(activeProject && hasRemoteRepo && prNumber != null),
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
  const detailNotFound = detailError instanceof ApiError && detailError.status === 404;

  const selectedPr = useMemo<{ number: number; github_repo: string; url: string } | null>(() => {
    if (prNumber == null) return null;
    if (listMatch) return listMatch;
    if (prDetail) return { number: prDetail.detail.number, github_repo: prDetail.github_repo, url: prDetail.detail.url };
    return null;
  }, [prNumber, listMatch, prDetail]);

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

  const files = useMemo(() => prDetail?.diff_files || [], [prDetail]);
  const threads = useMemo(() => buildThreads(prDetail?.inline_comments || []), [prDetail]);
  const fileOrder = useMemo(() => treeFileOrder(buildFileTree(files)), [files]);
  const headSha = prDetail?.detail.headRefOid;
  const vKey = selectedPr ? viewedKey(selectedPr.github_repo, selectedPr.number, headSha) : "";

  // The open file comes from `file`; without one, the first file in tree order.
  const paramIdx = fileParam ? files.findIndex((f) => f.new_path === fileParam) : -1;
  const activeFileIdx = paramIdx >= 0 ? paramIdx : (fileOrder[0] ?? -1);
  const showFile = (idx: number) => {
    const f = files[idx];
    if (f) setParams({ view: "files", file: f.new_path });
  };

  useEffect(() => {
    setViewed(new Set(vKey ? loadLocal<string[]>(vKey, []) : []));
  }, [vKey]);

  // The automatic first-file pick replaces the history entry.
  useEffect(() => {
    const f = files[activeFileIdx];
    if (tab === "files" && f && fileParam !== f.new_path) setFileParam(f.new_path, { push: false });
  }, [tab, files, activeFileIdx, fileParam, setFileParam]);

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

  // A user pick pushes one history entry carrying pr, repo and a fresh view.
  const selectPr = (pr: { number: number; github_repo: string }) => {
    setParams({ repo: pr.github_repo, view: null, file: null, pr: String(pr.number) });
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
    const prompt = agent.prompt(selectedPr, opts.mode);
    const title = agent.title(selectedPr.number);
    await launchRun({
      title,
      mode: opts.permission_mode,
      skillOrPrompt: agent.skill_id,
      args: prompt,
      repo: selectedPr.github_repo,
      engine: opts.engine,
      start: async (override) => {
        const run = await api.createRun({
          project_id: prProject?.id,
          skill_id: agent.skill_id,
          prompt,
          engine: override ? override.engine : opts.engine,
          ...(override?.model ? { model: override.model } : {}),
          permission_mode: opts.permission_mode,
          title,
          github_repo: selectedPr.github_repo,
          pr_number: selectedPr.number,
        });
        void queryClient.invalidateQueries({ queryKey: ["runs"] });
        return run;
      },
    });
  };

  /* ---------- keyboard ---------- */

  const orderedThreads = useMemo(() => {
    const pathIdx = new Map(files.map((f, i) => [f.new_path, i]));
    return threads
      .filter((t) => pathIdx.has(t.path))
      .map((t) => ({ t, fi: pathIdx.get(t.path)! }))
      .sort((a, b) => fileOrder.indexOf(a.fi) - fileOrder.indexOf(b.fi) || (a.t.line ?? 0) - (b.t.line ?? 0));
  }, [threads, files, fileOrder]);

  // Non-modal popovers (review, agent menu) are role="dialog" too; plain keys must not fire behind them.
  const noPopover = () => !document.querySelector('[role="dialog"]');
  const on = { enabled: isActive, when: noPopover };
  const curFile = files[activeFileIdx];
  const filePos = fileOrder.indexOf(activeFileIdx);
  const moveThread = (delta: number) => {
    if (!orderedThreads.length) return;
    const cur = orderedThreads.findIndex((x) => x.t.rootId === focusThread);
    const nextIdx = cur < 0 ? (delta > 0 ? 0 : orderedThreads.length - 1) : (cur + delta + orderedThreads.length) % orderedThreads.length;
    const next = orderedThreads[nextIdx];
    showFile(next.fi);
    setFocusThread(next.t.rootId);
  };
  const movePr = (delta: number) => {
    if (!visiblePrs.length) return;
    const cur = visiblePrs.findIndex((p) => p.number === selectedPr?.number && p.github_repo === selectedPr?.github_repo);
    const next = visiblePrs[Math.min(visiblePrs.length - 1, Math.max(0, cur + delta))];
    if (next && (next.number !== selectedPr?.number || next.github_repo !== selectedPr?.github_repo)) selectPr(next);
  };
  useShortcut("pr.help", () => setShowHelp((v) => !v), { enabled: isActive });
  useShortcut("pr.tabOverview", () => setTab("overview"), on);
  useShortcut("pr.tabFiles", () => setTab("files"), on);
  useShortcut("pr.tabAgents", () => setTab("agents"), on);
  useShortcut("pr.prevPr", () => movePr(-1), on);
  useShortcut("pr.nextPr", () => movePr(1), on);
  useShortcut("pr.search", () => (document.querySelector("[data-pr-search]") as HTMLInputElement | null)?.focus(), on);
  useShortcut("pr.nextFile", () => { if (fileOrder[filePos + 1] !== undefined) showFile(fileOrder[filePos + 1]); }, on);
  useShortcut("pr.prevFile", () => { if (filePos > 0) showFile(fileOrder[filePos - 1]); }, on);
  useShortcut("pr.nextThread", () => moveThread(1), on);
  useShortcut("pr.prevThread", () => moveThread(-1), on);
  useShortcut("pr.toggleViewed", () => {
    if (tab === "files" && curFile) toggleViewed(curFile.new_path);
    else return false;
  }, on);
  useShortcut("pr.toggleSplit", () => setSplitPersist(!split), on);
  useShortcut("pr.toggleWhitespace", () => setWsPersist(!ignoreWs), on);
  useShortcut("pr.review", () => { if (prDetail?.detail.state === "OPEN") setReviewSignal((x) => x + 1); }, on);
  useShortcut("pr.agentMenu", () => {
    if (selectedPr) setAgentSignal((x) => x + 1);
    else return false;
  }, on);

  /* ---------- render ---------- */

  const queued = drafts.length + replies.length;
  const decision = reviewDecisionLabel(prDetail?.detail.reviewDecision);
  const isOwnPr = Boolean(viewer && prDetail?.detail.author?.login === viewer);

  // Command palette: actions for the PR on screen (⌘⇧K, "On this page").
  const prOpen = prDetail?.detail.state === "OPEN";
  const paletteCommands: PaletteCommand[] = [];
  if (selectedPr && activeProject) {
    const n = selectedPr.number;
    const pid = activeProject.id;
    const repo = selectedPr.github_repo;
    const runAgent = (id: string) => {
      const agent = PR_AGENTS.find((a) => a.id === id);
      if (!agent) return;
      return launchAgent(agent, { engine: defaultEngine, permission_mode: defaultPermissionMode, mode: "simple" });
    };
    const bypass = defaultPermissionMode === "bypass";
    if (prOpen && !isOwnPr) {
      paletteCommands.push({
        id: "pr-approve",
        label: `Approve PR #${n}`,
        sub: queued ? `Also posts ${queued} queued comment(s)` : repo,
        icon: CheckCircle2,
        keywords: "review lgtm accept",
        confirm: `Approve PR #${n}`,
        run: () => submitReview("APPROVE", ""),
      });
    }
    paletteCommands.push(
      {
        id: "pr-rerun",
        label: "Rerun failed checks",
        sub: `CI on #${n}`,
        icon: RefreshCw,
        keywords: "ci github actions retry",
        run: async () => {
          const res = await api.rerunFailedChecks(pid, n, repo);
          notify(res.errors.length ? "error" : "success", res.rerun.length ? `Rerunning ${res.rerun.length} check(s).` : "No failed checks to rerun.");
        },
      },
      {
        id: "pr-grind",
        label: `Grind PR #${n}`,
        sub: `/pr-grind with ${defaultEngine} · ${defaultPermissionMode}`,
        icon: Play,
        keywords: "reviewer loop slack approve",
        confirm: bypass ? `Start pr-grind on #${n} in Bypass mode` : undefined,
        run: () => runAgent("grind"),
        actions: PR_AGENTS.map((a) => ({
          id: a.id,
          label: `${a.label} (${a.hint.split(" — ")[0]})`,
          confirm: bypass ? `Start ${a.label} on #${n} in Bypass mode` : undefined,
          run: () => runAgent(a.id),
        })),
      },
      {
        id: "pr-review-agent",
        label: `Review PR #${n} with an agent`,
        sub: "/blubird:pr-review",
        icon: Bot,
        confirm: bypass ? `Start a review of #${n} in Bypass mode` : undefined,
        run: () => runAgent("review"),
      },
      {
        id: "pr-ask",
        label: "Ask an agent about this PR",
        sub: `Attaches PR #${n} as context`,
        icon: Sparkles,
        run: () => openQuickPrompt({ attachContext: true }),
      },
      {
        id: "pr-copy",
        label: "Copy PR link",
        sub: selectedPr.url,
        icon: Copy,
        run: async () => {
          await navigator.clipboard.writeText(selectedPr.url);
          notify("success", "Link copied.");
        },
      },
      {
        id: "pr-github",
        label: "Open on GitHub",
        sub: selectedPr.url,
        icon: ExternalLink,
        run: () => window.open(selectedPr.url, "_blank", "noopener,noreferrer"),
      },
    );
  }
  usePaletteActions("page", paletteCommands, isActive);
  const tabBtn = (id: PrTab, label: string, count?: number) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      aria-current={tab === id ? "true" : undefined}
      className={`relative hit-target px-3 py-2 text-caption font-medium ${
        tab === id ? "text-fg" : "text-fg-muted hover:text-fg"
      }`}
    >
      {label}
      {count != null && count > 0 && <span className="ml-1.5 rounded-full bg-line px-1.5 text-caption text-fg-muted">{count}</span>}
      {tab === id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded bg-accent" />}
    </button>
  );

  const list = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface/60">
      <PrList
        projects={projects}
        activeProject={activeProject}
        hasRemoteRepo={hasRemoteRepo}
        onSelectProject={() => {}}
        prState={prState}
        onPrState={(st) => {
          setPrState(st);
          // The selected PR belongs to the other list: close its detail (a user pick, so push).
          if (prParam) setParams({ pr: null, repo: null, view: null, file: null });
        }}
        prs={prs}
        loading={prsLoading}
        error={prsError}
        onRefresh={() => refetchPrs()}
        selected={selectedPr}
        onSelect={selectPr}
        filters={filters}
        onFilters={onFilters}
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
  );

  const detail = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {!hasRemoteRepo && activeProject ? (
        <div className="flex h-full items-center justify-center p-6 text-center text-caption text-fg-muted">
          No GitHub repository configured for <span className="mx-1 font-medium text-fg">{activeProject.name}</span>. Select a
          project with a GitHub remote or <code className="mx-1">.blubird/repos.json</code>.
        </div>
      ) : hasSelection && (prNumber == null || detailNotFound) ? (
        <DetailNotFound what="Pull request" id={prNumber != null ? `#${prNumber}` : (prParam ?? "")} onBack={() => closeView("pr")} />
      ) : prNumber != null && detailError ? (
        <div className="flex h-full items-center justify-center p-6">
          <ErrorState message={`Couldn't load PR #${prNumber}. Try again in a moment.`} onRetry={() => refetchDetail()} />
        </div>
      ) : selectedPr && prDetail && activeProject ? (
        <>
          {/* Header */}
          <div className="shrink-0 border-b border-line px-3 sm:px-5 pt-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-full sm:basis-0">
                <div className="flex flex-wrap items-center gap-1.5 text-caption">
                  <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                  <span className="min-w-0 break-all font-mono text-fg-muted">
                    {prDetail.github_repo}#{selectedPr.number}
                  </span>
                  {prDetail.detail.isDraft && <span className="rounded bg-line px-1.5 text-fg-muted">Draft</span>}
                  {decision && <span className={`rounded border px-1.5 ${decision.cls}`}>{decision.text}</span>}
                </div>
                <h2 className="mt-1 text-heading font-semibold text-fg break-words">{prDetail.detail.title}</h2>
                <div className="mt-0.5 break-all font-mono text-caption text-fg-muted">
                  {prDetail.detail.headRefName} → {prDetail.detail.baseRefName}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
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
                <Tooltip content="Open on GitHub" describe={false}>
                  <a
                    href={selectedPr.url}
                    target="_blank"
                    rel="noreferrer"
                    data-external
                    className="control inline-flex items-center justify-center rounded-lg border border-line text-fg-muted hover:text-fg"
                    aria-label="Open on GitHub"
                  >
                    <ExternalLink className="h-4 w-4" aria-hidden />
                  </a>
                </Tooltip>
              </div>
            </div>
            <div className="mt-2 -mb-px flex items-center overflow-x-auto scrollbar-none">
              {tabBtn("overview", "Overview")}
              {tabBtn("files", "Files", files.length)}
              {tabBtn("agents", "Agents", prRuns.length)}
              <div className="ml-auto flex items-center gap-1">
                <IconButton label="Refresh PR" onClick={() => refreshAll()}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
                <IconButton label="Keyboard shortcuts (?)" onClick={() => setShowHelp(true)} className="hidden md:inline-flex">
                  <Keyboard className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            </div>
          </div>

          {notice && (
            <div
              role="status"
              className={`flex items-start gap-2 border-b px-4 py-2 text-caption ${
                notice.kind === "error" ? "border-danger/30 bg-danger/10 text-danger" : "border-success/30 bg-success/10 text-success"
              }`}
            >
              {notice.kind === "error" ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
              <span className="min-w-0 flex-1 break-words">{notice.text}</span>
              <IconButton label="Dismiss" onClick={() => setNotice(null)}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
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
                setFocusThread(null);
                const f = files[i];
                if (f) setFileParam(f.new_path);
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
      ) : prNumber != null && detailLoading ? (
        <ListSkeleton rows={4} label="Loading PR…" />
      ) : (
        <EmptyState title="Select a pull request" body="Pick one from the list to review it." />
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <PageHeader title="PR Review" hideTitle />
      <div className="min-h-0 flex-1">
        <ListDetail
          list={list}
          detail={detail}
          hasSelection={hasSelection}
          onBack={() => closeView("pr")}
          listLabel="Pull requests"
          collapsible={{ key: "pr-list" }}
        />
      </div>
      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
    </div>
  );
}
