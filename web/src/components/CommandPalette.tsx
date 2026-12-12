import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckSquare,
  Clock,
  Command,
  FileText,
  FolderGit2,
  GitPullRequest,
  Loader2,
  MessageSquare,
  Play,
  Search,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { api } from "../api";
import { openQuickCapture } from "../lib/quickNoteDraft";
import type {
  GlobalSearchResult,
  ProjectRecord,
  SkillSummary,
  SlackTemplate,
} from "../types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  projects: ProjectRecord[];
  skills: SkillSummary[];
  slackTemplates: SlackTemplate[];
  onNavigate: (tab: string) => void;
  onRunSkill: (skill: SkillSummary) => void;
  onSelectSlackTemplate: (tpl: SlackTemplate) => void;
  onSelectProject: (projectId: string) => void;
  onOpenRun?: (runId: string) => void;
  onOpenQuickNote?: (noteId: string) => void;
  onOpenObsidianNote?: (filePath: string) => void;
  onOpenPr?: (projectId: string, prNumber: number) => void;
}

type PaletteIcon =
  | "nav"
  | "skill"
  | "slack"
  | "project"
  | "run"
  | "quick_note"
  | "obsidian"
  | "task"
  | "pr"
  | "recent";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub: string;
  icon: PaletteIcon;
  badge?: string | null;
  run: () => void;
}

interface RecentRecord {
  id: string;
  label: string;
  sub: string;
  kind: PaletteIcon;
  action:
    | { type: "nav"; tab: string }
    | { type: "project"; projectId: string }
    | { type: "run"; runId: string }
    | { type: "quick_note"; noteId: string }
    | { type: "obsidian"; filePath: string }
    | { type: "pr"; projectId: string; prNumber: number };
}

const RECENT_KEY = "wb.palette.recent";
const MAX_RECENT = 6;

function loadRecents(): RecentRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecentRecord[]).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function saveRecent(rec: RecentRecord): void {
  try {
    const prev = loadRecents().filter((r) => r.id !== rec.id);
    localStorage.setItem(RECENT_KEY, JSON.stringify([rec, ...prev].slice(0, MAX_RECENT)));
  } catch {
    // ignore storage errors
  }
}

export function CommandPalette({
  open,
  onClose,
  projects,
  skills,
  slackTemplates,
  onNavigate,
  onRunSkill,
  onSelectSlackTemplate,
  onSelectProject,
  onOpenRun,
  onOpenQuickNote,
  onOpenObsidianNote,
  onOpenPr,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<GlobalSearchResult[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [recents, setRecents] = useState<RecentRecord[]>([]);

  const [suggestedId, setSuggestedId] = useState<{ id: string; p: number } | null>(null);
  const latestQuery = useRef("");
  latestQuery.current = query;

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setRemoteHits([]);
      setRecents(loadRecents());
    }
  }, [open]);

  // Debounced server global search (runs, quick notes, obsidian, tsk tasks, PRs).
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setRemoteHits([]);
      setSearchingRemote(false);
      return;
    }
    setSearchingRemote(true);
    const t = window.setTimeout(() => {
      api
        .globalSearch(q, 6)
        .then((hits) => {
          if (latestQuery.current.trim() !== q) return;
          setRemoteHits(hits);
        })
        .catch(() => {
          if (latestQuery.current.trim() === q) setRemoteHits([]);
        })
        .finally(() => {
          if (latestQuery.current.trim() === q) setSearchingRemote(false);
        });
    }, 180);
    return () => window.clearTimeout(t);
  }, [query, open]);

  const routeAll = useMemo(() => {
    const nav = (id: string, tab: string, label: string, sub: string): PaletteItem => ({
      id,
      group: "Navigate",
      label,
      sub,
      icon: "nav",
      run: () => {
        saveRecent({ id, label, sub, kind: "nav", action: { type: "nav", tab } });
        onNavigate(tab);
      },
    });

    const list: PaletteItem[] = [
      nav("nav-home", "home", "Command Center", "Pinned actions & active overview"),
      nav("nav-projects", "projects", "Projects & Issues", "Browse issues & batch dispatch"),
      nav("nav-runs", "runs", "Runs & Terminal", "Live runs, coordinator monitor & PTY"),
      nav("nav-skills", "skills", "Skills Catalog", "All blubird, workflow & vibexp skills"),
      nav("nav-slack", "slack", "Slack Quick Actions", "Send Good Morning, Leaving, Release Note"),
      nav("nav-pr-review", "pr-review", "PR Review", "Manual diff review, inline comments & approve"),
      {
        id: "act-quick-note",
        group: "Quick Action",
        label: "New Quick Note (⌘J)",
        sub: "Capture a thought, checklist, or screenshot from anywhere",
        icon: "quick_note",
        run: () => openQuickCapture(),
      },
      nav("nav-quick-notes", "quick-notes", "Quick Notes", "Scratchpad inbox, search, pin & promote"),
      nav("nav-notes", "notes", "Notes & Meetings", "Obsidian inline review & Meeting Manager"),
      nav("nav-flows", "flows", "Flows", "Blubird playbook flows, step by step"),
      nav("nav-tasks", "tasks", "Tasks", "tsk board: blocks, reviews, dispatch"),
      nav("nav-vibexp", "vibexp", "VibeXP", "Team knowledge: memories, artifacts, blueprints, feed"),
      nav("nav-make", "make", "Make", "Run Makefile targets: make restart, build, test…"),
      nav("nav-settings", "settings", "Settings", "Scan roots, Obsidian vault & CLI health"),
    ];

    for (const s of skills) {
      list.push({
        id: `skill-${s.id}`,
        group: "Run Skill",
        label: s.command,
        sub: s.description.slice(0, 90),
        icon: "skill",
        run: () => onRunSkill(s),
      });
    }
    for (const tpl of slackTemplates) {
      list.push({
        id: `slack-${tpl.id}`,
        group: "Slack Action",
        label: tpl.name,
        sub: tpl.recipient_label || tpl.body_template.slice(0, 70),
        icon: "slack",
        run: () => onSelectSlackTemplate(tpl),
      });
    }
    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        group: "Switch Project",
        label: p.name,
        sub: p.github_repo || p.path,
        icon: "project",
        run: () => {
          saveRecent({
            id: `proj-${p.id}`,
            label: p.name,
            sub: p.github_repo || p.path,
            kind: "project",
            action: { type: "project", projectId: p.id },
          });
          onSelectProject(p.id);
        },
      });
    }

    return list;
  }, [skills, slackTemplates, projects, onNavigate, onRunSkill, onSelectSlackTemplate, onSelectProject]);

  const remoteItems = useMemo<PaletteItem[]>(() => {
    return remoteHits.map((h) => {
      const group =
        h.kind === "run"
          ? "Run"
          : h.kind === "quick_note"
            ? "Quick Note"
            : h.kind === "obsidian"
              ? "Obsidian"
              : h.kind === "task"
                ? "Task"
                : "PR";
      return {
        id: `remote-${h.id}`,
        group,
        label: h.title,
        sub: h.subtitle,
        icon: h.kind,
        badge: h.badge,
        run: () => {
          if (h.kind === "run" && h.run_id && onOpenRun) {
            saveRecent({
              id: `remote-${h.id}`,
              label: h.title,
              sub: h.subtitle,
              kind: "run",
              action: { type: "run", runId: h.run_id },
            });
            onOpenRun(h.run_id);
          } else if (h.kind === "quick_note" && h.note_id && onOpenQuickNote) {
            saveRecent({
              id: `remote-${h.id}`,
              label: h.title,
              sub: h.subtitle,
              kind: "quick_note",
              action: { type: "quick_note", noteId: h.note_id },
            });
            onOpenQuickNote(h.note_id);
          } else if (h.kind === "obsidian" && h.file_path && onOpenObsidianNote) {
            saveRecent({
              id: `remote-${h.id}`,
              label: h.title,
              sub: h.subtitle,
              kind: "obsidian",
              action: { type: "obsidian", filePath: h.file_path },
            });
            onOpenObsidianNote(h.file_path);
          } else if (h.kind === "pr" && h.project_id && h.pr_number && onOpenPr) {
            saveRecent({
              id: `remote-${h.id}`,
              label: h.title,
              sub: h.subtitle,
              kind: "pr",
              action: { type: "pr", projectId: h.project_id, prNumber: h.pr_number },
            });
            onOpenPr(h.project_id, h.pr_number);
          } else if (h.kind === "task") {
            onNavigate("tasks");
          }
        },
      };
    });
  }, [remoteHits, onOpenRun, onOpenQuickNote, onOpenObsidianNote, onOpenPr, onNavigate]);

  const recentItems = useMemo<PaletteItem[]>(() => {
    return recents.map((r) => ({
      id: `recent-${r.id}`,
      group: "Recent",
      label: r.label,
      sub: r.sub,
      icon: r.kind,
      run: () => {
        const a = r.action;
        if (a.type === "nav") onNavigate(a.tab);
        else if (a.type === "project") onSelectProject(a.projectId);
        else if (a.type === "run" && onOpenRun) onOpenRun(a.runId);
        else if (a.type === "quick_note" && onOpenQuickNote) onOpenQuickNote(a.noteId);
        else if (a.type === "obsidian" && onOpenObsidianNote) onOpenObsidianNote(a.filePath);
        else if (a.type === "pr" && onOpenPr) onOpenPr(a.projectId, a.prNumber);
      },
    }));
  }, [recents, onNavigate, onSelectProject, onOpenRun, onOpenQuickNote, onOpenObsidianNote, onOpenPr]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return [...recentItems, ...routeAll.slice(0, 14)];
    }
    const local = routeAll
      .filter(
        (i) =>
          i.label.toLowerCase().includes(q) ||
          i.sub.toLowerCase().includes(q) ||
          i.group.toLowerCase().includes(q)
      )
      .slice(0, 12);
    return [...local, ...remoteItems].slice(0, 26);
  }, [query, routeAll, remoteItems, recentItems]);

  // Natural-language routing (jev): >= 3 words, debounced; stale answers are dropped.
  const routeOptions = useMemo(
    () => routeAll.slice(0, 250).map((i) => ({ id: i.id, label: i.label, description: `${i.group}: ${i.sub}` })),
    [routeAll]
  );

  useEffect(() => {
    setSuggestedId(null);
    const q = query.trim();
    if (!open || q.split(/\s+/).filter(Boolean).length < 3) return;
    const t = setTimeout(() => {
      api
        .jevRoute(q, routeOptions)
        .then((r) => {
          if (latestQuery.current.trim() !== q) return;
          if (r.id && r.confidence >= 0.5) setSuggestedId({ id: r.id, p: r.confidence });
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [query, open, routeOptions]);

  const suggested = useMemo(() => {
    if (!suggestedId) return null;
    const hit = routeAll.find((i) => i.id === suggestedId.id);
    return hit ? { ...hit, p: suggestedId.p } : null;
  }, [suggestedId, routeAll]);

  const items = useMemo(
    () => (suggested ? [suggested, ...filteredItems.filter((i) => i.id !== suggested.id)] : filteredItems),
    [suggested, filteredItems]
  );

  useEffect(() => {
    setActiveIdx(0);
  }, [query, items.length]);

  if (!open) return null;

  const renderIcon = (icon: PaletteIcon) => {
    switch (icon) {
      case "skill":
        return <Sparkles className="h-4 w-4 shrink-0 text-indigo-400" />;
      case "slack":
        return <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" />;
      case "project":
        return <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" />;
      case "run":
        return <Activity className="h-4 w-4 shrink-0 text-sky-400" />;
      case "quick_note":
        return <StickyNote className="h-4 w-4 shrink-0 text-amber-300" />;
      case "obsidian":
        return <FileText className="h-4 w-4 shrink-0 text-violet-400" />;
      case "task":
        return <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" />;
      case "pr":
        return <GitPullRequest className="h-4 w-4 shrink-0 text-cyan-400" />;
      case "recent":
        return <Clock className="h-4 w-4 shrink-0 text-zinc-400" />;
      default:
        return <Command className="h-4 w-4 shrink-0 text-zinc-400" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-0 pt-safe sm:p-4 sm:pt-20 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-dvh max-h-dvh w-full max-w-xl flex-col overflow-hidden border-zinc-800 bg-zinc-900 shadow-2xl sm:h-auto sm:max-h-[85dvh] sm:rounded-xl sm:border pb-safe sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-zinc-800 px-4 py-3">
          {searchingRemote ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-400" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-zinc-400" />
          )}
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
              } else if (e.key === "Enter" && items[activeIdx]) {
                e.preventDefault();
                items[activeIdx].run();
                onClose();
              }
            }}
            placeholder="Search runs, notes, Obsidian, tasks, PRs, skills, projects…"
            className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <kbd className="hidden rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 sm:inline">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium text-indigo-300 hover:bg-zinc-800 sm:hidden"
          >
            Cancel
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:max-h-[26rem] sm:flex-none">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              {searchingRemote ? "Searching workspace…" : "No matching results"}
            </div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className={`flex min-h-12 w-full items-center justify-between rounded-lg px-3 py-2 text-left sm:min-h-0 transition-colors ${
                  idx === activeIdx ? "bg-zinc-800" : "hover:bg-zinc-800/70"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {renderIcon(item.icon)}
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-zinc-100">
                      {item.label}
                      {suggested && item.id === suggested.id && (
                        <span
                          className="ml-2 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-normal text-indigo-300"
                          title={`jev ${suggested.p.toFixed(2)}`}
                        >
                          Suggested
                        </span>
                      )}
                    </div>
                    <div className="truncate text-xs text-zinc-400">{item.sub}</div>
                  </div>
                </div>
                <span className="ml-3 shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 border border-zinc-700/50">
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="hidden items-center justify-between border-t border-zinc-800 bg-zinc-950/60 px-4 py-2 text-[11px] text-zinc-500 sm:flex">
          <span className="flex items-center gap-1.5">
            <Play className="h-3 w-3" /> ↑↓ navigate · Enter to open
          </span>
          <span>⇧⌘K to toggle</span>
        </div>
      </div>
    </div>
  );
}
