import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  Brain,
  Check,
  CheckSquare,
  FileText,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Github,
  Home,
  Pin,
  Route,
  Search,
  X,
} from "lucide-react";
import { api } from "../api";
import { Dialog } from "./ui/Dialog";
import type { ProjectRecord } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
  projects: ProjectRecord[];
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  onNavigate: (tab: string) => void;
}

/** Sections that work on the selected project; Alt+1…8 jumps straight to one. */
const FEATURES: { tab: string; label: string; sub: string; icon: typeof Home }[] = [
  { tab: "projects", label: "Projects & Issues", sub: "Issues, git status, batch dispatch", icon: FolderGit2 },
  { tab: "pr-review", label: "PR Review", sub: "Open PRs, diff & inline comments", icon: GitPullRequest },
  { tab: "home", label: "Command Center", sub: "Quick prompt in this repo", icon: Home },
  { tab: "runs", label: "Runs & Terminal", sub: "Terminal opens in this repo", icon: Activity },
  { tab: "flows", label: "Flows", sub: "Playbook for this product", icon: Route },
  { tab: "tasks", label: "Tasks", sub: "tsk board filtered to this repo", icon: CheckSquare },
  { tab: "notes", label: "Notes", sub: "Docs inside this repo", icon: FileText },
  { tab: "vibexp", label: "VibeXP", sub: "Team knowledge for this project", icon: Brain },
];

const RECENT_KEY = "wb.recentProjects";

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function pushRecent(id: string) {
  try {
    const next = [id, ...loadRecent().filter((x) => x !== id)].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
}

function byPinnedThenName(a: ProjectRecord, b: ProjectRecord) {
  return b.pinned - a.pinned || a.name.localeCompare(b.name);
}

export function ProjectSwitcher({
  open,
  onClose,
  projects,
  selectedProjectId,
  onSelectProjectId,
  onNavigate,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveKey("");
    }
    // Only on open: re-seeding on every projects refetch would move the highlight under the user.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Groups: recent, then each product (docs repo + its code repos), then loose repos.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (p: ProjectRecord) =>
      !q || `${p.name} ${p.github_repo ?? ""} ${p.path}`.toLowerCase().includes(q);

    if (q) {
      const hits = projects.filter(matches).sort((a, b) => {
        const an = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bn = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return an - bn || byPinnedThenName(a, b);
      });
      return [{ title: "Results", items: hits }];
    }

    const out: { title: string; items: ProjectRecord[] }[] = [];
    const byId = new Map(projects.map((p) => [p.id, p]));
    const recent = loadRecent()
      .map((id) => byId.get(id))
      .filter((p): p is ProjectRecord => Boolean(p));
    if (recent.length > 1) out.push({ title: "Recent", items: recent });
    const pinned = projects.filter((p) => p.pinned > 0).sort(byPinnedThenName);
    if (pinned.length) out.push({ title: "Pinned", items: pinned });

    // Products with code repos get their own group; docs repos without children share one.
    const products = projects.filter((p) => p.kind === "product_docs").sort(byPinnedThenName);
    const placed = new Set<string>();
    const lonelyDocs: ProjectRecord[] = [];
    for (const prod of products) {
      const children = projects
        .filter((p) => p.kind === "repo" && p.parent_product_id === prod.id)
        .sort(byPinnedThenName);
      placed.add(prod.id);
      if (children.length === 0) {
        lonelyDocs.push(prod);
        continue;
      }
      out.push({ title: prod.name, items: [prod, ...children] });
      children.forEach((c) => placed.add(c.id));
    }
    const loose = projects.filter((p) => !placed.has(p.id)).sort(byPinnedThenName);
    if (loose.length) out.push({ title: "All repositories", items: loose });
    if (lonelyDocs.length) out.push({ title: "Documentation repos", items: lonelyDocs });
    return out;
  }, [projects, query, open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Flat order for keyboard navigation (a project may appear in Recent and in its group).
  const flat = useMemo(() => groups.flatMap((g, gi) => g.items.map((p) => ({ key: `${gi}:${p.id}`, p }))), [groups]);
  // On open the current project is highlighted; while filtering, the top result.
  useEffect(() => {
    if (!open || flat.some((f) => f.key === activeKey)) return;
    const target = query.trim() ? flat[0] : flat.find((f) => f.p.id === selectedProjectId) ?? flat[0];
    setActiveKey(target?.key ?? "");
  }, [flat, open, activeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(activeKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  const active = flat.find((f) => f.key === activeKey)?.p ?? null;
  const parent = active?.parent_product_id ? projects.find((p) => p.id === active.parent_product_id) : null;
  const children = active?.kind === "product_docs"
    ? projects.filter((p) => p.parent_product_id === active.id)
    : [];

  const git = useQuery({
    queryKey: ["project-git-status", active?.id],
    queryFn: () => api.projectGitStatus(active!.id),
    enabled: open && Boolean(active),
    staleTime: 15000,
    retry: false,
  });

  const choose = (id: string, tab?: string) => {
    onSelectProjectId(id);
    pushRecent(id);
    if (tab) onNavigate(tab);
    onClose();
  };

  const move = (delta: number) => {
    if (!flat.length) return;
    const idx = flat.findIndex((f) => f.key === activeKey);
    const next = flat[(idx + delta + flat.length) % flat.length];
    setActiveKey(next.key);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label="Switch project"
      hideHeader
      initialFocusRef={inputRef}
      className="h-[90dvh] sm:h-[78dvh] sm:max-w-5xl!"
    >
      <div
        className="flex h-full min-h-0 flex-col"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            move(1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            move(-1);
          } else if (e.key === "Enter" && active) {
            e.preventDefault();
            choose(active.id);
          } else if (e.altKey && /^Digit[1-8]$/.test(e.code) && active) {
            e.preventDefault();
            choose(active.id, FEATURES[Number(e.code.slice(5)) - 1].tab);
          }
        }}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-zinc-800 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-zinc-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search projects"
            placeholder="Switch project for every section…"
            className="min-w-0 flex-1 bg-transparent text-base text-zinc-100 placeholder-zinc-400 focus-visible:outline-none sm:text-sm"
          />
          <kbd className="hidden rounded bg-zinc-800 px-1.5 py-0.5 text-hint text-zinc-400 sm:inline">ESC</kbd>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 sm:hidden"
            aria-label="Close"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Project list */}
          <div
            ref={listRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-zinc-800 p-2 sm:max-w-sm sm:border-r"
          >
            <div className="flex items-center gap-1.5 px-2 pt-1 text-caption text-zinc-400">
              <Pin className="h-3 w-3" aria-hidden /> Pinned
            </div>
            {flat.length === 0 && (
              <div className="py-10 text-center text-xs text-zinc-500">
                {projects.length ? "No matching projects" : "No projects yet. Scan from Projects & Issues."}
              </div>
            )}
            {groups.map((g, gi) =>
              g.items.length === 0 ? null : (
                <div key={`${gi}-${g.title}`} className="mb-2">
                  <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    {g.title}
                  </div>
                  {g.items.map((p) => {
                    const key = `${gi}:${p.id}`;
                    const isActive = key === activeKey;
                    const isSelected = p.id === selectedProjectId;
                    const isChild = g.title !== "Recent" && g.title !== "Results" && g.title !== "Pinned" && p.kind === "repo" && Boolean(p.parent_product_id);
                    return (
                      <button
                        key={key}
                        data-key={key}
                        onMouseMove={() => {
                          if (!isActive) setActiveKey(key);
                        }}
                        onClick={() => choose(p.id)}
                        className={`flex min-h-12 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left sm:min-h-0 ${
                          isActive ? "bg-zinc-800" : "hover:bg-zinc-800/60"
                        } ${isChild ? "pl-6" : ""}`}
                      >
                        {p.kind === "product_docs" ? (
                          <BookOpen className="h-4 w-4 shrink-0 text-sky-400" />
                        ) : (
                          <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-zinc-100">
                            {p.name}
                            {p.pinned > 0 && <Pin className="h-3 w-3 shrink-0 text-zinc-400" aria-label="Pinned" />}
                          </span>
                          <span className="block truncate text-[11px] text-zinc-500">{p.github_repo || p.path}</span>
                        </span>
                        {isSelected && <Check className="h-4 w-4 shrink-0 text-indigo-400" />}
                      </button>
                    );
                  })}
                </div>
              )
            )}
          </div>

          {/* Details + features of the highlighted project */}
          <div className="hidden min-h-0 flex-1 flex-col overflow-y-auto p-5 sm:flex">
            {active ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-lg font-semibold text-zinc-100">{active.name}</h2>
                      <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
                        {active.kind === "product_docs" ? "Docs repo" : "Repo"}
                      </span>
                      {active.id === selectedProjectId && (
                        <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-zinc-500">{active.path}</div>
                  </div>
                  <button
                    onClick={() => choose(active.id)}
                    className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    Select <kbd className="ml-1 text-[10px] text-indigo-200">↵</kbd>
                  </button>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
                  {active.github_repo && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300">
                      <Github className="h-3 w-3" /> {active.github_repo}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300">
                    <GitBranch className="h-3 w-3" />
                    {git.isLoading ? "…" : git.data?.branch || "no git"}
                    {git.data && git.data.dirty_count > 0 && (
                      <span className="text-amber-300">· {git.data.dirty_count} changed</span>
                    )}
                    {git.data && git.data.worktrees.length > 1 && (
                      <span className="text-zinc-500">· {git.data.worktrees.length} worktrees</span>
                    )}
                  </span>
                  {parent && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300">
                      <BookOpen className="h-3 w-3 text-sky-400" /> {parent.name}
                    </span>
                  )}
                  {children.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-300">
                      {children.length} code repo{children.length > 1 ? "s" : ""}
                    </span>
                  )}
                </div>

                <div className="mt-6 mb-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Open with this project
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {FEATURES.map((f, i) => {
                    const Icon = f.icon;
                    return (
                      <button
                        key={f.tab}
                        onClick={() => choose(active.id, f.tab)}
                        className="group flex items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-left hover:border-indigo-500/50 hover:bg-zinc-800/60"
                      >
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 group-hover:text-indigo-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-medium text-zinc-100">{f.label}</span>
                          <span className="block truncate text-[11px] text-zinc-500">{f.sub}</span>
                        </span>
                        <kbd className="shrink-0 rounded bg-zinc-800 px-1 text-[10px] text-zinc-500">⌥{i + 1}</kbd>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">No project highlighted</div>
            )}
          </div>
        </div>

        <div className="hidden shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-950/60 px-4 py-2 text-[11px] text-zinc-500 sm:flex">
          <span>↑↓ move · ↵ select for all sections · ⌥1–8 select &amp; open section</span>
          <span>⌘P / Ctrl+P to toggle</span>
        </div>
      </div>
    </Dialog>
  );
}
