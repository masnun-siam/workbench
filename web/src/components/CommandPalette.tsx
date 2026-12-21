// @ui-tokens
import { Fragment, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckSquare,
  Clock,
  Command,
  CornerDownLeft,
  FileText,
  FolderGit2,
  GitPullRequest,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Play,
  Search,
  ShieldAlert,
  Sparkles,
  StickyNote,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api";
import { slackToPlain } from "../lib/slackText";
import { openQuickCapture } from "../lib/quickNoteDraft";
import { NAV_ITEMS } from "../lib/navItems";
import { scoreText } from "../lib/fuzzy";
import { frecencyReader, recordPaletteUse } from "../lib/paletteFrecency";
import { collectPaletteActions, type PaletteCommand, type PaletteSubAction } from "../lib/paletteActions";
import { parsePaletteQuery, PREFIXES, type PaletteMode } from "../lib/palettePrefix";
import type { PagePromptContext } from "../lib/quickPromptDraft";
import { useLaunchPinnedAction } from "../lib/useQuickPromptLaunch";
import { useToast } from "../lib/toast";
import { Kbd, ShortcutKbd } from "./ui/Kbd";
import { formatBinding, keysFor } from "../lib/shortcuts";
import { Dialog, useDialogLayer } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { QuickPromptComposer, type QuickPromptSeed } from "./QuickPromptComposer";
import type {
  AttentionItem,
  Engine,
  GlobalSearchResult,
  PermissionMode,
  PinnedAction,
  ProjectRecord,
  SkillSummary,
  SlackMessageHit,
  SlackTemplate,
} from "../types";

/** How the palette opens: search (⌘⇧K) or straight into the agent composer (⌘/). */
export interface PaletteOpenRequest {
  nonce: number;
  view: "search" | "agent";
  seed?: Omit<QuickPromptSeed, "nonce">;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  /** The view on screen, so ⌘/ and ⌘⇧K toggle against what the user sees. */
  onViewChange?: (view: "search" | "agent") => void;
  request: PaletteOpenRequest;
  projects: ProjectRecord[];
  skills: SkillSummary[];
  slackTemplates: SlackTemplate[];
  pinnedActions: PinnedAction[];
  attentionItems: AttentionItem[];
  pageContext: PagePromptContext | null;
  globalProjectId: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onNavigate: (tab: string) => void;
  onRunSkill: (skill: SkillSummary) => void;
  onSelectSlackTemplate: (tpl: SlackTemplate) => void;
  onSelectProject: (projectId: string) => void;
  onOpenAttentionItem: (item: AttentionItem) => void;
  onOpenTerminal?: (project: ProjectRecord | null) => unknown;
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
  | "recent"
  | "command"
  | "pinned"
  | "attention";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub: string;
  icon: PaletteIcon;
  /** Overrides `icon` (page actions, sidebar sections). */
  Icon?: LucideIcon;
  badge?: string | null;
  keywords?: string;
  /** Registry shortcut that does the same thing, shown as a hint on the row. */
  shortcutId?: string;
  /** Outward/destructive: ask once more with this text. */
  confirm?: string;
  run: () => unknown;
  alt?: { label: string; run: () => unknown; stay?: boolean };
  actions?: PaletteSubAction[];
  /** The row switches the palette's own view instead of closing it. */
  stay?: boolean;
  /** Learns frecency (fallback rows don't). */
  record?: boolean;
  /** Fixed ranking boost (page actions sit above search results). */
  boost?: number;
  matchIdx?: number[];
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

type View =
  | { kind: "search" }
  | { kind: "agent"; seed: QuickPromptSeed | null }
  | { kind: "actions"; item: PaletteItem }
  | { kind: "confirm"; label: string; id: string; run: () => unknown; stay?: boolean; back: View };

const RECENT_KEY = "wb.palette.recent";
const MAX_RECENT = 6;
/** Rows in the "before you type" sections (Needs you + Pinned + Recent). */
const EMPTY_STATE_ROWS = 8;
const LONG_PRESS_MS = 500;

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

const SEVERITY_RANK: Record<AttentionItem["severity"], number> = { urgent: 0, warning: 1, info: 2 };

function isPrAttention(a: AttentionItem): boolean {
  return a.kind === "pr_failing_ci" || a.kind === "pr_needs_review";
}

function fromCommand(cmd: PaletteCommand, fallbackGroup: string, boost = 0): PaletteItem {
  return {
    id: cmd.id,
    group: cmd.group ?? fallbackGroup,
    label: cmd.label,
    sub: cmd.sub ?? "",
    icon: "command",
    Icon: cmd.icon,
    keywords: cmd.keywords,
    confirm: cmd.confirm,
    run: cmd.run,
    alt: cmd.alt,
    actions: cmd.actions,
    boost,
  };
}

export function CommandPalette({
  open,
  onClose,
  onViewChange,
  request,
  projects,
  skills,
  slackTemplates,
  pinnedActions,
  attentionItems,
  pageContext,
  globalProjectId,
  defaultEngine,
  defaultPermissionMode,
  onNavigate,
  onRunSkill,
  onSelectSlackTemplate,
  onSelectProject,
  onOpenAttentionItem,
  onOpenTerminal,
  onOpenRun,
  onOpenQuickNote,
  onOpenObsidianNote,
  onOpenPr,
}: CommandPaletteProps) {
  const toast = useToast();
  const launchPinned = useLaunchPinnedAction(projects);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [subIdx, setSubIdx] = useState(0);
  const [view, setView] = useState<View>({ kind: "search" });
  const [remoteHits, setRemoteHits] = useState<GlobalSearchResult[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [slackHits, setSlackHits] = useState<SlackMessageHit[]>([]);
  const [recents, setRecents] = useState<RecentRecord[]>([]);
  const [suggestedId, setSuggestedId] = useState<{ id: string; p: number } | null>(null);
  const latestQuery = useRef("");
  latestQuery.current = query;
  const seedNonce = useRef(0);

  const { mode, text } = parsePaletteQuery(query);

  // The app's ⌘/ and ⌘⇧K toggle against the visible view; it is reported when it changes
  // (not from an effect, which would report the stale view for one render after reopening).
  const toAgent = (seed: Omit<QuickPromptSeed, "nonce"> = {}) => {
    seedNonce.current += 1;
    setView({ kind: "agent", seed: { ...seed, nonce: seedNonce.current } });
    onViewChange?.("agent");
  };
  const toSearch = () => {
    setView({ kind: "search" });
    onViewChange?.("search");
  };

  useEffect(() => {
    if (!open) {
      // Reopen from scratch: a closed palette must not come back on an actions/confirm view.
      setView({ kind: "search" });
      return;
    }
    setQuery("");
    setActiveIdx(0);
    setRemoteHits([]);
    setSlackHits([]);
    setRecents(loadRecents());
    if (request.view === "agent") toAgent(request.seed);
    else {
      setView({ kind: "search" });
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open, request.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Search box changes; "?" switches to the composer in the same event, so no keystroke is lost. */
  const changeQuery = (next: string) => {
    const parsed = parsePaletteQuery(next);
    if (parsed.mode === "agent") {
      setQuery("");
      toAgent(parsed.text ? { prompt: parsed.text } : {});
      return;
    }
    setQuery(next);
  };

  // Escape inside actions/confirm goes back to search instead of closing the palette.
  useDialogLayer(open && (view.kind === "actions" || view.kind === "confirm"), {
    modal: false,
    onEscape: () => goBack(),
  });

  const goBack = () => {
    if (view.kind === "confirm") setView(view.back);
    else setView({ kind: "search" });
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const remoteOn = mode === "all" || mode === "prs";
  // Debounced server global search (runs, quick notes, obsidian, tsk tasks, PRs).
  useEffect(() => {
    if (!open || !remoteOn || text.length < 2) {
      setRemoteHits([]);
      setSearchingRemote(false);
      return;
    }
    const q = text;
    setSearchingRemote(true);
    const t = window.setTimeout(() => {
      api
        .globalSearch(q, mode === "prs" ? 12 : 6)
        .then((hits) => {
          if (parsePaletteQuery(latestQuery.current).text !== q) return;
          setRemoteHits(hits);
        })
        .catch(() => {
          if (parsePaletteQuery(latestQuery.current).text === q) setRemoteHits([]);
        })
        .finally(() => {
          if (parsePaletteQuery(latestQuery.current).text === q) setSearchingRemote(false);
        });
    }, 180);
    return () => window.clearTimeout(t);
  }, [text, mode, open, remoteOn]);

  // Slack message search: a live Slack call, so >= 3 chars (2 in ! mode) and 300ms after the last key.
  const slackOn = mode === "all" || mode === "slack";
  useEffect(() => {
    setSlackHits([]);
    if (!open || !slackOn || text.length < (mode === "slack" ? 2 : 3)) return;
    const q = text;
    const t = window.setTimeout(() => {
      api
        .searchSlackMessages(q)
        .then((hits) => {
          if (parsePaletteQuery(latestQuery.current).text === q) setSlackHits(hits.slice(0, mode === "slack" ? 12 : 6));
        })
        .catch(() => {});
    }, 300);
    return () => window.clearTimeout(t);
  }, [text, mode, open, slackOn]);

  /* ---------- candidates ---------- */

  // Read when the palette renders (pages register while visible); not reactive on purpose.
  const pageItems = open ? collectPaletteActions("page").map((c) => fromCommand(c, "On this page", 25)) : [];
  const globalItems = open ? collectPaletteActions("global").map((c) => fromCommand(c, "Workbench")) : [];

  const quickItems = useMemo<PaletteItem[]>(
    () => [
      {
        id: "act-quick-prompt",
        group: "Quick Action",
        label: "Ask an agent or run a skill",
        shortcutId: "quickprompt.open",
        sub: "Launch an agent, run a /skill, or mention @files",
        icon: "skill",
        keywords: "prompt launch claude codex",
        stay: true,
        run: () => toAgent(),
      },
      {
        id: "act-quick-note",
        group: "Quick Action",
        label: "New quick note",
        shortcutId: "quicknote.capture",
        sub: "Capture a thought, checklist, or screenshot",
        icon: "quick_note",
        run: () => openQuickCapture(),
      },
    ],
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const navItems = useMemo<PaletteItem[]>(
    () =>
      NAV_ITEMS.map((n) => {
        const id = `nav-${n.id}`;
        return {
          id,
          group: "Navigate",
          label: n.label,
          sub: n.description,
          icon: "nav" as const,
          Icon: n.icon,
          keywords: "go to open page",
          shortcutId: `nav.${n.id}`,
          run: () => {
            saveRecent({ id, label: n.label, sub: n.description, kind: "nav", action: { type: "nav", tab: n.id } });
            onNavigate(n.id);
          },
        };
      }),
    [onNavigate],
  );

  const skillItems = useMemo<PaletteItem[]>(
    () =>
      skills.map((s) => ({
        id: `skill-${s.id}`,
        group: "Run Skill",
        label: s.command,
        sub: s.description.slice(0, 90),
        icon: "skill" as const,
        run: () => onRunSkill(s),
        alt: { label: "Write a prompt for it", stay: true, run: () => toAgent({ skill: s }) },
        actions: [
          { id: "run", label: "Run with options…", run: () => onRunSkill(s) },
          { id: "compose", label: "Write a prompt for it", stay: true, run: () => toAgent({ skill: s }) },
        ],
      })),
    [skills, onRunSkill], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const slackTemplateItems = useMemo<PaletteItem[]>(
    () =>
      slackTemplates.map((tpl) => {
        const baseSub = tpl.recipient_label || tpl.body_template.slice(0, 70);
        const sub =
          tpl.suggestion?.state === "follow_up"
            ? `Follow-up${tpl.suggestion.triggered_by_name ? ` after ${tpl.suggestion.triggered_by_name}` : ""} · ${baseSub}`
            : baseSub;
        return {
          id: `slack-${tpl.id}`,
          group: "Slack Action",
          label: tpl.name,
          sub,
          icon: "slack" as const,
          keywords: "slack message send",
          run: () => onSelectSlackTemplate(tpl),
        };
      }),
    [slackTemplates, onSelectSlackTemplate],
  );

  const projectItems = useMemo<PaletteItem[]>(
    () =>
      projects.map((p) => {
        const switchTo = () => {
          saveRecent({
            id: `proj-${p.id}`,
            label: p.name,
            sub: p.github_repo || p.path,
            kind: "project",
            action: { type: "project", projectId: p.id },
          });
          onSelectProject(p.id);
        };
        const actions: PaletteSubAction[] = [
          { id: "switch", label: "Switch to this project", run: switchTo },
          { id: "ask", label: "Ask an agent in this project", stay: true, run: () => toAgent({ projectId: p.id }) },
        ];
        if (onOpenTerminal) actions.push({ id: "terminal", label: "Open a terminal here", run: () => onOpenTerminal(p) });
        return {
          id: `proj-${p.id}`,
          group: "Switch Project",
          label: p.name,
          sub: p.github_repo || p.path,
          icon: "project" as const,
          run: switchTo,
          alt: onOpenTerminal ? { label: "Open a terminal here", run: () => onOpenTerminal(p) } : undefined,
          actions,
        };
      }),
    [projects, onSelectProject, onOpenTerminal], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const pinnedItems = useMemo<PaletteItem[]>(
    () =>
      pinnedActions.map((a) => {
        const proj = projects.find((p) => p.id === a.project_id)?.name;
        return {
          id: `pin-${a.id}`,
          group: "Pinned",
          label: a.title,
          sub: [proj, a.engine].filter(Boolean).join(" · "),
          icon: "pinned" as const,
          keywords: `pinned ${a.skill_id}`,
          run: () => launchPinned(a),
        };
      }),
    [pinnedActions, projects, launchPinned],
  );

  const attentionRows = useMemo<PaletteItem[]>(() => {
    return attentionItems
      .filter((a) => !a.dismissed && !a.snoozed_until)
      .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .map((a) => {
        const actions: PaletteSubAction[] = [{ id: "open", label: "Open", run: () => onOpenAttentionItem(a) }];
        if (a.kind === "pr_failing_ci" && a.project_id && a.pr_number) {
          const pid = a.project_id;
          const n = a.pr_number;
          actions.push({
            id: "rerun",
            label: "Rerun failed checks",
            run: async () => {
              const res = await api.rerunFailedChecks(pid, n);
              toast.info(res.rerun.length ? `Rerunning ${res.rerun.length} check(s) on #${n}` : `No failed checks to rerun on #${n}`);
            },
          });
        }
        if (a.pr_url) {
          const url = a.pr_url;
          actions.push({ id: "github", label: "Open on GitHub", run: () => window.open(url, "_blank", "noopener,noreferrer") });
        }
        if (a.project_id && a.pr_number && onOpenPr) {
          const pid = a.project_id;
          const n = a.pr_number;
          actions.push({ id: "review", label: "Open in PR Review", run: () => onOpenPr(pid, n) });
        }
        return {
          id: `att-${a.key}`,
          group: "Needs you",
          label: a.title,
          sub: [a.subtitle, a.project_name].filter(Boolean).join(" · "),
          icon: "attention" as const,
          Icon: a.severity === "urgent" ? ShieldAlert : a.kind.startsWith("pr_") ? GitPullRequest : a.kind.startsWith("run_") ? Activity : AlertTriangle,
          keywords: `needs you ${a.kind.replace(/_/g, " ")}`,
          run: () => onOpenAttentionItem(a),
          alt: actions[1] ? { label: actions[1].label, run: actions[1].run } : undefined,
          actions: actions.length > 1 ? actions : undefined,
          record: false,
        };
      });
  }, [attentionItems, onOpenAttentionItem, onOpenPr, toast]);

  const prAttentionIds = useMemo(
    () => new Set(attentionItems.filter(isPrAttention).map((a) => `att-${a.key}`)),
    [attentionItems],
  );

  const remoteItems = useMemo<PaletteItem[]>(() => {
    return remoteHits
      .filter((h) => mode !== "prs" || h.kind === "pr")
      .map((h) => {
        const group =
          h.kind === "run" ? "Run" : h.kind === "quick_note" ? "Quick Note" : h.kind === "obsidian" ? "Obsidian" : h.kind === "task" ? "Task" : "PR";
        const item: PaletteItem = {
          id: `remote-${h.id}`,
          group,
          label: h.title,
          sub: h.subtitle,
          icon: h.kind,
          badge: h.badge,
          record: false,
          run: () => {
            if (h.kind === "run" && h.run_id && onOpenRun) {
              saveRecent({ id: item.id, label: h.title, sub: h.subtitle, kind: "run", action: { type: "run", runId: h.run_id } });
              onOpenRun(h.run_id);
            } else if (h.kind === "quick_note" && h.note_id && onOpenQuickNote) {
              saveRecent({ id: item.id, label: h.title, sub: h.subtitle, kind: "quick_note", action: { type: "quick_note", noteId: h.note_id } });
              onOpenQuickNote(h.note_id);
            } else if (h.kind === "obsidian" && h.file_path && onOpenObsidianNote) {
              saveRecent({ id: item.id, label: h.title, sub: h.subtitle, kind: "obsidian", action: { type: "obsidian", filePath: h.file_path } });
              onOpenObsidianNote(h.file_path);
            } else if (h.kind === "pr" && h.project_id && h.pr_number && onOpenPr) {
              saveRecent({ id: item.id, label: h.title, sub: h.subtitle, kind: "pr", action: { type: "pr", projectId: h.project_id, prNumber: h.pr_number } });
              onOpenPr(h.project_id, h.pr_number);
            } else if (h.kind === "task") {
              onNavigate("tasks");
            }
          },
        };
        if (h.kind === "pr" && h.project_id && h.pr_number) {
          const pid = h.project_id;
          const n = h.pr_number;
          const rerun = async () => {
            const res = await api.rerunFailedChecks(pid, n);
            toast.info(res.rerun.length ? `Rerunning ${res.rerun.length} check(s) on #${n}` : `No failed checks to rerun on #${n}`);
          };
          item.alt = { label: "Rerun failed checks", run: rerun };
          item.actions = [
            { id: "open", label: "Open in PR Review", run: item.run },
            { id: "rerun", label: "Rerun failed checks", run: rerun },
            { id: "ask", label: "Ask an agent about it", stay: true, run: () => toAgent({ prompt: `PR #${n}: ${h.title}\n\n`, projectId: pid }) },
          ];
        }
        if (h.kind === "run" && h.run_id) {
          const runId = h.run_id;
          item.alt = { label: "Open its terminal", run: () => api.openRunTerminal(runId).then(() => onOpenRun?.(runId)) };
          item.actions = [
            { id: "open", label: "Open run", run: item.run },
            { id: "terminal", label: "Open its terminal", run: item.alt.run },
            { id: "copy", label: "Copy run id", run: () => navigator.clipboard?.writeText(runId) },
            { id: "stop", label: "Stop run", confirm: `Stop “${h.title}”`, run: () => api.cancelRun(runId) },
          ];
        }
        return item;
      });
  }, [remoteHits, mode, onOpenRun, onOpenQuickNote, onOpenObsidianNote, onOpenPr, onNavigate, toast]); // eslint-disable-line react-hooks/exhaustive-deps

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
          record: false,
          run: () => {
            window.open(h.permalink!, "_blank", "noopener,noreferrer");
          },
        })),
    [slackHits],
  );

  const recentItems = useMemo<PaletteItem[]>(() => {
    return recents.map((r) => {
      const nav = r.action.type === "nav" ? NAV_ITEMS.find((n) => n.id === (r.action as { tab: string }).tab) : undefined;
      return {
        id: `recent-${r.id}`,
        group: "Recent",
        label: nav?.label ?? r.label,
        sub: r.sub,
        icon: r.kind,
        Icon: nav?.icon,
        record: false,
        shortcutId: nav ? `nav.${nav.id}` : undefined,
        run: () => {
          const a = r.action;
          if (a.type === "nav") onNavigate(a.tab);
          else if (a.type === "project") onSelectProject(a.projectId);
          else if (a.type === "run" && onOpenRun) onOpenRun(a.runId);
          else if (a.type === "quick_note" && onOpenQuickNote) onOpenQuickNote(a.noteId);
          else if (a.type === "obsidian" && onOpenObsidianNote) onOpenObsidianNote(a.filePath);
          else if (a.type === "pr" && onOpenPr) onOpenPr(a.projectId, a.prNumber);
        },
      };
    });
  }, [recents, onNavigate, onSelectProject, onOpenRun, onOpenQuickNote, onOpenObsidianNote, onOpenPr]);

  // Natural-language routing (jev): >= 3 words, debounced; stale answers are dropped.
  const routeAll = useMemo(
    () => [...quickItems, ...navItems, ...skillItems, ...slackTemplateItems, ...projectItems, ...pinnedItems],
    [quickItems, navItems, skillItems, slackTemplateItems, projectItems, pinnedItems],
  );
  const routeOptions = useMemo(
    () => routeAll.slice(0, 250).map((i) => ({ id: i.id, label: i.label, description: `${i.group}: ${i.sub}` })),
    [routeAll],
  );
  useEffect(() => {
    setSuggestedId(null);
    if (!open || mode !== "all" || text.split(/\s+/).filter(Boolean).length < 3) return;
    const q = text;
    const t = setTimeout(() => {
      api
        .jevRoute(q, routeOptions)
        .then((r) => {
          if (parsePaletteQuery(latestQuery.current).text !== q) return;
          if (r.id && r.confidence >= 0.5) setSuggestedId({ id: r.id, p: r.confidence });
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [text, mode, open, routeOptions]);

  /* ---------- ranking ---------- */

  const candidatesFor = (m: PaletteMode): PaletteItem[] => {
    switch (m) {
      case "commands":
        return [...pageItems, ...globalItems, ...quickItems, ...pinnedItems, ...navItems];
      case "skills":
        return skillItems;
      case "projects":
        return projectItems;
      case "prs":
        return attentionRows.filter((r) => prAttentionIds.has(r.id));
      case "slack":
        return slackTemplateItems;
      default:
        return [
          ...pageItems,
          ...globalItems,
          ...quickItems,
          ...attentionRows,
          ...pinnedItems,
          ...navItems,
          ...skillItems,
          ...slackTemplateItems,
          ...projectItems,
        ];
    }
  };

  const fallbackItems = (t: string): PaletteItem[] => {
    if (!t || (mode !== "all" && mode !== "commands")) return [];
    const group = `Use “${t.length > 40 ? `${t.slice(0, 40)}…` : t}”`;
    const rows: PaletteItem[] = [
      { id: "fb-agent", group, label: "Ask an agent", sub: t, icon: "skill", record: false, stay: true, run: () => toAgent({ prompt: t }) },
      { id: "fb-note", group, label: "Save as a quick note", sub: t, icon: "quick_note", record: false, run: () => openQuickCapture({ body: t }) },
    ];
    if (mode === "all") {
      rows.push({ id: "fb-slack", group, label: "Search Slack messages", sub: t, icon: "slack", record: false, stay: true, run: () => setQuery(`!${t}`) });
    }
    return rows;
  };

  const items = useMemo<PaletteItem[]>(() => {
    if (!open || view.kind === "agent") return [];
    const frecency = frecencyReader();

    if (mode === "all" && !text) {
      // Before you type: this page's actions, then Needs you → Pinned → Recent (≤ 8 rows), then quick actions.
      const needs = attentionRows.slice(0, 4);
      const pins = pinnedItems.slice(0, Math.min(3, EMPTY_STATE_ROWS - needs.length));
      const rec = recentItems.slice(0, EMPTY_STATE_ROWS - needs.length - pins.length);
      return [...pageItems.slice(0, 6), ...needs, ...pins, ...rec, ...quickItems];
    }

    const pool = candidatesFor(mode);
    let local: PaletteItem[];
    if (!text) {
      // A bare prefix ("/", "@", ">") lists that scope by frecency.
      local = pool
        .map((it, i) => ({ it, s: (it.boost ?? 0) + frecency(it.id) - i * 0.001 }))
        .sort((a, b) => b.s - a.s)
        .slice(0, 40)
        .map(({ it }) => it);
    } else {
      local = pool
        .map((it) => {
          const m = scoreText(text, it.label, `${it.sub} ${it.group} ${it.keywords ?? ""}`);
          const it2: PaletteItem = { ...it, matchIdx: m?.indices };
          return m ? { it: it2, s: m.score + frecency(it.id) + (it.boost ?? 0) } : null;
        })
        .filter((x): x is { it: PaletteItem; s: number } => x !== null)
        .sort((a, b) => b.s - a.s)
        .slice(0, mode === "all" ? 14 : 40)
        .map(({ it }) => it);
    }

    let list = [...local, ...remoteItems, ...slackItems];
    if (suggestedId) {
      const hit = routeAll.find((i) => i.id === suggestedId.id);
      if (hit) list = [{ ...hit, group: "Suggested" }, ...list.filter((i) => i.id !== hit.id)];
    }
    return [...list.slice(0, 30), ...fallbackItems(text)];
  }, [open, view.kind, mode, text, attentionRows, pinnedItems, recentItems, quickItems, remoteItems, slackItems, suggestedId, routeAll, skillItems, projectItems, slackTemplateItems, navItems]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setActiveIdx(0);
  }, [query, items.length]);

  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (idx: number) => `${listId}-opt-${idx}`;

  useEffect(() => {
    document.getElementById(optionId(activeIdx))?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- running ---------- */

  const execute = (id: string, run: () => unknown, opts: { stay?: boolean; record?: boolean } = {}) => {
    if (opts.record !== false) recordPaletteUse(id);
    if (!opts.stay) onClose();
    try {
      const res = run();
      if (res && typeof (res as Promise<unknown>).then === "function") {
        (res as Promise<unknown>).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const choose = (item: PaletteItem) => {
    if (item.confirm) {
      setView({ kind: "confirm", label: item.confirm, id: item.id, run: item.run, stay: item.stay, back: view });
      return;
    }
    execute(item.id, item.run, { stay: item.stay, record: item.record });
  };

  const chooseAlt = (item: PaletteItem) => {
    if (!item.alt) return;
    execute(`${item.id}:alt`, item.alt.run, { stay: item.alt.stay, record: item.record });
  };

  const subActionsOf = (item: PaletteItem): PaletteSubAction[] => {
    const list: PaletteSubAction[] = item.actions ? [...item.actions] : [];
    if (!item.actions) {
      list.push({ id: "primary", label: item.label, confirm: item.confirm, stay: item.stay, run: item.run });
      if (item.alt) list.push({ id: "alt", label: item.alt.label, stay: item.alt.stay, run: item.alt.run });
    }
    return list;
  };
  const hasMore = (item: PaletteItem | undefined) => Boolean(item && (item.actions?.length || item.alt));

  const openActions = (item: PaletteItem) => {
    if (!hasMore(item)) return;
    setSubIdx(0);
    setView({ kind: "actions", item });
  };

  const chooseSub = (item: PaletteItem, sub: PaletteSubAction) => {
    if (sub.confirm) {
      setView({ kind: "confirm", label: sub.confirm, id: `${item.id}:${sub.id}`, run: sub.run, stay: sub.stay, back: view });
      return;
    }
    execute(`${item.id}:${sub.id}`, sub.run, { stay: sub.stay, record: item.record });
  };

  // Long-press on touch opens the row's actions (Tab on a keyboard).
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const startPress = (e: ReactPointerEvent, item: PaletteItem) => {
    longPressed.current = false;
    if (e.pointerType !== "touch" || !hasMore(item)) return;
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      openActions(item);
    }, LONG_PRESS_MS);
  };
  const cancelPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const renderIcon = (item: PaletteItem) => {
    if (item.Icon) {
      const Icon = item.Icon;
      const tone = item.icon === "attention" ? "text-warning" : item.group === "On this page" ? "text-accent" : "text-fg-muted";
      return <Icon className={`h-4 w-4 shrink-0 ${tone}`} aria-hidden />;
    }
    switch (item.icon) {
      case "skill":
        return <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden />;
      case "slack":
        return <MessageSquare className="h-4 w-4 shrink-0 text-success" aria-hidden />;
      case "project":
        return <FolderGit2 className="h-4 w-4 shrink-0 text-warning" aria-hidden />;
      case "run":
        return <Activity className="h-4 w-4 shrink-0 text-accent" aria-hidden />;
      case "quick_note":
        return <StickyNote className="h-4 w-4 shrink-0 text-warning" aria-hidden />;
      case "obsidian":
        return <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden />;
      case "task":
        return <CheckSquare className="h-4 w-4 shrink-0 text-success" aria-hidden />;
      case "pr":
        return <GitPullRequest className="h-4 w-4 shrink-0 text-accent" aria-hidden />;
      case "recent":
        return <Clock className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />;
      case "pinned":
        return <Pin className="h-4 w-4 shrink-0 text-warning" aria-hidden />;
      case "attention":
        return <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />;
      default:
        return <Command className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />;
    }
  };

  // Group consecutive results under one header (G-12).
  const sections: { title: string; entries: { item: PaletteItem; idx: number }[] }[] = [];
  items.forEach((item, idx) => {
    const last = sections[sections.length - 1];
    if (last && last.title === item.group) last.entries.push({ item, idx });
    else sections.push({ title: item.group, entries: [{ item, idx }] });
  });

  const active = items[activeIdx];
  const modeChip = mode !== "all" ? PREFIXES.find((p) => p.mode === mode) : undefined;
  const paletteKeys = formatBinding(keysFor("palette.toggle")[0] ?? "");

  /* ---------- views ---------- */

  let body: ReactNode;
  if (view.kind === "agent") {
    body = (
      <QuickPromptComposer
        open={open}
        onClose={onClose}
        onBack={() => {
          toSearch();
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
        seed={view.seed}
        projects={projects}
        globalProjectId={globalProjectId}
        pinnedActions={pinnedActions}
        defaultEngine={defaultEngine}
        defaultPermissionMode={defaultPermissionMode}
        pageContext={pageContext}
      />
    );
  } else if (view.kind === "confirm") {
    body = (
      <div className="flex flex-col gap-3 p-4" role="alertdialog" aria-label="Confirm action">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0">
            <div className="text-body font-semibold text-fg">{view.label}?</div>
            <div className="mt-0.5 text-caption text-fg-muted">This acts outside Workbench and can't be undone from here.</div>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={goBack}
            className="control rounded-lg border border-line px-3 text-caption font-medium text-fg hover:bg-line/50"
          >
            Cancel <Kbd>Esc</Kbd>
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => execute(view.id, view.run, { stay: view.stay })}
            className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-on-accent hover:bg-accent/90"
          >
            {view.label} <CornerDownLeft className="h-3 w-3 opacity-75" aria-hidden />
          </button>
        </div>
      </div>
    );
  } else if (view.kind === "actions") {
    const subs = subActionsOf(view.item);
    const item = view.item;
    body = (
      <>
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2.5">
          <IconButton label="Back to results" onClick={goBack}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </IconButton>
          <div className="min-w-0 flex-1 truncate text-body font-medium text-fg">{item.label}</div>
        </div>
        <div
          role="listbox"
          aria-label={`Actions for ${item.label}`}
          tabIndex={-1}
          ref={(el) => el?.focus()}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSubIdx((i) => (i + 1) % subs.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSubIdx((i) => (i - 1 + subs.length) % subs.length);
            } else if (e.key === "Enter" && subs[subIdx]) {
              e.preventDefault();
              chooseSub(item, subs[subIdx]);
            } else if (e.key === "Backspace" || e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey)) {
              e.preventDefault();
              goBack();
            }
          }}
          className="max-h-[60dvh] overflow-y-auto p-2 outline-none sm:max-h-[26rem]"
        >
          {subs.map((s, i) => (
            <div
              key={s.id}
              role="option"
              aria-selected={i === subIdx}
              onMouseEnter={() => setSubIdx(i)}
              onClick={() => chooseSub(item, s)}
              className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-body sm:min-h-10 ${
                i === subIdx ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/50"
              }`}
            >
              {s.confirm ? <ShieldAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden /> : <Play className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              {i === 0 && <Kbd>↵</Kbd>}
            </div>
          ))}
        </div>
      </>
    );
  } else {
    body = (
      <>
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          {searchingRemote ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" aria-hidden />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
          )}
          {modeChip && (
            <span className="shrink-0 rounded-md border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-caption font-medium text-accent">
              {modeChip.label}
            </span>
          )}
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search commands"
            aria-expanded={items.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={items[activeIdx] ? optionId(activeIdx) : undefined}
            value={modeChip ? query.replace(/^\s*\S/, "") : query}
            onChange={(e) => changeQuery(modeChip ? `${modeChip.char}${e.target.value}` : e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && active) {
                e.preventDefault();
                if (active.alt) chooseAlt(active);
                else choose(active);
              } else if (e.key === "Enter" && active) {
                e.preventDefault();
                choose(active);
              } else if (e.key === "Tab" && !e.shiftKey) {
                // Tab never leaves the box: it opens the row's actions when it has any.
                e.preventDefault();
                if (hasMore(active)) openActions(active);
              } else if (e.key === "Backspace" && modeChip && e.currentTarget.value === "") {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder={
              modeChip ? `Filter ${modeChip.label.toLowerCase()}…` : "Search or run a command…"
            }
            className="min-w-0 flex-1 bg-transparent text-body text-fg placeholder-fg-muted focus-visible:outline-none"
          />
          <Kbd className="hidden sm:inline">Esc</Kbd>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 min-h-11 shrink-0 rounded-lg px-3 text-body font-medium text-accent hover:bg-line/50 sm:hidden"
          >
            Cancel
          </button>
        </div>

        <div id={listId} role="listbox" aria-label="Results" className="max-h-[60dvh] overflow-y-auto overscroll-contain p-2 sm:max-h-[26rem]">
          {items.length === 0 ? (
            <div className="py-8 text-center text-caption text-fg-muted">
              {searchingRemote ? "Searching workspace…" : "No matching results"}
            </div>
          ) : (
            sections.map((section, si) => (
              <div key={`${si}-${section.title}`} role="group" aria-labelledby={`${listId}-g-${si}`} className="mb-1">
                <div id={`${listId}-g-${si}`} role="presentation" className="px-3 pb-1 pt-2 text-caption font-semibold text-fg-muted">
                  {section.title}
                </div>
                {section.entries.map(({ item, idx }) => {
                  const isActive = idx === activeIdx;
                  return (
                    <div
                      key={`${item.group}-${item.id}`}
                      id={optionId(idx)}
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerDown={(e) => startPress(e, item)}
                      onPointerUp={cancelPress}
                      onPointerLeave={cancelPress}
                      onPointerCancel={cancelPress}
                      onContextMenu={(e) => {
                        if (hasMore(item)) {
                          e.preventDefault();
                          openActions(item);
                        }
                      }}
                      onClick={() => {
                        if (longPressed.current) {
                          longPressed.current = false;
                          return;
                        }
                        choose(item);
                      }}
                      className={`group flex min-h-12 w-full cursor-pointer select-none items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors sm:min-h-10 ${
                        isActive ? "bg-accent/15" : "hover:bg-line/50"
                      }`}
                    >
                      {renderIcon(item)}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium text-fg">
                          <Highlight text={item.label} indices={item.matchIdx} />
                          {item.group === "Suggested" && suggestedId && (
                            <span className="ml-2 text-caption font-normal text-accent" title={`jev ${suggestedId.p.toFixed(2)}`}>
                              suggested
                            </span>
                          )}
                          {item.confirm && <ShieldAlert className="ml-1.5 inline h-3.5 w-3.5 text-warning" aria-label="Asks to confirm" />}
                        </div>
                        {item.sub && <div className="truncate text-caption text-fg-muted">{item.sub}</div>}
                      </div>
                      {item.badge && (
                        <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">{item.badge}</span>
                      )}
                      {item.shortcutId && <ShortcutKbd id={item.shortcutId} className="hidden shrink-0 sm:inline" />}
                      {hasMore(item) && (
                        <button
                          type="button"
                          aria-label={`More actions for ${item.label}`}
                          tabIndex={-1}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            openActions(item);
                          }}
                          className={`hit-target shrink-0 rounded-md p-1 text-fg-muted hover:bg-line hover:text-fg ${
                            isActive ? "inline-flex" : "inline-flex sm:hidden"
                          }`}
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}
          {text.length >= 2 && searchingRemote && items.length > 0 && (
            <div className="flex items-center gap-2 px-3 py-2 text-caption text-fg-muted" role="status">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Searching runs, notes and PRs…
            </div>
          )}
        </div>
        <div className="hidden flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-line bg-surface/60 px-4 py-2 text-caption text-fg-muted sm:flex">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <Kbd>↵</Kbd> {active?.confirm ? "confirm…" : "open"}
            </span>
            {active?.alt && (
              <span className="inline-flex items-center gap-1">
                <Kbd>⌘↵</Kbd> {active.alt.label.toLowerCase()}
              </span>
            )}
            {hasMore(active) && (
              <span className="inline-flex items-center gap-1">
                <Kbd>Tab</Kbd> actions
              </span>
            )}
            {!modeChip && (
              <span className="inline-flex items-center gap-1" title="Type one of these first to narrow the search">
                {PREFIXES.map((p) => (
                  <Kbd key={p.char} className="cursor-default">
                    <span title={p.label}>{p.char}</span>
                  </Kbd>
                ))}
                <span>scopes</span>
              </span>
            )}
          </span>
          <span className="inline-flex items-center gap-1">
            {paletteKeys} to toggle
          </span>
        </div>
      </>
    );
  }

  return (
    <Dialog open={open} onClose={onClose} label="Command palette" hideHeader variant="spotlight" initialFocusRef={inputRef}>
      {body}
    </Dialog>
  );
}

/** Matched characters of a result in bold (G-13). */
function Highlight({ text, indices }: { text: string; indices?: number[] }): ReactNode {
  if (!indices || indices.length === 0) return text;
  const set = new Set(indices);
  const parts: ReactNode[] = [];
  let buf = "";
  let bold = false;
  const flush = (k: number) => {
    if (!buf) return;
    parts.push(bold ? <strong key={k} className="font-bold text-fg">{buf}</strong> : <Fragment key={k}>{buf}</Fragment>);
    buf = "";
  };
  for (let i = 0; i < text.length; i++) {
    const b = set.has(i);
    if (b !== bold) {
      flush(i);
      bold = b;
    }
    buf += text[i];
  }
  flush(text.length);
  return parts;
}
