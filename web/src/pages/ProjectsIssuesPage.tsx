import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronLeft,
  Edit2,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Layers,
  Pin,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
  Engine,
  GitHubIssue,
  PermissionMode,
  ProjectEpicSummary,
  ProjectRecord,
  SkillSummary,
} from "../types";
import SearchableSelect from "../components/SearchableSelect";
import { nextStepFor } from "../lib/issueFlow";
import { IssueDetailDrawer } from "../components/IssueDetailDrawer";
import { ProjectSummaryPanel } from "../components/ProjectSummaryPanel";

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
}

function extractProductRepoSlugs(reposJson?: string | null): string[] {
  if (!reposJson) return [];
  try {
    const parsed = JSON.parse(reposJson) as unknown;
    const out: string[] = [];
    const pushSlug = (s?: unknown) => {
      if (typeof s === "string" && s.includes("/") && !out.includes(s)) {
        out.push(s);
      }
    };
    const collectEntry = (val: unknown, keyHint?: string) => {
      if (typeof val === "string") {
        pushSlug(val);
      } else if (val && typeof val === "object") {
        const obj = val as Record<string, unknown>;
        const gh = obj.github ?? obj.repo ?? obj.github_repo;
        if (typeof gh === "string") pushSlug(gh);
        else if (keyHint) pushSlug(keyHint);
      }
    };
    if (Array.isArray(parsed)) {
      parsed.forEach((item) => collectEntry(item));
    } else if (parsed && typeof parsed === "object") {
      const map = parsed as Record<string, unknown>;
      if (Array.isArray(map.repos)) {
        map.repos.forEach((item) => collectEntry(item));
      } else {
        Object.entries(map).forEach(([k, v]) => collectEntry(v, k));
      }
    }
    return out;
  } catch {
    return [];
  }
}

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
  onOpenPrReview,
  onOpenPty,
  onOpenRun,
}: ProjectsIssuesPageProps) {
  const [mobilePane, setMobilePane] = useState<"projects" | "issues">("projects");
  const [rightTab, setRightTab] = useState<"summary" | "issues">("summary");
  const [epicFilter, setEpicFilter] = useState<ProjectEpicSummary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [actionError, setActionError] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [addPath, setAddPath] = useState("");
  const [addName, setAddName] = useState("");
  const [addRepo, setAddRepo] = useState("");
  const [addError, setAddError] = useState("");

  // Rename / Delete state
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mutatingProject, setMutatingProject] = useState(false);

  const [issueState, setIssueState] = useState("open");
  const [issueSearch, setIssueSearch] = useState("");
  const [repoFilter, setRepoFilter] = useState("");
  const [selectedIssues, setSelectedIssues] = useState<Record<string, GitHubIssue>>({});

  // Batch Dispatch Modal state
  const [showDispatch, setShowDispatch] = useState(false);
  const [dispatchEngine, setDispatchEngine] = useState<Engine>(defaultEngine);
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
  const [detailIssue, setDetailIssue] = useState<GitHubIssue | null>(null);
  const touchedEngineRef = useRef(false);
  const touchedPermRef = useRef(false);
  const touchedParallelRef = useRef(false);

  useEffect(() => {
    if (!showAddModal && !showDispatch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowAddModal(false);
        setShowDispatch(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showAddModal, showDispatch]);

  useEffect(() => {
    if (!touchedEngineRef.current) setDispatchEngine(defaultEngine);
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

  const productRepos = useMemo(
    () => extractProductRepoSlugs(selectedProject?.repos_json),
    [selectedProject?.repos_json]
  );

  useEffect(() => {
    setRepoFilter("");
    setRenaming(false);
    setConfirmDeleteId(null);
    setDetailIssue(null);
    setEpicFilter(null);
    setRightTab("summary");
  }, [selectedProject?.id]);

  const { data: gitStatus } = useQuery({
    queryKey: ["project-git-status", selectedProject?.id],
    queryFn: () => api.projectGitStatus(selectedProject!.id),
    enabled: Boolean(selectedProject),
  });

  const hasRemoteRepo = Boolean(
    selectedProject?.github_repo || selectedProject?.repos_json
  );

  const {
    data: issues = [],
    isLoading: issuesLoading,
    isError: issuesIsError,
    error: issuesError,
    refetch: refetchIssues,
  } = useQuery({
    queryKey: ["project-issues", selectedProject?.id, issueState, repoFilter],
    queryFn: () =>
      api.projectIssues(selectedProject!.id, {
        state: issueState,
        repo: repoFilter || undefined,
      }),
    enabled: Boolean(selectedProject && hasRemoteRepo),
  });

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

  const filteredIssues = useMemo(() => {
    let base = issues;
    if (epicFilter) {
      const childSet = new Set(epicFilter.child_numbers);
      base = base.filter(
        (i) =>
          childSet.has(i.number) &&
          i.github_repo.toLowerCase() === epicFilter.github_repo.toLowerCase()
      );
    }
    const q = issueSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (i) =>
        String(i.number).includes(q) ||
        i.title.toLowerCase().includes(q) ||
        i.github_repo.toLowerCase()
    );
  }, [issues, issueSearch, epicFilter]);

  const handleScan = async () => {
    setScanning(true);
    setActionError("");
    try {
      await api.scanProjects();
      onProjectsChanged();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to scan workspace roots");
    } finally {
      setScanning(false);
    }
  };

  const handleAddProject = async () => {
    setAddError("");
    try {
      const created = await api.createProject({
        path: addPath,
        name: addName || undefined,
        github_repo: addRepo || undefined,
      });
      onProjectsChanged();
      onSelectProjectId(created.id);
      setShowAddModal(false);
      setAddPath("");
      setAddName("");
      setAddRepo("");
      setMobilePane("issues");
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "Failed to add project");
    }
  };

  const handleTogglePin = async (proj: ProjectRecord) => {
    setActionError("");
    setMutatingProject(true);
    try {
      await api.updateProject(proj.id, { pinned: proj.pinned === 0 });
      onProjectsChanged();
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

  const handleDeleteProject = async (proj: ProjectRecord) => {
    setActionError("");
    setMutatingProject(true);
    try {
      await api.deleteProject(proj.id);
      setConfirmDeleteId(null);
      if (selectedProjectId === proj.id) {
        const remaining = projects.filter((p) => p.id !== proj.id);
        onSelectProjectId(remaining[0]?.id || "");
      }
      onProjectsChanged();
      setMobilePane("projects");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to delete project");
    } finally {
      setMutatingProject(false);
    }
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
    setStepBusy(key);
    setActionError("");
    try {
      if (step.where === "docs") {
        if (!docsProject) throw new Error("No Documentation Repo for this product: add or discover it first.");
        const run = await api.createRun({
          project_id: docsProject.id,
          skill_id: step.skill,
          prompt: `#${issue.number}`,
          engine: dispatchEngine,
          permission_mode: dispatchPerm,
          title: `${step.label} #${issue.number} · ${docsProject.name}`,
        });
        onBatchDispatched(run.id);
      } else {
        const res = await api.dispatchBatch({
          project_id: selectedProject?.id,
          skill_id: step.skill,
          engine: dispatchEngine,
          permission_mode: dispatchPerm,
          max_parallel: 1,
          issues: [{ number: issue.number, title: issue.title, github_repo: issue.github_repo }],
        });
        onBatchDispatched(res.runs[0]?.id);
      }
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to start");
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
      const res = await api.dispatchBatch({
        project_id: selectedProject?.id,
        skill_id: dispatchSkill,
        engine: dispatchEngine,
        permission_mode: dispatchPerm,
        max_parallel: dispatchParallel,
        issues: toDispatch.map((i) => ({
          number: i.number,
          title: i.title,
          github_repo: i.github_repo,
        })),
        force: force || undefined,
      });
      setSelectedIssues({});
      setShowDispatch(false);
      onBatchDispatched(res.runs[0]?.id);
    } catch (e) {
      setDispatchRefused(e instanceof ApiError && e.status === 409 && /refine-issues/.test(e.message));
      setDispatchError(e instanceof Error ? e.message : "Failed to dispatch batch");
    } finally {
      setDispatching(false);
    }
  };

  return (
    <div className="flex h-full flex-col md:flex-row overflow-hidden">
      {/* Left Project List */}
      <div
        className={`${
          mobilePane === "projects" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
        } w-full md:w-72 shrink-0 flex-col md:border-r border-zinc-800 bg-zinc-950/60 overflow-hidden`}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Projects ({projects.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={handleScan}
              disabled={scanning}
              title="Scan workspace roots"
              className="rounded-md p-2.5 md:p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              title="Register project manually"
              className="rounded-md p-2.5 md:p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {projects.map((p) => {
            const active = selectedProject?.id === p.id;
            return (
              <div
                key={p.id}
                className={`group flex items-center gap-1 rounded-lg border transition-colors ${
                  active
                    ? "bg-indigo-600/20 text-indigo-200 border-indigo-500/30"
                    : "text-zinc-300 hover:bg-zinc-900 border-transparent"
                }`}
              >
                <button
                  onClick={() => {
                    onSelectProjectId(p.id);
                    setSelectedIssues({});
                    setMobilePane("issues");
                  }}
                  className="min-w-0 flex-1 px-3 py-3 md:py-2 text-left min-h-12 md:min-h-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                      {p.kind === "product_docs" ? (
                        <Layers className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      )}
                      <span className="truncate">{p.name}</span>
                    </span>
                    {p.pinned > 0 && (
                      <Pin className="h-3 w-3 shrink-0 text-amber-400" />
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                    {p.github_repo || p.path}
                  </div>
                </button>
              </div>
            );
          })}
          {projects.length === 0 && (
            <div className="p-4 text-center text-xs text-zinc-500">
              No projects discovered yet. Click refresh or check Settings scan roots.
            </div>
          )}
        </div>
      </div>

      {/* Right Issue Browser */}
      <div
        className={`${
          mobilePane === "issues" ? "flex" : "hidden md:flex"
        } flex-1 min-w-0 flex-col overflow-hidden`}
      >
        <div className="flex shrink-0 items-center border-b border-zinc-800 px-2 py-1 md:hidden">
          <button
            onClick={() => setMobilePane("projects")}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" /> Back
          </button>
          <span className="ml-1 min-w-0 truncate text-xs text-zinc-500">Projects</span>
        </div>
        {actionError && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
            <span className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{actionError}</span>
            </span>
            <button
              onClick={() => setActionError("")}
              className="shrink-0 text-rose-300 hover:text-rose-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {selectedProject ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 px-3 sm:px-6 py-3 sm:py-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {renaming ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleRenameProject();
                          if (e.key === "Escape") setRenaming(false);
                        }}
                        className="min-w-0 max-w-full rounded-md border border-indigo-500 bg-zinc-950 px-2.5 py-2 md:py-1 text-sm font-semibold text-zinc-100 outline-none"
                      />
                      <button
                        disabled={mutatingProject || !renameValue.trim()}
                        onClick={handleRenameProject}
                        className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> Save
                      </button>
                      <button
                        onClick={() => setRenaming(false)}
                        className="min-h-10 md:min-h-0 rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <h1 className="truncate text-lg font-semibold text-zinc-100">
                      {selectedProject.name}
                    </h1>
                  )}
                  {selectedProject.kind === "product_docs" && (
                    <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      Product Docs (.blubird/repos.json)
                    </span>
                  )}
                  {gitStatus && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                      <GitBranch className="h-3 w-3 text-indigo-400" />
                      {gitStatus.branch}
                      {gitStatus.dirty_count > 0 && (
                        <span className="text-amber-400">
                          · {gitStatus.dirty_count} dirty
                        </span>
                      )}
                      {gitStatus.worktrees.length > 1 && (
                        <span className="text-zinc-500">
                          · {gitStatus.worktrees.length} worktrees
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate font-mono text-xs text-zinc-500 break-all">
                  {selectedProject.path}
                </p>
              </div>

              <div className="flex w-full sm:w-auto flex-wrap items-center gap-1.5">
                <button
                  disabled={mutatingProject}
                  onClick={() => handleTogglePin(selectedProject)}
                  className={`inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    selectedProject.pinned > 0
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                      : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                  }`}
                  title={selectedProject.pinned > 0 ? "Unpin project" : "Pin project"}
                >
                  <Pin className="h-3.5 w-3.5" />
                  {selectedProject.pinned > 0 ? "Pinned" : "Pin"}
                </button>
                <button
                  disabled={mutatingProject}
                  onClick={() => {
                    setRenameValue(selectedProject.name);
                    setRenaming(true);
                  }}
                  className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
                  title="Rename project"
                >
                  <Edit2 className="h-3.5 w-3.5" /> Rename
                </button>
                {confirmDeleteId === selectedProject.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      disabled={mutatingProject}
                      onClick={() => handleDeleteProject(selectedProject)}
                      className="min-h-10 md:min-h-0 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      Confirm Remove
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(null)}
                      className="min-h-10 md:min-h-0 rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-zinc-300"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    disabled={mutatingProject}
                    onClick={() => setConfirmDeleteId(selectedProject.id)}
                    className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-300"
                    title="Remove project from Workbench"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                )}
                {selectedList.length > 0 && (
                  <button
                    onClick={() => {
                      setDispatchError("");
                      setShowDispatch(true);
                    }}
                    className="hidden md:inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    <Rocket className="h-3.5 w-3.5" />
                    Dispatch {selectedList.length} Issue
                    {selectedList.length > 1 ? "s" : ""}
                  </button>
                )}
              </div>
            </div>

            {/* Right-pane 2-tab switcher: Summary | Issues */}
            <div className="flex items-center gap-1 border-b border-zinc-800 bg-zinc-950/60 px-3 sm:px-6 pt-2">
              <button
                onClick={() => setRightTab("summary")}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                  rightTab === "summary"
                    ? "border-indigo-500 text-zinc-100"
                    : "border-transparent text-zinc-500 hover:text-zinc-300"
                }`}
              >
                Summary
              </button>
              <button
                onClick={() => setRightTab("issues")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                  rightTab === "issues"
                    ? "border-indigo-500 text-zinc-100"
                    : "border-transparent text-zinc-500 hover:text-zinc-300"
                }`}
              >
                Issues
                {hasRemoteRepo && (
                  <span className="rounded-full bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {filteredIssues.length}
                  </span>
                )}
              </button>
            </div>

            {rightTab === "summary" ? (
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
                  setRightTab("issues");
                }}
                onOpenEpicDetail={(epic) => {
                  setDetailIssue({
                    number: epic.number,
                    title: epic.title,
                    state: "OPEN",
                    url: epic.url,
                    body: null,
                    updatedAt: epic.updated_at,
                    labels: epic.labels.map((name) => ({ name })),
                    assignees: [],
                    github_repo: epic.github_repo,
                    coordinator_claimed: false,
                  });
                }}
                onOpenCoordinator={() => onOpenCoordinator?.()}
                onOpenPrReview={() => onOpenPrReview?.()}
                onOpenRun={(runId) => (onOpenRun ? onOpenRun(runId) : onBatchDispatched(runId))}
                onOpenPty={(ptyId) => onOpenPty?.(ptyId)}
              />
            ) : (
              <>
            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/70 bg-zinc-950/40 px-3 sm:px-6 py-2.5">
              {epicFilter && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200">
                  <Layers className="h-3 w-3 text-indigo-400" />
                  Epic #{epicFilter.number}: {epicFilter.title}
                  <button
                    onClick={() => setEpicFilter(null)}
                    className="ml-0.5 rounded-full p-0.5 hover:bg-indigo-500/30"
                    title="Clear epic filter"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              <div className="relative min-w-0 flex-1 basis-full sm:basis-auto sm:max-w-sm">
                <Search className="absolute left-2.5 top-3 md:top-2 h-3.5 w-3.5 text-zinc-500" />
                <input
                  value={issueSearch}
                  onChange={(e) => setIssueSearch(e.target.value)}
                  placeholder="Filter by #number, title, or repo..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-8 pr-3 py-2.5 md:py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
                />
              </div>
              {productRepos.length > 0 && (
                <SearchableSelect
                  value={repoFilter}
                  onChange={setRepoFilter}
                  searchPlaceholder="Search repos…"
                  className="max-w-full !bg-zinc-900"
                  options={[
                    { value: "", label: `All repos (${productRepos.length})` },
                    ...productRepos.map((slug) => ({ value: slug, label: slug })),
                  ]}
                />
              )}
              <Select
                value={issueState}
                onChange={(e) => setIssueState(e.target.value)}
                className="min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
              >
                <option value="open">Open</option>
                <option value="closed">Closed</option>
                <option value="all">All</option>
              </Select>
              <button
                onClick={() => refetchIssues()}
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>

            {/* Issue List */}
            <div className={`flex-1 overflow-y-auto p-3 sm:p-6 ${selectedList.length > 0 ? "pb-2" : ""}`}>
              {!hasRemoteRepo ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  This project has no GitHub remote configured.
                </div>
              ) : issuesLoading ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  Fetching issues via gh...
                </div>
              ) : issuesIsError ? (
                <div className="mx-auto max-w-lg rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-rose-300">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    Failed to fetch GitHub issues
                  </div>
                  <p className="font-mono text-[11px] text-rose-200/80 break-words">
                    {issuesError instanceof Error
                      ? issuesError.message
                      : "gh issue list failed"}
                  </p>
                  <button
                    onClick={() => refetchIssues()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
                  >
                    <RefreshCw className="h-3 w-3" /> Retry
                  </button>
                </div>
              ) : filteredIssues.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No matching issues found.
                </div>
              ) : (
                <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                  {filteredIssues.map((issue) => {
                    const key = `${issue.github_repo}#${issue.number}`;
                    const checked = Boolean(selectedIssues[key]);
                    return (
                      <div
                        key={key}
                        className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3 px-3 sm:px-4 py-3 hover:bg-zinc-800/40 ${
                          checked ? "bg-indigo-500/10" : ""
                        }`}
                      >
                        <div className="flex items-start gap-3 min-w-0 sm:flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleIssue(issue)}
                            className="mt-1 h-5 w-5 md:h-4 md:w-4 shrink-0 rounded border-zinc-700 bg-zinc-900 accent-indigo-500"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs text-zinc-400 break-all">
                                {issue.github_repo}#{issue.number}
                              </span>
                              <button
                                onClick={() => setDetailIssue(issue)}
                                className="text-left text-sm font-medium text-zinc-100 break-words hover:text-indigo-300 hover:underline"
                                title="View issue details"
                              >
                                {issue.title}
                              </button>
                              {nextStepFor(issue).board && (
                                <span className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                                  {nextStepFor(issue).board}
                                </span>
                              )}
                              {(() => {
                                const r = readiness[`${issue.github_repo}#${issue.number}`];
                                if (!r) return null;
                                const tone =
                                  r.level === 0
                                    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                                    : r.level === 1
                                      ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
                                return (
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] ${tone}`}
                                    title={`jev ${r.confidence.toFixed(2)} · readiness ${r.score.toFixed(1)}/3${r.level === 0 ? " · try /blubird:refine-issues" : ""}`}
                                  >
                                    {r.label}
                                  </span>
                                );
                              })()}
                              {issue.coordinator_claimed && (
                                <span
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300"
                                  title="Claimed by an active terminal coordinator-plus run"
                                >
                                  <AlertTriangle className="h-3 w-3" />
                                  In coordinator-plus
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {issue.labels.map((lbl, idx) => (
                                <span
                                  key={idx}
                                  className="rounded-full border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[10px] text-zinc-300"
                                >
                                  {lbl.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 pl-8 sm:pl-0">
                          {(() => {
                            const step = nextStepFor(issue);
                            if (!step.skill) {
                              return step.verdict !== "done" ? (
                                <span className="text-[10px] text-zinc-500" title={step.reason}>
                                  {step.reason.split(":")[0]}
                                </span>
                              ) : null;
                            }
                            return (
                              <button
                                disabled={stepBusy !== null || issue.coordinator_claimed}
                                onClick={() => runNextStep(issue)}
                                title={`${step.reason} → /${step.skill} ${step.where === "docs" ? "#" : ""}${issue.number}${step.where === "docs" ? " in the docs repo" : ""}`}
                                className={`inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border px-2.5 md:px-2 py-1 text-[11px] font-medium disabled:opacity-40 ${
                                  step.verdict === "ok" || step.verdict === "epic"
                                    ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
                                    : "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                                }`}
                              >
                                <Rocket className="h-3 w-3" /> {step.label}
                              </button>
                            );
                          })()}
                          <a
                            href={issue.url}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg p-2.5 md:p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                            title="Open on GitHub"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
              </>
            )}
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-zinc-500">
            Select a project to browse issues.
          </div>
        )}

        {selectedProject && selectedList.length > 0 && (
          <div className="flex shrink-0 items-center gap-2 border-t border-zinc-800 bg-zinc-950/95 px-3 py-2 md:hidden">
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-300">
              {selectedList.length} selected
            </span>
            <button
              onClick={() => setSelectedIssues({})}
              className="min-h-10 rounded-lg border border-zinc-700 bg-zinc-800 px-3 text-xs text-zinc-200"
            >
              Clear
            </button>
            <button
              onClick={() => {
                setDispatchError("");
                setShowDispatch(true);
              }}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              <Rocket className="h-3.5 w-3.5" /> Dispatch {selectedList.length}
            </button>
          </div>
        )}
      </div>

      {detailIssue && selectedProject && (
        <IssueDetailDrawer
          projectId={selectedProject.id}
          issue={detailIssue}
          onClose={() => setDetailIssue(null)}
          onRunNextStep={runNextStep}
          stepBusy={stepBusy !== null}
        />
      )}

      {/* Add Project Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 animate-fade"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="max-h-[92dvh] sm:max-h-[90dvh] w-full sm:max-w-md overflow-y-auto rounded-t-2xl sm:rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5 pb-sheet sm:pb-5 animate-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky -top-4 sm:static z-10 -mx-4 sm:mx-0 -mt-4 sm:mt-0 flex items-center justify-between bg-zinc-900 px-4 sm:px-0 py-3 sm:py-0">
              <h3 className="text-sm font-semibold text-zinc-100">
                Add Project / Repo
              </h3>
              <button onClick={() => setShowAddModal(false)} aria-label="Close" className="-m-2 p-2.5 md:p-2">
                <X className="h-4 w-4 text-zinc-400" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-zinc-400">
                  Local Directory Path *
                </label>
                <input
                  value={addPath}
                  onChange={(e) => setAddPath(e.target.value)}
                  placeholder="/Users/siam/Documents/Projects/..."
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400">
                  Display Name (optional)
                </label>
                <input
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400">
                  GitHub Slug (optional, auto-detected from git origin)
                </label>
                <input
                  value={addRepo}
                  onChange={(e) => setAddRepo(e.target.value)}
                  placeholder="owner/repo"
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
                />
              </div>
              {addError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {addError}
                </div>
              )}
            </div>
            <div className="mt-5 flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button
                onClick={() => setShowAddModal(false)}
                className="w-full sm:w-auto min-h-10 sm:min-h-0 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200"
              >
                Cancel
              </button>
              <button
                onClick={handleAddProject}
                className="w-full sm:w-auto min-h-10 sm:min-h-0 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Add Project
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Dispatch Modal */}
      {showDispatch && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 animate-fade"
          onClick={() => setShowDispatch(false)}
        >
          <div
            className="max-h-[92dvh] sm:max-h-[90dvh] w-full sm:max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5 pb-sheet sm:pb-5 shadow-2xl animate-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky -top-4 sm:static z-10 -mx-4 sm:mx-0 -mt-4 sm:mt-0 flex items-center justify-between bg-zinc-900 px-4 sm:px-0 py-3 sm:py-0">
              <h3 className="text-sm font-semibold text-zinc-100">
                Dispatch {selectedList.length} Issue
                {selectedList.length > 1 ? "s" : ""}
              </h3>
              <button onClick={() => setShowDispatch(false)} aria-label="Close" className="-m-2 p-2.5 md:p-2">
                <X className="h-4 w-4 text-zinc-400" />
              </button>
            </div>

            <div className="mt-3 max-h-32 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 space-y-1">
              {selectedList.map((i) => (
                <div
                  key={`${i.github_repo}#${i.number}`}
                  className="flex items-center justify-between text-xs"
                >
                  <span className="truncate text-zinc-200">
                    <span className="font-mono text-indigo-300">#{i.number}</span>{" "}
                    {i.title}
                  </span>
                  {i.coordinator_claimed && (
                    <span className="ml-2 shrink-0 text-[10px] text-amber-400">
                      claimed in terminal
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-zinc-400">Skill</label>
                <Select
                  value={dispatchSkill}
                  onChange={(e) => setDispatchSkill(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none"
                >
                  <option value="blubird:implement-issue">
                    /blubird:implement-issue
                  </option>
                  {skills
                    .filter((s) => s.id !== "blubird:implement-issue")
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.command}
                      </option>
                    ))}
                </Select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400">Engine</label>
                  <Select
                    value={dispatchEngine}
                    onChange={(e) => {
                      touchedEngineRef.current = true;
                      setDispatchEngine(e.target.value as Engine);
                    }}
                    className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
                  >
                    <option value="claude">Claude Code</option>
                    <option value="agy">Antigravity</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400">
                    Permissions
                  </label>
                  <Select
                    value={dispatchPerm}
                    onChange={(e) => {
                      touchedPermRef.current = true;
                      setDispatchPerm(e.target.value as PermissionMode);
                    }}
                    className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
                  >
                    <option value="accept-edits">Accept Edits</option>
                    <option value="auto">Auto</option>
                    <option value="plan">Plan</option>
                    <option value="bypass">Bypass (YOLO)</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400">
                    Max Parallel
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={dispatchParallel}
                    onChange={(e) => {
                      touchedParallelRef.current = true;
                      setDispatchParallel(Math.max(1, Number(e.target.value) || 1));
                    }}
                    className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
                  />
                </div>
              </div>

              {gateImplement && notReady.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200 space-y-1.5">
                  <div className="font-medium">
                    {notReady.length} of {selectedList.length} not refined + Ready (PLAYBOOK: refine first, only Ready issues are implemented)
                  </div>
                  <div className="max-h-24 overflow-y-auto font-mono text-[10px] text-amber-300/90">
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
                <div className="text-[11px] text-zinc-500">
                  The playbook's parallel path is <code className="text-zinc-300">/blubird:project-coordinator #epic</code> from the
                  Documentation Repo (Flows → 3). Use the epic's Coordinate button, or this batch for a hand-picked set.
                </div>
              )}

              {dispatchError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">{dispatchError}</span>
                  {dispatchRefused && (
                    <button
                      disabled={dispatching}
                      onClick={() => handleDispatch(true)}
                      className="shrink-0 rounded border border-rose-400/40 bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
                    >
                      Dispatch anyway
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button
                onClick={() => setShowDispatch(false)}
                className="w-full sm:w-auto min-h-10 sm:min-h-0 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs text-zinc-200"
              >
                Cancel
              </button>
              <button
                disabled={dispatching || toDispatch.length === 0}
                onClick={() => handleDispatch()}
                className="inline-flex w-full sm:w-auto min-h-10 sm:min-h-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Rocket className="h-3.5 w-3.5" />
                {dispatching ? "Queueing..." : `Start ${toDispatch.length}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
