import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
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
  Search,
  Sparkles,
  StickyNote,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api";
import { slackToPlain } from "../lib/slackText";
import { openQuickCapture } from "../lib/quickNoteDraft";
import { openQuickPrompt } from "../lib/quickPromptDraft";
import { NAV_ITEMS } from "../lib/navItems";
import { ShortcutKbd } from "./ui/Kbd";
import { formatBinding, keysFor } from "../lib/shortcuts";
import { Dialog } from "./ui/Dialog";
import type {
  GlobalSearchResult,
  ProjectRecord,
  SkillSummary,
  SlackMessageHit,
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
  /** The sidebar icon of the section a navigation result opens (G-11). */
  navIcon?: LucideIcon;
  badge?: string | null;
  /** Registry shortcut that does the same thing, shown as a hint on the row. */
  shortcutId?: string;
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
  const [slackHits, setSlackHits] = useState<SlackMessageHit[]>([]);
  const [recents, setRecents] = useState<RecentRecord[]>([]);

  const [suggestedId, setSuggestedId] = useState<{ id: string; p: number } | null>(null);
  const latestQuery = useRef("");
  latestQuery.current = query;

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setRemoteHits([]);
      setSlackHits([]);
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

  // Slack message search: >= 3 chars, 300ms after the last keystroke (it is a live Slack call).
  useEffect(() => {
    const q = query.trim();
    setSlackHits([]);
    if (!open || q.length < 3) return;
    const t = window.setTimeout(() => {
      api
        .searchSlackMessages(q)
        .then((hits) => {
          if (latestQuery.current.trim() === q) setSlackHits(hits.slice(0, 6));
        })
        .catch(() => {});
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, open]);

  const routeAll = useMemo(() => {
    // Navigation results use the sidebar's icon and label for the same section (G-11).
    const list: PaletteItem[] = NAV_ITEMS.map((n) => {
      const id = `nav-${n.id}`;
      return {
        id,
        group: "Navigate",
        label: n.label,
        sub: n.description,
        icon: "nav" as const,
        navIcon: n.icon,
        shortcutId: `nav.${n.id}`,
        run: () => {
          saveRecent({ id, label: n.label, sub: n.description, kind: "nav", action: { type: "nav", tab: n.id } });
          onNavigate(n.id);
        },
      };
    });
    list.push({
      id: "act-quick-prompt",
      group: "Quick Action",
      label: "Ask an agent or run a skill",
      shortcutId: "quickprompt.open",
      sub: "Launch an agent, run a /skill, or mention @files from anywhere",
      icon: "skill",
      run: () => openQuickPrompt(),
    });
    list.push({
      id: "act-quick-note",
      group: "Quick Action",
      label: "New quick note",
      shortcutId: "quicknote.capture",
      sub: "Capture a thought, checklist, or screenshot from anywhere",
      icon: "quick_note",
      run: () => openQuickCapture(),
    });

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
      const baseSub = tpl.recipient_label || tpl.body_template.slice(0, 70);
      const sub =
        tpl.suggestion?.state === "follow_up"
          ? `Follow-up${tpl.suggestion.triggered_by_name ? ` after ${tpl.suggestion.triggered_by_name}` : ""} · ${baseSub}`
          : baseSub;
      list.push({
        id: `slack-${tpl.id}`,
        group: "Slack Action",
        label: tpl.name,
        sub,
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

  const slackItems = useMemo<PaletteItem[]>(
    () =>
      slackHits
        .filter((h) => h.permalink)
        .map((h) => ({
          id: `slackmsg-${h.channel_id}-${h.ts}`,
          group: "Slack messages",
          label: slackToPlain(h.text, []).slice(0, 100) || "(no text)",
          sub: `#${h.channel_name}${h.user ? ` · ${h.user}` : ""}`,
          icon: "slack" as const,
          run: () => {
            window.open(h.permalink!, "_blank", "noopener,noreferrer");
          },
        })),
    [slackHits],
  );

  const recentItems = useMemo<PaletteItem[]>(() => {
    return recents.map((r) => ({
      id: `recent-${r.id}`,
      group: "Recent",
      label: r.action.type === "nav" ? (NAV_ITEMS.find((n) => n.id === (r.action as { tab: string }).tab)?.label ?? r.label) : r.label,
      sub: r.sub,
      icon: r.kind,
      navIcon: r.action.type === "nav" ? NAV_ITEMS.find((n) => n.id === (r.action as { tab: string }).tab)?.icon : undefined,
      shortcutId: r.action.type === "nav" ? `nav.${(r.action as { tab: string }).tab}` : undefined,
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
      return [...recentItems, ...routeAll.slice(0, NAV_ITEMS.length + 1)];
    }
    const local = routeAll
      .filter(
        (i) =>
          i.label.toLowerCase().includes(q) ||
          i.sub.toLowerCase().includes(q) ||
          i.group.toLowerCase().includes(q)
      )
      .slice(0, 12);
    return [...local, ...remoteItems].slice(0, 26).concat(slackItems);
  }, [query, routeAll, remoteItems, recentItems, slackItems]);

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


  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (idx: number) => `${listId}-opt-${idx}`;

  useEffect(() => {
    document.getElementById(optionId(activeIdx))?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (item: PaletteItem) => {
    onClose();
    item.run();
  };

  const renderIcon = (item: PaletteItem) => {
    if (item.navIcon) {
      const Icon = item.navIcon;
      return <Icon className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />;
    }
    switch (item.icon) {
      case "skill":
        return <Sparkles className="h-4 w-4 shrink-0 text-indigo-400" aria-hidden />;
      case "slack":
        return <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />;
      case "project":
        return <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" aria-hidden />;
      case "run":
        return <Activity className="h-4 w-4 shrink-0 text-sky-400" aria-hidden />;
      case "quick_note":
        return <StickyNote className="h-4 w-4 shrink-0 text-amber-300" aria-hidden />;
      case "obsidian":
        return <FileText className="h-4 w-4 shrink-0 text-violet-400" aria-hidden />;
      case "task":
        return <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />;
      case "pr":
        return <GitPullRequest className="h-4 w-4 shrink-0 text-cyan-400" aria-hidden />;
      case "recent":
        return <Clock className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />;
      default:
        return <Command className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />;
    }
  };

  // Group consecutive results under one header (G-12); the jev pick gets its own.
  const sections: { title: string; entries: { item: PaletteItem; idx: number }[] }[] = [];
  items.forEach((item, idx) => {
    const title = suggested && item.id === suggested.id ? "Suggested" : item.group;
    const last = sections[sections.length - 1];
    if (last && last.title === title) last.entries.push({ item, idx });
    else sections.push({ title, entries: [{ item, idx }] });
  });

  const q = query.trim();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label="Command palette"
      hideHeader
      initialFocusRef={inputRef}
      className="sm:max-w-xl!"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-zinc-800 px-4 py-3">
        {searchingRemote ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-400" aria-hidden />
        ) : (
          <Search className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />
        )}
        <input
          ref={inputRef}
          role="combobox"
          aria-label="Search commands"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={items[activeIdx] ? optionId(activeIdx) : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
            } else if (e.key === "Enter" && items[activeIdx]) {
              e.preventDefault();
              choose(items[activeIdx]);
            }
          }}
          placeholder="Search runs, notes, Obsidian, tasks, PRs, skills, projects…"
          className="min-w-0 flex-1 bg-transparent text-body text-zinc-100 placeholder-zinc-400 focus-visible:outline-none"
        />
        <kbd className="hidden rounded bg-zinc-800 px-1.5 py-0.5 text-hint text-zinc-400 sm:inline">ESC</kbd>
        <button
          type="button"
          onClick={onClose}
          className="-mr-2 min-h-11 shrink-0 rounded-lg px-3 text-body font-medium text-indigo-300 hover:bg-zinc-800 sm:hidden"
        >
          Cancel
        </button>
      </div>

      <div id={listId} role="listbox" aria-label="Results" className="max-h-[60dvh] overflow-y-auto overscroll-contain p-2 sm:max-h-[26rem]">
        {items.length === 0 ? (
          <div className="py-8 text-center text-caption text-zinc-400">
            {searchingRemote ? "Searching workspace…" : "No matching results"}
          </div>
        ) : (
          sections.map((section, si) => (
            <div key={`${si}-${section.title}`} role="group" aria-labelledby={`${listId}-g-${si}`} className="mb-1">
              <div
                id={`${listId}-g-${si}`}
                role="presentation"
                className="px-3 pb-1 pt-2 text-caption font-semibold text-zinc-400"
              >
                {section.title}
              </div>
              {section.entries.map(({ item, idx }) => (
                <div
                  key={item.id}
                  id={optionId(idx)}
                  role="option"
                  aria-selected={idx === activeIdx}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(item)}
                  className={`flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors sm:min-h-10 ${
                    idx === activeIdx ? "bg-zinc-800" : "hover:bg-zinc-800/70"
                  }`}
                >
                  {renderIcon(item)}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body font-medium text-zinc-100">
                      <Highlight text={item.label} query={q} />
                      {suggested && item.id === suggested.id && (
                        <span className="ml-2 text-caption font-normal text-indigo-300" title={`jev ${suggested.p.toFixed(2)}`}>
                          {item.group}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-caption text-zinc-400">
                      <Highlight text={item.sub} query={q} />
                    </div>
                  </div>
                  {item.shortcutId && <ShortcutKbd id={item.shortcutId} className="hidden shrink-0 sm:inline" />}
                </div>
              ))}
            </div>
          ))
        )}
        {q.length >= 2 && searchingRemote && items.length > 0 && (
          <div className="flex items-center gap-2 px-3 py-2 text-caption text-zinc-400" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Searching runs, notes and PRs…
          </div>
        )}
      </div>
      <div className="hidden items-center justify-between border-t border-zinc-800 bg-zinc-950/60 px-4 py-2 text-caption text-zinc-400 sm:flex">
        <span>↑↓ navigate · Enter to open</span>
        <span>{formatBinding(keysFor("palette.toggle")[0] ?? "")} to toggle</span>
      </div>
    </Dialog>
  );
}

/** The matched part of a result in bold (G-13). */
function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  if (!query) return text;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text;
  return (
    <Fragment>
      {text.slice(0, at)}
      <strong className="font-bold text-zinc-50">{text.slice(at, at + query.length)}</strong>
      {text.slice(at + query.length)}
    </Fragment>
  );
}
