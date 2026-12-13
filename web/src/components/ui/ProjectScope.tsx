// @ui-tokens
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { FolderGit2 } from "lucide-react";
import { loadStoredProjectId, storeProjectId } from "../../lib/useFollow";
import { forgetRemembered, setParams, useUrlParam } from "../../lib/urlState";
import { useToast } from "../../lib/toast";
import type { ProjectRecord } from "../../types";
import { SegmentedControl } from "./SegmentedControl";

export interface GlobalProjectApi {
  project: ProjectRecord | null;
  projectId: string;
  /** Pushes `?project=` (a user action) and stores it per device; `toast` says so (FR-12). */
  setProjectId: (id: string, opts?: { toast?: boolean; push?: boolean }) => void;
  openSwitcher: () => void;
}

const ProjectContext = createContext<GlobalProjectApi | null>(null);

function fallbackProject(projects: ProjectRecord[], stored: string): ProjectRecord {
  return projects.find((p) => p.id === stored) ?? projects.find((p) => p.pinned > 0) ?? projects[0];
}

/**
 * The global project lives in `?project=` (FR-11, FR-12), with `wb.selectedProject`
 * as the per-device fallback. First load fills the URL with replace; a project that
 * no longer exists falls back to the stored, pinned or first project, drops the
 * ids that belonged to it and says so (D40). The shell calls this once and hands
 * the result to `ProjectScopeProvider`.
 */
export function useProjectScopeValue(projects: ProjectRecord[], openSwitcher: () => void): GlobalProjectApi {
  const [urlProject] = useUrlParam("project");
  const toast = useToast();
  const projectId = urlProject || loadStoredProjectId();

  useEffect(() => {
    if (projects.length === 0) return;
    if (urlProject && projects.some((p) => p.id === urlProject)) {
      storeProjectId(urlProject);
      return;
    }
    const next = fallbackProject(projects, loadStoredProjectId());
    if (urlProject) {
      forgetRemembered(["pr", "issue", "run"]);
      setParams({ project: next.id, pr: null, issue: null, run: null }, { push: false });
      toast.info(`Project “${urlProject}” no longer exists. Showing ${next.name}.`);
    } else {
      setParams({ project: next.id }, { push: false });
    }
    storeProjectId(next.id);
  }, [projects, urlProject]); // eslint-disable-line react-hooks/exhaustive-deps -- toast is stable per provider

  const setProjectId = useCallback(
    (id: string, opts: { toast?: boolean; push?: boolean } = {}) => {
      if (!id) return;
      const changed = id !== projectId;
      setParams({ project: id }, { push: opts.push ?? true });
      storeProjectId(id);
      if (opts.toast && changed) {
        const name = projects.find((p) => p.id === id)?.name ?? id;
        toast.info(`Project switched to ${name} in every section`);
      }
    },
    [projectId, projects, toast],
  );

  return useMemo<GlobalProjectApi>(
    () => ({
      project: projects.find((p) => p.id === projectId) ?? null,
      projectId,
      setProjectId,
      openSwitcher,
    }),
    [projects, projectId, setProjectId, openSwitcher],
  );
}

export function ProjectScopeProvider({ value, children }: { value: GlobalProjectApi; children?: ReactNode }) {
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useGlobalProject(): GlobalProjectApi {
  const api = useContext(ProjectContext);
  if (!api) throw new Error("useGlobalProject must be used inside <ProjectScopeProvider>");
  return api;
}

/** "‹project› · Change": shows the global project; Change opens the switcher. */
export function ProjectLabel({ className = "" }: { className?: string }) {
  const { project, openSwitcher } = useGlobalProject();
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-caption text-fg-muted ${className}`}>
      <FolderGit2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate text-fg">{project?.name ?? "No project"}</span>
      <span aria-hidden>·</span>
      <button
        type="button"
        onClick={openSwitcher}
        className="hit-target inline-flex items-center rounded-md px-1 text-accent hover:underline"
      >
        Change<span className="visually-hidden"> project</span>
      </button>
    </span>
  );
}

export type ProjectScopeValue = "project" | "all";

/** "This project / All projects" for a page's own list; never changes the global project. */
export function ProjectScopeToggle({
  value,
  onChange,
}: {
  value: ProjectScopeValue;
  onChange: (v: ProjectScopeValue) => void;
}) {
  return (
    <SegmentedControl
      label="Project scope"
      value={value}
      onChange={(v) => onChange(v as ProjectScopeValue)}
      options={[
        { value: "project", label: "This project" },
        { value: "all", label: "All projects" },
      ]}
    />
  );
}
