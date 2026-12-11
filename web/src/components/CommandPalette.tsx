import { useEffect, useMemo, useRef, useState } from "react";
import { Command, FolderGit2, MessageSquare, Play, Search, Sparkles } from "lucide-react";
import { api } from "../api";
import { openQuickCapture } from "../lib/quickNoteDraft";
import type { ProjectRecord, SkillSummary, SlackTemplate } from "../types";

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
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  const [suggestedId, setSuggestedId] = useState<{ id: string; p: number } | null>(null);
  const latestQuery = useRef("");
  latestQuery.current = query;

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const routeAll = useMemo(() => {
    const list: {
      id: string;
      group: string;
      label: string;
      sub: string;
      icon: "nav" | "skill" | "slack" | "project";
      run: () => void;
    }[] = [
      { id: "nav-home", group: "Navigate", label: "Command Center", sub: "Pinned actions & active overview", icon: "nav", run: () => onNavigate("home") },
      { id: "nav-projects", group: "Navigate", label: "Projects & Issues", sub: "Browse issues & batch dispatch", icon: "nav", run: () => onNavigate("projects") },
      { id: "nav-runs", group: "Navigate", label: "Runs & Terminal", sub: "Live runs, coordinator monitor & PTY", icon: "nav", run: () => onNavigate("runs") },
      { id: "nav-skills", group: "Navigate", label: "Skills Catalog", sub: "All blubird, workflow & vibexp skills", icon: "nav", run: () => onNavigate("skills") },
      { id: "nav-slack", group: "Navigate", label: "Slack Quick Actions", sub: "Send Good Morning, Leaving, Release Note", icon: "nav", run: () => onNavigate("slack") },
      { id: "nav-pr-review", group: "Navigate", label: "PR Review", sub: "Manual diff review, inline comments & approve", icon: "nav", run: () => onNavigate("pr-review") },
      { id: "act-quick-note", group: "Quick Action", label: "New Quick Note (⌘J)", sub: "Capture a thought, checklist, or screenshot from anywhere", icon: "nav", run: () => openQuickCapture() },
      { id: "nav-quick-notes", group: "Navigate", label: "Quick Notes", sub: "Scratchpad inbox, search, pin & promote", icon: "nav", run: () => onNavigate("quick-notes") },
      { id: "nav-notes", group: "Navigate", label: "Notes & Meetings", sub: "Obsidian inline review & Meeting Manager", icon: "nav", run: () => onNavigate("notes") },
      { id: "nav-flows", group: "Navigate", label: "Flows", sub: "Blubird playbook flows, step by step", icon: "nav", run: () => onNavigate("flows") },
      { id: "nav-tasks", group: "Navigate", label: "Tasks", sub: "tsk board: blocks, reviews, dispatch", icon: "nav", run: () => onNavigate("tasks") },
      { id: "nav-vibexp", group: "Navigate", label: "VibeXP", sub: "Team knowledge: memories, artifacts, blueprints, feed", icon: "nav", run: () => onNavigate("vibexp") },
      { id: "nav-make", group: "Navigate", label: "Make", sub: "Run Makefile targets: make restart, build, test…", icon: "nav", run: () => onNavigate("make") },
      { id: "nav-settings", group: "Navigate", label: "Settings", sub: "Scan roots, Obsidian vault & CLI health", icon: "nav", run: () => onNavigate("settings") },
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
        run: () => onSelectProject(p.id),
      });
    }

    return list;
  }, [skills, slackTemplates, projects, onNavigate, onRunSkill, onSelectSlackTemplate, onSelectProject]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = routeAll;
    if (!q) return list.slice(0, 18);
    return list
      .filter(
        (i) =>
          i.label.toLowerCase().includes(q) ||
          i.sub.toLowerCase().includes(q) ||
          i.group.toLowerCase().includes(q)
      )
      .slice(0, 20);
  }, [query, routeAll]);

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

  if (!open) return null;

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
          <Search className="h-4 w-4 shrink-0 text-zinc-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && items[0]) {
                items[0].run();
                onClose();
              }
            }}
            placeholder="Jump to page, run a skill, send Slack template, open project..."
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

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:max-h-96 sm:flex-none">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              No matching commands
            </div>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className="flex min-h-12 w-full items-center justify-between rounded-lg px-3 py-2 text-left sm:min-h-0 hover:bg-zinc-800/80 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {item.icon === "skill" && <Sparkles className="h-4 w-4 shrink-0 text-indigo-400" />}
                  {item.icon === "slack" && <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" />}
                  {item.icon === "project" && <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" />}
                  {item.icon === "nav" && <Command className="h-4 w-4 shrink-0 text-zinc-400" />}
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
                <span className="ml-3 shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="hidden items-center justify-between border-t border-zinc-800 bg-zinc-950/60 px-4 py-2 text-[11px] text-zinc-500 sm:flex">
          <span className="flex items-center gap-1.5">
            <Play className="h-3 w-3" /> Press Enter to execute top match
          </span>
          <span>⇧⌘K to toggle</span>
        </div>
      </div>
    </div>
  );
}
