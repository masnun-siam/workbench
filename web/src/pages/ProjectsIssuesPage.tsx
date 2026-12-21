// @ui-tokens
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { ProjectLocations } from "../components/ProjectLocations";
import { ProjectTransferDialog } from "../components/ProjectTransferDialog";
import { HostNote, HostPicker } from "../components/HostPicker";
import { isRemoteOnlyProject, useLaunchHost } from "../lib/hosts";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Edit2,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Layers,
  MoreHorizontal,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
  Engine,
  GitHubIssue,
  PermissionMode,
  ProjectEpicSummary,
  ProjectRecord,
  RunRecord,
  SkillSummary,
} from "../types";
import SearchableSelect from "../components/SearchableSelect";
import { filterIssues, formatIssueParam, nextStepFor, parseIssueParam } from "../lib/issueFlow";
import { extractProductRepoSlugs } from "../lib/projectRepos";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useUrlParam, closeView } from "../lib/urlState";
import { useListNav } from "../lib/shortcuts/useListNav";
import { IssueDetailDrawer } from "../components/IssueDetailDrawer";
import { ProjectSummaryPanel } from "../components/ProjectSummaryPanel";
import { Dialog } from "../components/ui/Dialog";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { ListDetail } from "../components/ui/ListDetail";
import { Menu } from "../components/ui/Menu";
import { NumberInput } from "../components/ui/NumberInput";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { PermissionModeSelect } from "../components/ui/PermissionModeSelect";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tabs } from "../components/ui/Tabs";
import { AgentPicker } from "../components/AgentPicker";
import { choiceFields, type AgentChoice } from "../lib/agents";


const GitPanel = lazy(() => import("./GitPanel").then((m) => ({ default: m.GitPanel })));
interface ProjectsIssuesPageProps {
  projects: ProjectRecord[];
  skills: SkillSummary[];
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  defaultMaxParallel: number;
  onProjectsChanged: () => void;
  onBatchDispatched: (firstRunId?: string) => void;
  onOpenCoordinator?: () => void;
  onOpenPrReview?: () => void;
  onOpenPty?: (ptyId: string) => void;
  onOpenRun?: (runId: string) => void;
  isActive?: boolean;
}

const STEP_ICON: Record<string, typeof Wrench> = {
  "blubird:implement-issue": Wrench,
  "blubird:reproduce-bug": Search,
  "blubird:refine-issues": Sparkles,
  "blubird:project-coordinator": Radio,
};

const CHIP = "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption";
const CHIP_NEUTRAL = `${CHIP} border-line bg-line/60 text-fg`;
const CHIP_OUTLINE = `${CHIP} rounded-full border-line px-2 text-fg-muted`;
const CHIP_AMBER = `${CHIP} border-warning/30 bg-warning/10 text-warning`;

const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

const BTN = "control inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 text-caption font-medium";
const BTN_PLAIN = `${BTN} border-line bg-raised text-fg hover:bg-line`;
const BTN_PRIMARY = `${BTN} border-transparent bg-accent text-surface hover:bg-accent/90 disabled:opacity-50`;

export function ProjectsIssuesPage({
  projects,
  skills,
  selectedProjectId,
  onSelectProjectId,
  defaultEngine,
  defaultPermissionMode,
  defaultMaxParallel,
  onProjectsChanged,
  onBatchDispatched,
  onOpenCoordinator,
  onOpenPty,
  onOpenRun,
  isActive = true,
}: ProjectsIssuesPageProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const launch = useAgentLaunch();
  const [view, setView] = useUrlParam("view");
  const [issueParam, setIssueParam] = useUrlParam("issue");
  const rightTab: "summary" | "issues" | "git" = view === "issues" || view === "git" ? view : "summary";

  const [epicFilter, setEpicFilter] = useState<ProjectEpicSummary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const [projectQuery, setProjectQuery] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [addPath, setAddPath] = useState("");
  const [addName, setAddName] = useState("");
  const [addRepo, setAddRepo] = useState("");
  const [addError, setAddError] = useState("");
  const [addPathError, setAddPathError] = useState("");
  const [adding, setAdding] = useState(false);
  const addPathRef = useRef<HTMLInputElement>(null);

  // Rename state
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [mutatingProject, setMutatingProject] = useState(false);

  const [issueState, setIssueState] = useState("open");
  const [issueSearch, setIssueSearch] = useState("");
  const [repoFilter, setRepoFilter] = useState("");
  const [selectedIssues, setSelectedIssues] = useState<Record<string, GitHubIssue>>({});

  // Batch Dispatch Dialog state
  const [showDispatch, setShowDispatch] = useState(false);
  const [dispatchAgent, setDispatchAgent] = useState<AgentChoice>({ engine: defaultEngine });
  const dispatchEngine = dispatchAgent.engine;
  const [dispatchPerm, setDispatchPerm] =
    useState<PermissionMode>(defaultPermissionMode);
  const [dispatchSkill, setDispatchSkill] = useState("blubird:implement-issue");
  const [dispatchParallel, setDispatchParallel] = useState(defaultMaxParallel);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchError, setDispatchError] = useState("");
  const [skipNotReady, setSkipNotReady] = useState(true);
  /** The server refused the batch as not refined (409): offer "Dispatch anyway". */
  const [dispatchRefused, setDispatchRefused] = useState(false);
  const [stepBusy, setStepBusy] = useState<string | null>(null);
  const touchedEngineRef = useRef(false);
  const touchedPermRef = useRef(false);
  const touchedParallelRef = useRef(false);

  useEffect(() => {
    if (!touchedEngineRef.current) setDispatchAgent({ engine: defaultEngine });
  }, [defaultEngine]);

  useEffect(() => {
    if (!touchedPermRef.current) setDispatchPerm(defaultPermissionMode);
  }, [defaultPermissionMode]);

  useEffect(() => {
    if (!touchedParallelRef.current) setDispatchParallel(defaultMaxParallel);
  }, [defaultMaxParallel]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || projects[0] || null,
    [projects, selectedProjectId]
  );

  const launchHost = useLaunchHost(selectedProject, dispatchEngine);

  const productRepos = useMemo(
    () => extractProductRepoSlugs(selectedProject?.repos_json),
    [selectedProject?.repos_json]
  );

  // A different project: its filters and open issue do not carry over. The first run
  // keeps what the URL says (a deep link opens that issue).
  // A link that sets the project and the issue together (a github.com issue link) keeps its issue.
  const lastProjectRef = useRef<string | null>(null);
  const lastIssueRef = useRef<string | null>(issueParam);
  useEffect(() => {
    const id = selectedProject?.id ?? null;
    const before = lastProjectRef.current;
    const issueBefore = lastIssueRef.current;
    lastProjectRef.current = id;
    lastIssueRef.current = issueParam;
    if (before === id) return;
    setRepoFilter("");
    setRenaming(false);
    setEpicFilter(null);
    if (before !== null && issueParam === issueBefore) setIssueParam(null, { push: false });
  }, [selectedProject?.id, issueParam, setIssueParam]);

  const { data: gitStatus } = useQuery({
    queryKey: ["project-git-status", selectedProject?.id],
    queryFn: () => api.projectGitStatus(selectedProject!.id),
    enabled: Boolean(selectedProject) && !isRemoteOnlyProject(selectedProject),
  });

  const hasRemoteRepo = Boolean(
    selectedProject?.github_repo || selectedProject?.repos_json
  );

  const {
    data: issuesPage,
    isLoading: issuesLoading,
    isError: issuesIsError,
    error: issuesError,
    refetch: refetchIssues,
  } = useQuery({
    queryKey: ["project-issues", selectedProject?.id, issueState, repoFilter],
    queryFn: () =>
      api.projectIssuesPage(selectedProject!.id, {
        state: issueState,
        repo: repoFilter || undefined,
      }),
    enabled: Boolean(selectedProject && hasRemoteRepo),
  });
  const issues = useMemo(() => issuesPage?.issues ?? [], [issuesPage]);
  const truncated = issuesPage?.truncated ?? false;

  // jev readiness chips: advisory, loaded after the list; errors and "jev off" (empty map) show nothing.
  const { data: readiness = {} } = useQuery({
    queryKey: ["issues-readiness", selectedProject?.id, issueState, repoFilter, issues.length],
    queryFn: () =>
      api.issuesReadiness(selectedProject!.id, {
        state: issueState,
        repo: repoFilter || undefined,
      }),
    enabled: Boolean(selectedProject && hasRemoteRepo) && issues.length > 0 && issueState === "open",
    staleTime: 5 * 60_000,
    retry: false,
  });

  const filteredIssues = useMemo(
    () => filterIssues(issues, issueSearch, epicFilter),
    [issues, issueSearch, epicFilter]
  );

  const spansRepos = useMemo(() => new Set(issues.map((i) => i.github_repo)).size > 1, [issues]);

  const visibleProjects = useMemo(() => {
    const q = projectQuery.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => `${p.name} ${p.github_repo ?? ""} ${p.path}`.toLowerCase().includes(q));
  }, [projects, projectQuery]);

  const openIssue = (repo: string, number: number, push = true) =>
    setIssueParam(formatIssueParam(repo, number), { push });
  const closeIssue = () => closeView("issue");
  const parsedIssue = issueParam ? parseIssueParam(issueParam, selectedProject?.github_repo) : null;

  const issueSearchRef = useRef<HTMLInputElement>(null);
  const issueKey = (i: { github_repo: string; number: number }) => `${i.github_repo}#${i.number}`;
  const { rowProps: issueRowProps } = useListNav({
    listKey: "projects-issues",
    items: rightTab === "issues" ? filteredIssues : [],
    getId: issueKey,
    enabled: isActive && !issueParam,
    onOpen: (id) => {
      const i = filteredIssues.find((x) => issueKey(x) === id);
      if (i) openIssue(i.github_repo, i.number);
    },
    searchRef: issueSearchRef,
  });

  const handleScan = async () => {
    setScanning(true);
    setActionError("");
    try {
      await api.scanProjects(undefined, { includeHosts: true });
      onProjectsChanged();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to scan workspace roots");
    } finally {
      setScanning(false);
    }
  };

  const handleAddProject = async () => {
    setAddError("");
    if (!addPath.trim()) {
      setAddPathError("Enter the folder path of the project.");
      addPathRef.current?.focus();
      return;
    }
    setAddPathError("");
    setAdding(true);
    try {
      const created = await api.createProject({
        path: addPath.trim(),
        name: addName || undefined,
        github_repo: addRepo || undefined,
      });
      onProjectsChanged();
      onSelectProjectId(created.id);
      setShowAddModal(false);
      setAddPath("");
      setAddName("");
      setAddRepo("");
      setView("summary");
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "Failed to add project");
    } finally {
      setAdding(false);
    }
  };

  const handleTogglePin = async (proj: ProjectRecord) => {
    setActionError("");
    setMutatingProject(true);
    try {
      await api.updateProject(proj.id, { pinned: proj.pinned === 0 });
      onProjectsChanged();
      if (proj.pinned > 0) {
        toast.undo({
          message: `Unpinned ${proj.name}`,
          onUndo: async () => {
            await api.updateProject(proj.id, { pinned: true });
            onProjectsChanged();
          },
        });
      }
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to update project pin");
    } finally {
      setMutatingProject(false);
    }
  };

  const handleRenameProject = async () => {
    if (!selectedProject || !renameValue.trim() || mutatingProject) return;
    setActionError("");
    setMutatingProject(true);
    try {
      await api.updateProject(selectedProject.id, { name: renameValue.trim() });
      setRenaming(false);
      onProjectsChanged();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to rename project");
    } finally {
      setMutatingProject(false);
    }
  };

  const handleRemoveProject = (proj: ProjectRecord) => {
    void confirm({
      title: "Remove project",
      target: proj.name,
      body: "Removes it from Workbench. Files on disk are not deleted.",
      confirmLabel: "Remove",
      danger: true,
      onConfirm: async () => {
        await api.deleteProject(proj.id);
        if (selectedProjectId === proj.id) {
          const remaining = projects.filter((p) => p.id !== proj.id);
          onSelectProjectId(remaining[0]?.id || "");
        }
        onProjectsChanged();
        setView(null, { push: false });
      },
    });
  };

  const toggleIssue = (issue: GitHubIssue) => {
    const key = `${issue.github_repo}#${issue.number}`;
    setSelectedIssues((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = issue;
      return next;
    });
  };

  const selectedList = Object.values(selectedIssues);
  const shownSelected = filteredIssues.filter((i) => selectedIssues[`${i.github_repo}#${i.number}`]).length;
  const allShownSelected = filteredIssues.length > 0 && shownSelected === filteredIssues.length;
  const toggleAllShown = () => {
    setSelectedIssues((prev) => {
      const next = { ...prev };
      for (const i of filteredIssues) {
        const key = `${i.github_repo}#${i.number}`;
        if (allShownSelected) delete next[key];
        else next[key] = i;
      }
      return next;
    });
  };

  // implement-issue only starts on refined, Ready issues (PLAYBOOK flow 3); flag the rest.
  const gateImplement = dispatchSkill === "blubird:implement-issue";
  const notReady = gateImplement ? selectedList.filter((i) => nextStepFor(i).verdict !== "ok") : [];
  const toDispatch = gateImplement && skipNotReady ? selectedList.filter((i) => nextStepFor(i).verdict === "ok") : selectedList;

  // The product's Documentation Repo, where coordinators and docs-side skills run.
  const docsProject =
    selectedProject?.kind === "product_docs"
      ? selectedProject
      : projects.find((p) => p.kind === "product_docs" && p.id === selectedProject?.parent_product_id) ?? null;

  const runNextStep = async (issue: GitHubIssue) => {
    const step = nextStepFor(issue);
    if (!step.skill) return;
    const key = `${issue.github_repo}#${issue.number}`;
    if (step.where === "docs" && !docsProject) {
      setActionError("No Documentation Repo for this product: add or discover it first.");
      return;
    }
    setStepBusy(key);
    setActionError("");
    try {
      await launch({
        title: `${step.label} #${issue.number}`,
        mode: dispatchPerm,
        skillOrPrompt: `/${step.skill}`,
        args: step.where === "docs" ? `#${issue.number}` : `${issue.github_repo}#${issue.number}`,
        repo: step.where === "docs" ? docsProject?.name : issue.github_repo,
        engine: dispatchEngine,
        start: async (override): Promise<RunRecord> => {
          const eng = override ? override.engine : dispatchEngine;
          const model = override?.model;
          if (step.where === "docs" && docsProject) {
            return api.createRun({
              project_id: docsProject.id,
              skill_id: step.skill!,
              prompt: `#${issue.number}`,
              engine: eng,
              ...(override ? { model } : choiceFields(dispatchAgent)),
              permission_mode: dispatchPerm,
              title: `${step.label} #${issue.number} · ${docsProject.name}`,
            });
          }
          const res = await api.dispatchBatch({
            project_id: selectedProject?.id,
            skill_id: step.skill!,
            engine: eng,
            ...(override ? { model } : choiceFields(dispatchAgent)),
            permission_mode: dispatchPerm,
            max_parallel: 1,
            issues: [{ number: issue.number, title: issue.title, github_repo: issue.github_repo }],
            host: launchHost.host,
          });
          return res.runs[0];
        },
      });
    } finally {
      setStepBusy(null);
    }
  };

  const handleDispatch = async (force = false) => {
    if (toDispatch.length === 0 || dispatching) return;
    setDispatching(true);
    setDispatchError("");
    setDispatchRefused(false);
    try {
      const run = await launch({
        title: `${toDispatch.length} issue${toDispatch.length === 1 ? "" : "s"} with /${dispatchSkill}`,
        mode: dispatchPerm,
        skillOrPrompt: `/${dispatchSkill}`,
        args: toDispatch.map((i) => `#${i.number}`).join(", "),
        repo: selectedProject?.name,
        engine: dispatchEngine,
        start: async () => {
          try {
            const res = await api.dispatchBatch({
              project_id: selectedProject?.id,
              skill_id: dispatchSkill,
              engine: dispatchEngine,
              ...choiceFields(dispatchAgent),
              permission_mode: dispatchPerm,
              max_parallel: dispatchParallel,
              issues: toDispatch.map((i) => ({
                number: i.number,
                title: i.title,
                github_repo: i.github_repo,
              })),
              force: force || undefined,
              host: launchHost.host,
            });
            return res.runs[0];
          } catch (e) {
            setDispatchRefused(e instanceof ApiError && e.status === 409 && /refine-issues/.test(e.message));
            setDispatchError(e instanceof Error ? e.message : "Failed to dispatch batch");
            throw e;
          }
        },
      });
      if (run) {
        setSelectedIssues({});
        setShowDispatch(false);
      }
    } finally {
      setDispatching(false);
    }
  };

  const openDispatch = () => {
    setDispatchError("");
    setDispatchRefused(false);
    setShowDispatch(true);
  };

  /* ---------- project list ---------- */

  const list = (
    <>
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <h2 className="text-body font-semibold text-fg">
          Projects ({projects.length})
        </h2>
        <div className="flex items-center gap-1">
          <IconButton label="Scan workspace roots" onClick={handleScan} disabled={scanning}>
            <RefreshCw className={`h-4 w-4 ${scanning ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
          <IconButton label="Register project manually" onClick={() => setShowAddModal(true)}>
            <Plus className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
      </div>

      {projects.length > 0 && (
        <div className="border-b border-line px-3 py-2">
          <Field label="Filter projects">
            <input
              value={projectQuery}
              onChange={(e) => setProjectQuery(e.target.value)}
              placeholder="Filter projects"
              className="control w-full rounded-lg border border-line bg-raised px-3 text-body text-fg placeholder:text-fg-muted"
            />
          </Field>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {projects.length === 0 ? (
          <EmptyState
            title="No projects yet"
            body="A project is a code folder Workbench knows about. Issues, runs and Make targets are scoped to one."
            action={
              <button type="button" onClick={handleScan} disabled={scanning} className={BTN_PLAIN}>
                Scan workspace roots
              </button>
            }
          />
        ) : visibleProjects.length === 0 ? (
          <NoResults query={projectQuery} onClear={() => setProjectQuery("")} />
        ) : (
          visibleProjects.map((p) => {
            const active = selectedProject?.id === p.id;
            const dupOf = p.duplicate_of ? projects.find((x) => x.id === p.duplicate_of) : null;
            return (
              <button
                key={p.id}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  onSelectProjectId(p.id);
                  setSelectedIssues({});
                  setView("summary");
                  toast.info(`Project set to ${p.name}`);
                }}
                className={`block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2 text-left transition-colors ${
                  active
                    ? "border-accent/30 bg-accent/20 text-fg"
                    : "border-transparent text-fg hover:bg-raised"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-body font-medium">
                    {p.kind === "product_docs" ? (
                      <Layers className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                    ) : (
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                    )}
                    <span className="truncate">{p.name}</span>
                  </span>
                  {p.pinned > 0 && <Pin className="h-3 w-3 shrink-0 fill-current text-warning" aria-label="Pinned" />}
                </span>
                <span className="mt-0.5 block truncate font-mono text-caption text-fg-muted">
                  {p.github_repo || p.path}
                </span>
                {dupOf && (
                  <span className={`${CHIP_AMBER} mt-1`}>
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="truncate">Same repo as {dupOf.name}</span>
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </>
  );

  /* ---------- issues tab ---------- */

  const issuesBadge = hasRemoteRepo && !issuesLoading && issuesPage ? `${issues.length}${truncated ? "+" : ""}` : null;

  const issuesPane = (
    <>
      <div className="flex flex-wrap items-end gap-2 border-b border-line bg-surface/40 px-3 py-2.5 sm:px-6">
        {epicFilter && (
          <span className={`${CHIP} self-center rounded-full border-accent/40 bg-accent/15 px-2.5 py-1 font-medium text-accent`}>
            <Layers className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">
              Epic #{epicFilter.number}: {epicFilter.title}
            </span>
            <button
              type="button"
              onClick={() => setEpicFilter(null)}
              className="ml-0.5 shrink-0 rounded-full p-0.5 hover:bg-accent/30"
              aria-label="Clear epic filter"
              title="Clear epic filter"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        )}
        <Field label="Filter issues" className="min-w-0 flex-1 basis-full sm:basis-auto sm:max-w-sm">
          <input
            ref={issueSearchRef}
            value={issueSearch}
            onChange={(e) => setIssueSearch(e.target.value)}
            placeholder="Filter issues"
            className="control w-full rounded-lg border border-line bg-raised px-3 text-body text-fg placeholder:text-fg-muted"
          />
        </Field>
        {productRepos.length > 0 && (
          <div className="space-y-1">
            <span className="block text-caption font-medium text-fg">Repository</span>
            <SearchableSelect
              value={repoFilter}
              onChange={setRepoFilter}
              searchPlaceholder="Search repos…"
              className="max-w-full"
              options={[
                { value: "", label: `All repos (${productRepos.length})` },
                ...productRepos.map((slug) => ({ value: slug, label: slug })),
              ]}
            />
          </div>
        )}
        <Field label="State">
          <Select
            value={issueState}
            onChange={(e) => setIssueState(e.target.value)}
            className="rounded-lg border border-line bg-raised px-2.5 text-body text-fg"
          >
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </Select>
        </Field>
        <button type="button" onClick={() => refetchIssues()} className={BTN_PLAIN}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Refresh
        </button>
      </div>

      <div className={`p-3 sm:p-6 ${selectedList.length > 0 ? "pb-2" : ""}`}>
        {!hasRemoteRepo ? (
          <EmptyState title="This project has no GitHub remote configured." />
        ) : issuesLoading ? (
          <ListSkeleton rows={6} label="Loading issues…" />
        ) : issuesIsError ? (
          <div>
            <ErrorState message="Could not load issues from GitHub." onRetry={() => refetchIssues()} />
            <details className="mx-auto max-w-lg px-4 text-caption text-fg-muted">
              <summary className="cursor-pointer">Details</summary>
              <p className="mt-1 whitespace-pre-wrap break-words font-mono">
                {issuesError instanceof Error ? issuesError.message : "gh issue list failed"}
              </p>
            </details>
          </div>
        ) : filteredIssues.length === 0 ? (
          issueSearch.trim() ? (
            <NoResults query={issueSearch.trim()} onClear={() => setIssueSearch("")} />
          ) : (
            <EmptyState title="No issues to show" body="No issues match the current state and filters." />
          )
        ) : (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="hit-target inline-flex items-center gap-2 text-caption text-fg">
                <input
                  type="checkbox"
                  checked={allShownSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = shownSelected > 0 && !allShownSelected;
                  }}
                  onChange={toggleAllShown}
                  className="h-4 w-4 shrink-0 rounded border-line bg-raised accent-accent"
                />
                Select all shown
              </label>
              <p className="text-caption text-fg-muted">Indigo: ready to implement. Amber: needs prep first.</p>
            </div>
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised/40">
              {filteredIssues.map((issue) => {
                const key = `${issue.github_repo}#${issue.number}`;
                const checked = Boolean(selectedIssues[key]);
                const step = nextStepFor(issue);
                const StepIcon = step.skill ? (STEP_ICON[step.skill] ?? Wrench) : Wrench;
                const r = readiness[key];
                const blocked = !step.skill && step.verdict.startsWith("not-ready");
                return (
                  <li
                    key={key}
                    {...issueRowProps(key)}
                    className={`flex flex-col gap-2 px-3 py-3 hover:bg-line/40 sm:flex-row sm:items-start sm:justify-between sm:gap-3 sm:px-4 ${
                      checked ? "bg-accent/10" : ""
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-3 sm:flex-1">
                      <label className="hit-target -m-1.5 inline-flex shrink-0 items-center justify-center">
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`Select ${spansRepos ? `${issue.github_repo}` : ""}#${issue.number}`}
                          onChange={() => toggleIssue(issue)}
                          className="h-5 w-5 shrink-0 rounded border-line bg-raised accent-accent md:h-4 md:w-4"
                        />
                      </label>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-baseline gap-0.5 font-mono text-caption text-fg-muted">
                          <span className="min-w-0 truncate">{issue.github_repo}</span>
                          <span className="shrink-0 whitespace-nowrap">#{issue.number}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => openIssue(issue.github_repo, issue.number)}
                          className="hit-target mt-0.5 block text-left text-body font-medium text-fg break-words hover:text-accent hover:underline"
                          title="View issue details"
                        >
                          {issue.title}
                        </button>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {step.board && <span className={CHIP_NEUTRAL}>{titleCase(step.board)}</span>}
                          {r && (
                            <span
                              className={`${CHIP} ${
                                r.level === 0
                                  ? "border-danger/30 bg-danger/10 text-danger"
                                  : r.level === 1
                                    ? "border-warning/30 bg-warning/10 text-warning"
                                    : "border-success/30 bg-success/10 text-success"
                              }`}
                              title={`jev ${r.confidence.toFixed(2)} · readiness ${r.score.toFixed(1)}/3${r.level === 0 ? " · try /blubird:refine-issues" : ""}`}
                            >
                              {r.label}
                            </span>
                          )}
                          {issue.coordinator_claimed && (
                            <span
                              className={CHIP_AMBER}
                              title="Claimed by an active terminal coordinator-plus run"
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                              In coordinator-plus
                            </span>
                          )}
                          {blocked && (
                            <span className={CHIP_AMBER} title={step.reason}>
                              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                              {step.reason.split(":")[0]}
                            </span>
                          )}
                          {issue.labels.map((lbl, idx) => (
                            <span key={idx} className={CHIP_OUTLINE}>
                              {lbl.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-8 sm:justify-end sm:pl-0">
                      {step.skill ? (
                        <>
                          <button
                            type="button"
                            disabled={stepBusy !== null || issue.coordinator_claimed}
                            onClick={() => runNextStep(issue)}
                            title={`${step.reason} → /${step.skill} ${step.where === "docs" ? "#" : ""}${issue.number}${step.where === "docs" ? " in the docs repo" : ""}`}
                            className={`${BTN} disabled:opacity-40 ${
                              step.verdict === "ok" || step.verdict === "epic"
                                ? "border-accent/40 bg-accent/15 text-accent hover:bg-accent/25"
                                : "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20"
                            }`}
                          >
                            <StepIcon className="h-3.5 w-3.5 shrink-0" aria-hidden /> {step.label}
                          </button>
                          <PermissionModeChip mode={dispatchPerm} />
                        </>
                      ) : (
                        !blocked &&
                        step.verdict !== "done" && (
                          <span className="text-caption text-fg-muted" title={step.reason}>
                            {step.reason.split(":")[0]}
                          </span>
                        )
                      )}
                      <a
                        href={issue.url}
                        target="_blank"
                        rel="noreferrer"
                        data-external
                        className="control inline-flex items-center justify-center rounded-lg text-fg-muted hover:bg-line hover:text-fg"
                        aria-label={`Open #${issue.number} on GitHub`}
                        title="Open on GitHub"
                      >
                        <ExternalLink className="h-4 w-4" aria-hidden />
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </>
  );

  /* ---------- detail ---------- */

  const detail = selectedProject ? (
    <div className="flex min-h-0 flex-1 flex-col">
      {actionError && (
        <div className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger/10 px-4 py-2 text-caption text-danger">
          <span className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="break-words">{actionError}</span>
          </span>
          <IconButton label="Dismiss error" onClick={() => setActionError("")}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-3 py-3 sm:px-6 sm:py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {renaming ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    autoFocus
                    aria-label="Project name"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRenameProject();
                      if (e.key === "Escape") setRenaming(false);
                    }}
                    className="control min-w-0 max-w-full rounded-md border border-accent bg-surface px-2.5 text-body font-semibold text-fg"
                  />
                  <button
                    type="button"
                    disabled={mutatingProject || !renameValue.trim()}
                    onClick={handleRenameProject}
                    className={BTN_PRIMARY}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden /> Save
                  </button>
                  <button type="button" onClick={() => setRenaming(false)} className={BTN_PLAIN}>
                    Cancel
                  </button>
                </div>
              ) : (
                <h2 className="min-w-0 break-words text-heading font-semibold text-fg">{selectedProject.name}</h2>
              )}
              {selectedProject.kind === "product_docs" && (
                <span className={CHIP_AMBER}>Product Docs (.blubird/repos.json)</span>
              )}
              {isRemoteOnlyProject(selectedProject) && (
                <span className={CHIP_NEUTRAL} title="This project only exists on another machine">
                  remote
                </span>
              )}
              {gitStatus && (
                <span className={`${CHIP_NEUTRAL} font-mono`}>
                  <GitBranch className="h-3 w-3 shrink-0 text-accent" aria-hidden />
                  <span className="whitespace-nowrap">{gitStatus.branch}</span>
                  {gitStatus.dirty_count > 0 && (
                    <span className="whitespace-nowrap text-warning">· {gitStatus.dirty_count} dirty</span>
                  )}
                  {gitStatus.worktrees.length > 1 && (
                    <span className="whitespace-nowrap text-fg-muted">· {gitStatus.worktrees.length} worktrees</span>
                  )}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate font-mono text-caption text-fg-muted" title={selectedProject.path}>
              {selectedProject.path}
            </p>
            <ProjectLocations project={selectedProject} />
          </div>

          <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
            <button
              type="button"
              disabled={mutatingProject}
              aria-pressed={selectedProject.pinned > 0}
              onClick={() => handleTogglePin(selectedProject)}
              className={`${BTN} whitespace-nowrap transition-colors ${
                selectedProject.pinned > 0
                  ? "border-warning/40 bg-warning/15 text-warning hover:bg-warning/25"
                  : "border-line bg-raised text-fg hover:bg-line"
              }`}
              title={selectedProject.pinned > 0 ? "Unpin project" : "Pin project"}
            >
              <Pin className={`h-3.5 w-3.5 ${selectedProject.pinned > 0 ? "fill-current" : ""}`} aria-hidden />
              Pin
            </button>
            <button
              type="button"
              disabled={mutatingProject}
              onClick={() => {
                setRenameValue(selectedProject.name);
                setRenaming(true);
              }}
              className={`${BTN_PLAIN} whitespace-nowrap`}
              title="Rename project"
            >
              <Edit2 className="h-3.5 w-3.5" aria-hidden /> Rename
            </button>
            <Menu
              label="More project actions"
              trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />}
              items={[
                {
                  label: "Copy / move to machine…",
                  icon: <Server className="h-3.5 w-3.5" aria-hidden />,
                  onSelect: () => setTransferOpen(true),
                },
                {
                  label: "Remove…",
                  icon: <Trash2 className="h-3.5 w-3.5" aria-hidden />,
                  danger: true,
                  onSelect: () => handleRemoveProject(selectedProject),
                },
              ]}
            />
            {selectedList.length > 0 && (
              <button type="button" onClick={openDispatch} className={`${BTN_PRIMARY} hidden whitespace-nowrap md:inline-flex`}>
                <Rocket className="h-3.5 w-3.5" aria-hidden />
                Dispatch {selectedList.length} issue{selectedList.length > 1 ? "s" : ""}
              </button>
            )}
          </div>
        </div>

        <Tabs
          label="Project sections"
          value={rightTab}
          onChange={(id) => setView(id)}
          tabs={[
            { id: "summary", label: "Summary" },
            {
              id: "issues",
              label: (
                <span className="inline-flex items-center gap-1.5">
                  Issues
                  {issuesBadge && (
                    <span className="rounded-full bg-line px-1.5 py-0.5 text-caption text-fg-muted">{issuesBadge}</span>
                  )}
                </span>
              ),
            },
            ...(isRemoteOnlyProject(selectedProject) ? [] : [{ id: "git", label: "Git" }]),
          ]}
          className="px-3 sm:px-6"
        >
          {rightTab === "git" ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6">
              <Suspense fallback={<ListSkeleton rows={6} />}>
                <GitPanel />
              </Suspense>
            </div>
          ) : rightTab === "summary" && isRemoteOnlyProject(selectedProject) ? (
            <div className="px-4 py-6 md:px-6">
              <EmptyState
                title="Summary, Git and Make are not available for remote projects"
                body="This project only exists on another machine. You can still run agents on it and browse its issues."
              />
            </div>
          ) : rightTab === "summary" ? (
            <ProjectSummaryPanel
              project={selectedProject}
              projects={projects}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPermissionMode}
              onSelectEpic={(epic) => {
                setEpicFilter(epic);
                setIssueState("all");
                if (productRepos.includes(epic.github_repo)) {
                  setRepoFilter(epic.github_repo);
                }
                setView("issues");
              }}
              onOpenEpicDetail={(epic) => openIssue(epic.github_repo, epic.number)}
              onOpenCoordinator={() => onOpenCoordinator?.()}
              onOpenRun={(runId) => (onOpenRun ? onOpenRun(runId) : onBatchDispatched(runId))}
              onOpenPty={(ptyId) => onOpenPty?.(ptyId)}
            />
          ) : (
            issuesPane
          )}
        </Tabs>
      </div>

      {selectedList.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface/95 px-3 py-2 md:hidden">
          <span className="min-w-0 flex-1 truncate text-caption text-fg">{selectedList.length} selected</span>
          <button type="button" onClick={() => setSelectedIssues({})} className={BTN_PLAIN}>
            Clear
          </button>
          <button type="button" onClick={openDispatch} className={BTN_PRIMARY}>
            <Rocket className="h-3.5 w-3.5" aria-hidden /> Dispatch {selectedList.length}
          </button>
        </div>
      )}
    </div>
  ) : (
    <EmptyState title="Select a project to browse issues." />
  );

  return (
    <>
      <PageHeader title="Projects & Issues" hideTitle />
      <ListDetail
        list={list}
        detail={detail}
        hasSelection={Boolean(view)}
        onBack={() => setView(null)}
        listLabel="Projects"
      />

      {issueParam && selectedProject && (
        <IssueDetailDrawer
          projectId={selectedProject.id}
          repo={parsedIssue?.repo ?? ""}
          number={parsedIssue?.number ?? 0}
          seed={parsedIssue ? issues.find((i) => i.number === parsedIssue.number && i.github_repo === parsedIssue.repo) : undefined}
          issues={filteredIssues}
          onNavigate={(i) => openIssue(i.github_repo, i.number, false)}
          onClose={closeIssue}
          onRunNextStep={runNextStep}
          stepBusy={stepBusy !== null}
          mode={dispatchPerm}
        />
      )}

      {selectedProject && (
        <ProjectTransferDialog
          project={selectedProject}
          open={transferOpen}
          onClose={() => setTransferOpen(false)}
          onChanged={onProjectsChanged}
        />
      )}

      {/* Add Project Dialog */}
      <Dialog
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        label="Add project"
        variant="modal"
        footer={
          <>
            <button type="button" onClick={() => setShowAddModal(false)} className={BTN_PLAIN}>
              Cancel
            </button>
            <button type="button" onClick={handleAddProject} disabled={adding} className={BTN_PRIMARY}>
              Add project
            </button>
          </>
        }
      >
        <div className="space-y-3 p-4">
          <Field label="Local directory path" required error={addPathError || null}>
            <input
              ref={addPathRef}
              value={addPath}
              onChange={(e) => setAddPath(e.target.value)}
              placeholder="/Users/you/Projects/…"
              className="control w-full rounded-lg border border-line bg-surface px-3 font-mono text-body text-fg placeholder:text-fg-muted"
            />
          </Field>
          <Field label="Display name (optional)">
            <input
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              className="control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
            />
          </Field>
          <Field label="GitHub slug (optional)" help="Detected from the git origin when left empty.">
            <input
              value={addRepo}
              onChange={(e) => setAddRepo(e.target.value)}
              placeholder="owner/repo"
              className="control w-full rounded-lg border border-line bg-surface px-3 font-mono text-body text-fg placeholder:text-fg-muted"
            />
          </Field>
          {addError && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              {addError}
            </div>
          )}
        </div>
      </Dialog>

      {/* Batch Dispatch Dialog */}
      <Dialog
        open={showDispatch}
        onClose={() => setShowDispatch(false)}
        label={`Dispatch ${selectedList.length} issue${selectedList.length > 1 ? "s" : ""}`}
        variant="sheet"
        viewKey={selectedProject?.id}
        footer={
          <>
            <PermissionModeChip mode={dispatchPerm} />
            <button type="button" onClick={() => setShowDispatch(false)} className={BTN_PLAIN}>
              Cancel
            </button>
            <button
              type="button"
              disabled={dispatching || toDispatch.length === 0}
              onClick={() => handleDispatch()}
              className={BTN_PRIMARY}
            >
              <Rocket className="h-3.5 w-3.5" aria-hidden />
              {dispatching ? "Queueing…" : `Start ${toDispatch.length}`}
            </button>
          </>
        }
      >
        <div className="space-y-3 p-4">
          <ul className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface p-2.5">
            {selectedList.map((i) => (
              <li key={`${i.github_repo}#${i.number}`} className="flex items-center justify-between text-caption">
                <span className="truncate text-fg">
                  <span className="font-mono text-accent">#{i.number}</span> {i.title}
                </span>
                {i.coordinator_claimed && (
                  <span className="ml-2 shrink-0 text-caption text-warning">claimed in terminal</span>
                )}
              </li>
            ))}
          </ul>

          <Field label="Skill">
            <Select
              value={dispatchSkill}
              onChange={(e) => setDispatchSkill(e.target.value)}
              className="w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
            >
              <option value="blubird:implement-issue">/blubird:implement-issue</option>
              {skills
                .filter((s) => s.id !== "blubird:implement-issue")
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.command}
                  </option>
                ))}
            </Select>
          </Field>

          <HostPicker launch={launchHost} />
          <HostNote launch={launchHost} />

          <Field label="Agent">
            <AgentPicker
              value={dispatchAgent}
              onChange={(c) => {
                touchedEngineRef.current = true;
                setDispatchAgent(c);
              }}
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Permissions">
              <PermissionModeSelect
                value={dispatchPerm}
                onChange={(m) => {
                  touchedPermRef.current = true;
                  setDispatchPerm(m);
                }}
                className="w-full rounded-lg border border-line bg-surface px-2.5 text-body text-fg"
              />
            </Field>
            <NumberInput
              label="Max parallel"
              min={1}
              max={8}
              value={dispatchParallel}
              onChange={(n) => {
                touchedParallelRef.current = true;
                setDispatchParallel(Math.max(1, n ?? 1));
              }}
            />
          </div>

          {gateImplement && notReady.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-caption text-warning">
              <div className="font-medium">
                {notReady.length} of {selectedList.length} not refined + Ready (PLAYBOOK: refine first, only Ready issues are implemented)
              </div>
              <div className="max-h-24 overflow-y-auto font-mono text-caption">
                {notReady.map((i) => (
                  <div key={`${i.github_repo}#${i.number}`}>
                    #{i.number} {nextStepFor(i).verdict} → {nextStepFor(i).skill ? `/${nextStepFor(i).skill}` : "wait"}
                  </div>
                ))}
              </div>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={skipNotReady} onChange={(e) => setSkipNotReady(e.target.checked)} />
                Skip them ({toDispatch.length} will start)
              </label>
            </div>
          )}

          {gateImplement && (
            <p className="text-caption text-fg-muted">
              The playbook's parallel path is <code className="text-fg">/blubird:project-coordinator #epic</code> from the
              Documentation Repo (Flows → 3). Use the epic's Coordinate button, or this batch for a hand-picked set.
            </p>
          )}

          {dispatchError && (
            <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 break-words">{dispatchError}</span>
              {dispatchRefused && (
                <button
                  type="button"
                  disabled={dispatching}
                  onClick={() => handleDispatch(true)}
                  className="control shrink-0 rounded border border-danger/40 bg-danger/20 px-2 text-caption font-medium text-danger hover:bg-danger/30 disabled:opacity-50"
                >
                  Dispatch anyway
                </button>
              )}
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
