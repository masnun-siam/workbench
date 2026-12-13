import { Suspense, lazy, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  Bell,
  Bot,
  Brain,
  CheckSquare,
  ChevronsUpDown,
  Command,
  Download,
  FileText,
  FolderGit2,
  Hammer,
  GitPullRequest,
  Home,
  KeyRound,
  Menu,
  MessageSquare,
  MoreHorizontal,
  QrCode,
  RefreshCw,
  Route,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  X,
} from "lucide-react";
import { ApiError, api, bootstrapTokenFromUrl, setStoredToken, withAuthQuery } from "./api";
import { AttentionDrawer } from "./components/AttentionDrawer";
import { FrontdoorDrawer } from "./components/FrontdoorDrawer";
import { MiniDock } from "./components/MiniDock";
import {
  loadDockCollapsed,
  loadDockHeight,
  loadDockTabs,
  onDockPin,
  saveDockCollapsed,
  saveDockHeight,
  saveDockTabs,
  type DockTab,
} from "./lib/dockStore";
import {
  dispatchAlertNotification,
  loadNotificationPrefs,
  updateAppBadges,
} from "./lib/notifications";
import { loadEngine, loadModel } from "./components/FrontdoorModel";
import { getPageContext } from "./lib/pageContext";
import { parseDeepLink } from "./lib/deepLink";
import { CommandPalette } from "./components/CommandPalette";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { RunSkillModal } from "./components/RunSkillModal";
import { SendSlackModal } from "./components/SendSlackModal";
import { QuickCaptureModal } from "./components/quick-notes/QuickCaptureModal";
import { ConnectMobileModal } from "./components/ConnectMobileModal";
import {
  flushOfflineQueue,
  onFrontdoorPrompt,
  onQuickCapture,
  type OpenQuickCaptureDetail,
} from "./lib/quickNoteDraft";
import { useInstallPrompt } from "./lib/pwa";
import type { AttentionSnapshot, AttentionStreamEvent, Engine, FrontdoorEngine, FrontdoorModel, OpenMarkdownTarget, PermissionMode, QuickNoteContext, SkillSummary, SlackTemplate } from "./types";
import { loadStoredProjectId, storeProjectId } from "./lib/useFollow";
import { ToastProvider, useToast } from "./lib/toast";
import { ConfirmProvider } from "./lib/confirm";
import { OPEN_RUN_EVENT, type OpenRunDetail } from "./lib/agentLaunch";
// Keeps the theme in step with the OS and other tabs while the app runs (FR-5).
import "./lib/theme";

const CommandCenterPage = lazy(() => import("./pages/CommandCenterPage").then((m) => ({ default: m.CommandCenterPage })));
const NotesMeetingsPage = lazy(() => import("./pages/NotesMeetingsPage").then((m) => ({ default: m.NotesMeetingsPage })));
const QuickNotesPage = lazy(() => import("./pages/QuickNotesPage").then((m) => ({ default: m.QuickNotesPage })));
const PrReviewPage = lazy(() => import("./pages/PrReviewPage").then((m) => ({ default: m.PrReviewPage })));
const ProjectsIssuesPage = lazy(() => import("./pages/ProjectsIssuesPage").then((m) => ({ default: m.ProjectsIssuesPage })));
const RunsPage = lazy(() => import("./pages/RunsPage").then((m) => ({ default: m.RunsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const SkillsPage = lazy(() => import("./pages/SkillsPage").then((m) => ({ default: m.SkillsPage })));
const SlackPage = lazy(() => import("./pages/SlackPage").then((m) => ({ default: m.SlackPage })));
const TasksPage = lazy(() => import("./pages/TasksPage").then((m) => ({ default: m.TasksPage })));
const AskPage = lazy(() => import("./pages/AskPage").then((m) => ({ default: m.AskPage })));
const FlowsPage = lazy(() => import("./pages/FlowsPage").then((m) => ({ default: m.FlowsPage })));
const MakePage = lazy(() => import("./pages/MakePage").then((m) => ({ default: m.MakePage })));
const VibexpPage = lazy(() => import("./pages/VibexpPage").then((m) => ({ default: m.VibexpPage })));

type TabId =
  | "home"
  | "ask"
  | "flows"
  | "projects"
  | "runs"
  | "skills"
  | "slack"
  | "pr-review"
  | "quick-notes"
  | "notes"
  | "tasks"
  | "vibexp"
  | "make"
  | "settings";

const TAB_IDS: TabId[] = [
  "home", "ask", "flows", "projects", "runs", "skills", "slack", "pr-review",
  "quick-notes", "notes", "tasks", "vibexp", "make", "settings",
];

/** `?tab=make` deep links (used by the PWA's app shortcuts). */
function initialTab(): TabId {
  if (typeof window === "undefined") return "home";
  const t = new URLSearchParams(window.location.search).get("tab") as TabId | null;
  return t && TAB_IDS.includes(t) ? t : "home";
}

/** App-wide providers (#5): one toast queue and one confirmation dialog. */
export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AppShell />
      </ConfirmProvider>
    </ToastProvider>
  );
}

function AppShell() {
  bootstrapTokenFromUrl();
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabId>(initialTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<TabId>>(
    () => new Set<TabId>([initialTab()])
  );
  const install = useInstallPrompt();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [connectMobileOpen, setConnectMobileOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [selectedProjectId, setSelectedProjectIdState] = useState(loadStoredProjectId);
  const setSelectedProjectId = (id: string) => {
    setSelectedProjectIdState(id);
    storeProjectId(id);
  };
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("run") || null;
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [dockTabs, setDockTabs] = useState<DockTab[]>(loadDockTabs);
  const [activeDockTabId, setActiveDockTabId] = useState<string | null>(() => loadDockTabs()[0]?.id ?? null);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(loadDockCollapsed);
  const [dockHeight, setDockHeight] = useState<number>(loadDockHeight);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [attentionSnapshot, setAttentionSnapshot] = useState<AttentionSnapshot>({
    items: [],
    active_count: 0,
    passive_count: 0,
    total_count: 0,
    snoozed_count: 0,
    updated_at: "",
  });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatId, setChatIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem("wb.frontdoor.chat") || null;
    } catch {
      return null;
    }
  });
  const setChatId = (id: string | null) => {
    setChatIdState(id);
    try {
      if (id) localStorage.setItem("wb.frontdoor.chat", id);
      else localStorage.removeItem("wb.frontdoor.chat");
    } catch {
      // ignore
    }
  };
  const [chatEngine, setChatEngine] = useState<FrontdoorEngine>(loadEngine);
  const [chatModel, setChatModel] = useState<FrontdoorModel>(loadModel);
  const [askOpenChatId, setAskOpenChatId] = useState<string | null>(null);
  const [modalSkill, setModalSkill] = useState<SkillSummary | null>(null);
  const [slackModal, setSlackModal] = useState<{
    open: boolean;
    template: SlackTemplate | null;
  }>({ open: false, template: null });
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [quickCaptureDetail, setQuickCaptureDetail] = useState<OpenQuickCaptureDetail | undefined>(undefined);
  const [selectedQuickNoteId, setSelectedQuickNoteId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("note") || null;
  });
  const toast = useToast();
  const showGlobalToast = (msg: string) => toast.info(msg);

  const { data: health, error: healthError } = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 30000,
  });

  const isUnauthorized =
    healthError instanceof ApiError && healthError.status === 401;

  const {
    data: settings,
    isLoading: settingsLoading,
    isError: settingsIsError,
    error: settingsError,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    enabled: !isUnauthorized,
  });

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: api.listProjects,
    enabled: !isUnauthorized,
  });

  const { data: skills = [] } = useQuery({
    queryKey: ["skills"],
    queryFn: api.listSkills,
    enabled: !isUnauthorized,
  });

  const { data: pinnedActions = [] } = useQuery({
    queryKey: ["pinned-actions"],
    queryFn: api.listPinnedActions,
    enabled: !isUnauthorized,
  });

  const { data: runs = [] } = useQuery({
    queryKey: ["runs"],
    queryFn: () => api.listRuns(),
    refetchInterval: 3000,
    enabled: !isUnauthorized,
  });

  const { data: slackTemplates = [] } = useQuery({
    queryKey: ["slack-templates"],
    queryFn: api.listSlackTemplates,
    enabled: !isUnauthorized,
  });

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, [tab]);

  useEffect(() => {
    const handler = (ev: Event) => {
      const target = (ev as CustomEvent<string>).detail as TabId;
      if (target && TAB_IDS.includes(target)) {
        setTab(target);
      }
    };
    window.addEventListener("workbench:open-tab", handler);
    return () => window.removeEventListener("workbench:open-tab", handler);
  }, []);

  // "Open run" in the Started toast (lib/agentLaunch.tsx).
  useEffect(() => {
    const handler = (ev: Event) => {
      const runId = (ev as CustomEvent<OpenRunDetail>).detail?.id;
      if (!runId) return;
      qc.invalidateQueries({ queryKey: ["runs"] });
      setSelectedRunId(runId);
      setTab("runs");
    };
    window.addEventListener(OPEN_RUN_EVENT, handler);
    return () => window.removeEventListener(OPEN_RUN_EVENT, handler);
  }, [qc]);

  // Mirror tab + selected run/note into the URL so browser back/forward works.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const prev = { tab: sp.get("tab"), run: sp.get("run"), note: sp.get("note") };
    const next = { tab, run: selectedRunId, note: selectedQuickNoteId };
    if (prev.tab === next.tab && prev.run === next.run && prev.note === next.note) return;
    sp.set("tab", tab);
    for (const k of ["run", "note"] as const) {
      if (next[k]) sp.set(k, next[k]!);
      else sp.delete(k);
    }
    const url = `${window.location.pathname}?${sp.toString()}${window.location.hash}`;
    // Replace (not push) for first load and for automatic selections that fill
    // an empty slot on the same tab (e.g. Quick Notes auto-selecting note #1).
    const autoFill =
      prev.tab === next.tab &&
      ((!prev.note && next.note && prev.run === next.run) ||
        (!prev.run && next.run && prev.note === next.note));
    const firstLoad = !prev.tab && tab === "home";
    if (firstLoad || autoFill) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }, [tab, selectedRunId, selectedQuickNoteId]);

  useEffect(() => {
    const onPop = () => {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("tab") as TabId | null;
      setTab(t && TAB_IDS.includes(t) ? t : "home");
      setSelectedRunId(sp.get("run") || null);
      setSelectedQuickNoteId(sp.get("note") || null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    // Fall back when nothing is stored or the stored project was removed.
    if (projects.length === 0) return;
    if (!selectedProjectId || !projects.some((p) => p.id === selectedProjectId)) {
      const pinned = projects.find((p) => p.pinned > 0);
      setSelectedProjectId((pinned ?? projects[0]).id);
    }
  }, [projects, selectedProjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // ⌘K / Ctrl+K: front-door chat drawer. ⇧⌘K: command palette.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcherOpen(false);
        if (e.shiftKey) {
          setChatOpen(false);
          setPaletteOpen((v) => !v);
        } else {
          setPaletteOpen(false);
          setChatOpen((v) => !v);
        }
      }
      // ⌘P / Ctrl+P: global project switcher (overrides the browser's print dialog).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPaletteOpen(false);
        setSwitcherOpen((v) => !v);
      }
      // ⌘J / Ctrl+J: global Quick Note capture (when Frontdoor drawer is not open).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        if (chatOpen) return;
        e.preventDefault();
        setPaletteOpen(false);
        setSwitcherOpen(false);
        setQuickCaptureDetail(undefined);
        setQuickCaptureOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chatOpen]);

  // Listen for dock pin events from Runs / PTY / Attention
  useEffect(() => {
    return onDockPin((newTab) => {
      setDockTabs((prev) => {
        const exists = prev.some((t) => t.id === newTab.id);
        const next = exists
          ? prev.map((t) => (t.id === newTab.id ? newTab : t))
          : [...prev, newTab];
        saveDockTabs(next);
        return next;
      });
      setActiveDockTabId(newTab.id);
      setDockCollapsed(false);
      saveDockCollapsed(false);
      showGlobalToast(`Pinned "${newTab.title}" to bottom dock`);
    });
  }, []);

  // Listen for global openQuickCapture() and sendToFrontdoorAI() events
  useEffect(() => {
    const offCapture = onQuickCapture((detail) => {
      setQuickCaptureDetail(detail);
      setQuickCaptureOpen(true);
    });
    const offFrontdoor = onFrontdoorPrompt(() => {
      setChatOpen(true);
    });
    return () => {
      offCapture();
      offFrontdoor();
    };
  }, []);

  // Handle PWA Web Share Target (?share=1&share_title=...&share_text=...&share_url=...) and ?capture=1
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("share") === "1") {
      const shareTitle = sp.get("share_title") || "";
      const shareText = sp.get("share_text") || "";
      const shareUrl = sp.get("share_url") || "";
      const bodyParts = [shareText, shareUrl].filter(Boolean);
      setQuickCaptureDetail({
        title: shareTitle,
        body: bodyParts.join("\n\n"),
      });
      setQuickCaptureOpen(true);
      sp.delete("share");
      sp.delete("share_title");
      sp.delete("share_text");
      sp.delete("share_url");
      const next = sp.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
    } else if (sp.get("capture") === "1") {
      setQuickCaptureDetail(undefined);
      setQuickCaptureOpen(true);
      sp.delete("capture");
      const next = sp.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
    }
  }, []);

  // Live Attention Inbox SSE stream + desktop/badge notifications
  useEffect(() => {
    if (isUnauthorized) return;
    let es: EventSource | null = null;
    try {
      es = new EventSource(withAuthQuery("/api/attention/stream"));
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as AttentionStreamEvent;
          if (msg.type === "snapshot") {
            setAttentionSnapshot(msg.snapshot);
            updateAppBadges(msg.snapshot.active_count);
          } else if (msg.type === "alert") {
            const prefs = loadNotificationPrefs();
            dispatchAlertNotification(msg.item, prefs, () => {
              if (msg.item.run_id) {
                setSelectedRunId(msg.item.run_id);
                setTab("runs");
              } else {
                setAttentionOpen(true);
              }
            });
          }
        } catch {
          // ignore malformed event
        }
      };
    } catch {
      // ignore SSE setup errors
    }
    return () => {
      es?.close();
    };
  }, [isUnauthorized]);

  // Flush any offline-queued quick notes on mount and whenever connection returns
  useEffect(() => {
    if (isUnauthorized) return;
    const tryFlush = async () => {
      const count = await flushOfflineQueue();
      if (count > 0) {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["quick-notes"] }),
          qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
        ]);
        showGlobalToast(`Synced ${count} offline quick note${count === 1 ? "" : "s"}`);
      }
    };
    void tryFlush();
    window.addEventListener("online", tryFlush);
    return () => window.removeEventListener("online", tryFlush);
  }, [isUnauthorized, qc]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen]);

  const getChatContext = (): Record<string, unknown> => {
    const extra = getPageContext();
    const ctx: Record<string, unknown> = { page: tab };
    if (selectedProject) {
      ctx.project = selectedProject.name;
      ctx.project_id = selectedProject.id;
    }
    // Run/PR/note only when they belong to the page being viewed.
    if (tab === "runs" && selectedRunId) ctx.run = selectedRunId;
    if (tab === "pr-review" && extra.pr !== undefined) ctx.pr = extra.pr;
    if (tab === "notes" && extra.note !== undefined) ctx.note = extra.note;
    return ctx;
  };

  const getQuickNoteContext = (): QuickNoteContext | null => {
    const extra = getPageContext();
    if (tab === "pr-review" && selectedProject && extra.pr !== undefined) {
      return {
        page: "pr-review",
        project_id: selectedProject.id,
        project_name: selectedProject.name,
        pr_number: Number(extra.pr),
        label: `${selectedProject.name} PR #${extra.pr}`,
        link: `/?tab=pr-review&project=${encodeURIComponent(selectedProject.id)}&pr=${extra.pr}`,
      };
    }
    if (tab === "runs" && selectedRunId) {
      return {
        page: "runs",
        project_id: selectedProject?.id,
        project_name: selectedProject?.name,
        run_id: selectedRunId,
        label: `Run ${selectedRunId.slice(0, 8)}`,
        link: `/?tab=runs&run=${encodeURIComponent(selectedRunId)}`,
      };
    }
    if (selectedProject) {
      return {
        page: tab,
        project_id: selectedProject.id,
        project_name: selectedProject.name,
        label: selectedProject.name,
        link: `/?tab=projects&project=${encodeURIComponent(selectedProject.id)}`,
      };
    }
    return null;
  };

  /** Navigate in-app for Workbench deep links inside chat answers. */
  const handleDeepLink = (href: string): boolean => {
    const dl = parseDeepLink(href);
    if (!dl || !TAB_IDS.includes(dl.tab as TabId)) return false;
    if (dl.project && projects.some((p) => p.id === dl.project)) setSelectedProjectId(dl.project);
    if (dl.run) setSelectedRunId(dl.run);
    if (dl.note) setSelectedQuickNoteId(dl.note);
    if (dl.tab === "notes" && dl.path) setOpenMarkdownTarget({ path: dl.path, nonce: Date.now() });
    setTab(dl.tab as TabId);
    setChatOpen(false);
    setMobileNavOpen(false);
    return true;
  };

  const runningCount = runs.filter(
    (r) => r.status === "running" || r.status === "queued"
  ).length;
  const waitingCount = runs.filter(
    (r) => r.status === "waiting_for_input"
  ).length;

  const defaultEngine: Engine = settings?.default_engine || "claude";
  const defaultPerm: PermissionMode =
    settings?.default_permission_mode || "auto";

  const [focusPty, setFocusPty] = useState<{ id: string; nonce: number } | null>(null);
  const [focusCoordinatorNonce, setFocusCoordinatorNonce] = useState<number>(0);
  const [openMarkdownTarget, setOpenMarkdownTarget] = useState<OpenMarkdownTarget | null>(null);

  const launchRun = async (params: {
    project_id?: string | null;
    skill_id?: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title?: string;
    repo_path?: string;
    issue_number?: number;
    github_repo?: string;
    pr_number?: number;
  }) => {
    const created = await api.createRun(params);
    await qc.invalidateQueries({ queryKey: ["runs"] });
    setSelectedRunId(created.id);
    setTab("runs");
  };

  const navItems: {
    id: TabId;
    label: string;
    icon: typeof Home;
    badge?: number;
    badgeTone?: "amber" | "indigo";
    slice2?: boolean;
  }[] = [
    { id: "home", label: "Command Center", icon: Home },
    { id: "ask", label: "Ask", icon: Bot },
    { id: "flows", label: "Flows", icon: Route },
    { id: "projects", label: "Projects & Issues", icon: FolderGit2 },
    {
      id: "runs",
      label: "Runs & Terminal",
      icon: Activity,
      badge: waitingCount > 0 ? waitingCount : runningCount || undefined,
      badgeTone: waitingCount > 0 ? "amber" : "indigo",
    },
    { id: "skills", label: "Skills Catalog", icon: Sparkles },
    { id: "slack", label: "Slack", icon: MessageSquare },
    { id: "pr-review", label: "PR Review", icon: GitPullRequest },
    { id: "quick-notes", label: "Quick Notes", icon: StickyNote },
    { id: "notes", label: "Notes & Meetings", icon: FileText },
    { id: "tasks", label: "Tasks", icon: CheckSquare },
    { id: "vibexp", label: "VibeXP", icon: Brain },
    { id: "make", label: "Make", icon: Hammer },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  const bottomTabs: TabId[] = ["home", "projects", "runs", "tasks"];
  const bottomTabLabels: Partial<Record<TabId, string>> = {
    home: "Home",
    projects: "Projects",
    runs: "Runs",
    tasks: "Tasks",
  };

  if (isUnauthorized) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-zinc-950 p-4 sm:p-6 pt-safe pb-safe text-zinc-100">
        <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-zinc-100">
                Unlock Workbench
              </h1>
              <p className="text-xs text-zinc-400">
                Remote access requires your bearer token from ~/.workbench/config.toml
              </p>
            </div>
          </div>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && tokenInput.trim()) {
                setStoredToken(tokenInput);
                qc.invalidateQueries();
              }
            }}
            placeholder="wb_..."
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
          />
          <button
            disabled={!tokenInput.trim()}
            onClick={() => {
              setStoredToken(tokenInput);
              qc.invalidateQueries();
            }}
            className="w-full rounded-lg bg-indigo-600 py-3 md:py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            Unlock
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh w-full flex-col md:flex-row overflow-hidden bg-zinc-950 text-zinc-100 pl-safe pr-safe">
      {/* Mobile Top Header */}
      <header className="shrink-0 border-b border-zinc-800 bg-zinc-950/95 pt-safe backdrop-blur md:hidden">
        <div className="flex h-14 items-center justify-between gap-2 px-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              onClick={() => setMobileNavOpen(true)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-800"
              aria-label="Open menu"
              aria-expanded={mobileNavOpen}
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
              W
            </div>
            <span className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              {navItems.find((n) => n.id === tab)?.label ?? "Workbench"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {(waitingCount > 0 || runningCount > 0) && (
              <button
                onClick={() => setTab("runs")}
                className={`flex h-8 items-center rounded-full px-2.5 text-[11px] font-semibold ${
                  waitingCount > 0
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-indigo-500/20 text-indigo-300"
                }`}
              >
                {waitingCount > 0 ? `${waitingCount} waiting` : `${runningCount} live`}
              </button>
            )}
            <button
              onClick={() => setSwitcherOpen(true)}
              className="flex h-10 max-w-[6.5rem] items-center gap-1 rounded-lg border border-zinc-800 px-2 text-xs text-zinc-200 active:bg-zinc-800"
              aria-label="Switch project"
            >
              <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="truncate">{selectedProject?.name ?? "Project"}</span>
            </button>
            <button
              onClick={() => {
                setQuickCaptureDetail(undefined);
                setQuickCaptureOpen(true);
              }}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-amber-300 active:bg-zinc-800"
              aria-label="New Quick Note"
            >
              <StickyNote className="h-5 w-5" />
            </button>
            <button
              onClick={() => setChatOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-indigo-300 active:bg-zinc-800"
              aria-label="Ask Workbench"
            >
              <Bot className="h-5 w-5" />
            </button>
            <button
              onClick={() => setAttentionOpen(true)}
              className="relative flex h-10 w-10 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-800"
              aria-label="Needs Attention"
            >
              <Bell className="h-5 w-5" />
              {attentionSnapshot.total_count > 0 && (
                <span
                  className={`absolute top-1.5 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white ${
                    attentionSnapshot.active_count > 0 ? "bg-amber-500" : "bg-indigo-500"
                  }`}
                >
                  {attentionSnapshot.total_count}
                </span>
              )}
            </button>
            <button
              onClick={() => setPaletteOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-800"
              aria-label="Search commands"
            >
              <Search className="h-5 w-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Drawer Backdrop */}
      <div
        className={`fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px] transition-opacity duration-200 md:hidden ${
          mobileNavOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />

      {/* Left Navigation Rail (Drawer on Mobile, Persistent on Desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[min(18rem,85vw)] flex-col border-r border-zinc-800 bg-zinc-950 pt-safe pb-safe pl-safe shadow-2xl transition-[transform,visibility] duration-200 ease-out md:static md:z-auto md:w-60 md:shrink-0 md:translate-x-0 md:p-0 md:shadow-none md:transition-none ${
          mobileNavOpen ? "translate-x-0" : "-translate-x-full invisible md:visible"
        }`}
        aria-label="Main navigation"
      >
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2 md:py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
              W
            </div>
            <span className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              Workbench
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              onClick={() => setAttentionOpen(true)}
              className={`relative hidden h-6 w-6 items-center justify-center rounded-md border md:inline-flex ${
                attentionSnapshot.active_count > 0
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300 hover:border-amber-400"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
              }`}
              title={`Needs Attention (${attentionSnapshot.total_count})`}
              aria-label="Needs Attention"
            >
              <Bell className="h-3 w-3" />
              {attentionSnapshot.total_count > 0 && (
                <span
                  className={`absolute -top-1.5 -right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9px] font-bold text-white ${
                    attentionSnapshot.active_count > 0 ? "bg-amber-500" : "bg-indigo-500"
                  }`}
                >
                  {attentionSnapshot.total_count}
                </span>
              )}
            </button>
            <button
              onClick={() => setPaletteOpen(true)}
              className="hidden h-6 w-6 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 md:inline-flex"
              title="Command Palette (⇧⌘K)"
              aria-label="Command Palette (⇧⌘K)"
            >
              <Command className="h-3 w-3" />
            </button>
            <button
              onClick={() => {
                setQuickCaptureDetail(undefined);
                setQuickCaptureOpen(true);
              }}
              className="hidden h-6 w-6 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:border-amber-400 hover:text-amber-200 md:inline-flex"
              title="Quick Note (⌘J)"
              aria-label="Quick Note (⌘J)"
            >
              <StickyNote className="h-3 w-3" />
            </button>
            <button
              onClick={() => setChatOpen(true)}
              className="hidden h-6 w-6 items-center justify-center rounded-md border border-indigo-500/40 bg-indigo-500/10 text-indigo-300 hover:border-indigo-400 hover:text-indigo-200 md:inline-flex"
              title="Ask Workbench (⌘K)"
              aria-label="Ask Workbench (⌘K)"
            >
              <Bot className="h-3 w-3" />
            </button>
            <button
              onClick={() => setMobileNavOpen(false)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 active:bg-zinc-800 md:hidden"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="border-b border-zinc-800 p-2">
          <button
            onClick={() => {
              setSwitcherOpen(true);
              setMobileNavOpen(false);
            }}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-left hover:border-zinc-700 md:min-h-0"
            title="Switch project (⌘P)"
          >
            <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="min-w-0 flex-1">
              <span className="block text-[10px] uppercase tracking-wider text-zinc-500">Project</span>
              <span className="block truncate text-xs font-medium text-zinc-100">
                {selectedProject?.name ?? "None selected"}
              </span>
            </span>
            <kbd className="hidden shrink-0 rounded bg-zinc-800 px-1 text-[10px] text-zinc-400 md:inline">⌘P</kbd>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex min-h-11 md:min-h-0 w-full items-center justify-between rounded-lg px-3 py-2 text-sm md:text-xs font-medium transition-colors ${
                  active
                    ? "bg-zinc-800/90 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                <span className="flex items-center gap-3 md:gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${
                      active ? "text-indigo-400" : "text-zinc-500"
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      item.badgeTone === "amber"
                        ? "bg-amber-500/20 text-amber-300"
                        : "bg-indigo-500/20 text-indigo-300"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
                {item.slice2 && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] uppercase text-zinc-500 border border-zinc-800">
                    S2
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-800 p-2 space-y-1">
          <button
            onClick={() => {
              setConnectMobileOpen(true);
              setMobileNavOpen(false);
            }}
            className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100 md:min-h-0 md:gap-2.5 md:text-xs"
          >
            <QrCode className="h-4 w-4 text-indigo-400" /> Connect Android
          </button>
          {install.canInstall && (
            <button
              onClick={install.prompt}
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-indigo-300 hover:bg-zinc-900 md:min-h-0 md:gap-2.5 md:text-xs"
            >
              <Download className="h-4 w-4" /> Install Workbench app
            </button>
          )}
        </div>

        {/* Bottom CLI Health Strip */}
        <div className="border-t border-zinc-800 p-3">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Local CLIs
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(health?.tools || []).map((t) => (
              <span
                key={t.name}
                title={t.path || "not found"}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  t.available
                    ? "bg-zinc-900 text-zinc-300 border border-zinc-800"
                    : "bg-rose-500/10 text-rose-400 border border-rose-500/20"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    t.available ? "bg-emerald-400" : "bg-rose-400"
                  }`}
                />
                {t.name}
              </span>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Content Area + Persistent Mini Dock */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-zinc-950">
      <main className="flex-1 min-h-0 overflow-hidden bg-zinc-950">
        <Suspense fallback={<div className="p-6 text-xs text-zinc-500">Loading…</div>}>
        {visitedTabs.has("home") && (
          <div className={tab === "home" ? "h-full overflow-y-auto" : "hidden"}>
            <CommandCenterPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              pinnedActions={pinnedActions}
              runs={runs}
              slackTemplates={slackTemplates}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onQuickRun={launchRun}
              onDeletePin={async (id) => {
                await api.deletePinnedAction(id);
                await qc.invalidateQueries({ queryKey: ["pinned-actions"] });
              }}
              onSelectRun={(runId) => {
                setSelectedRunId(runId);
                setTab("runs");
              }}
              onTriggerSlack={(tpl) => setSlackModal({ open: true, template: tpl })}
              onNavigate={(t) => setTab(t as TabId)}
              onOpenQuickNote={(noteId) => {
                if (noteId) setSelectedQuickNoteId(noteId);
                setTab("quick-notes");
              }}
            />
          </div>
        )}

        {visitedTabs.has("projects") && (
          <div className={tab === "projects" ? "h-full overflow-hidden" : "hidden"}>
            <ProjectsIssuesPage
              projects={projects}
              skills={skills}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              defaultMaxParallel={settings?.max_parallel || 2}
              onProjectsChanged={() =>
                qc.invalidateQueries({ queryKey: ["projects"] })
              }
              onBatchDispatched={(firstId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                if (firstId) setSelectedRunId(firstId);
                setTab("runs");
              }}
              onOpenCoordinator={() => {
                setFocusCoordinatorNonce((n) => n + 1);
                setTab("runs");
              }}
              onOpenPrReview={() => setTab("pr-review")}
              onOpenPty={(ptyId) => {
                setFocusPty({ id: ptyId, nonce: Date.now() });
                setTab("runs");
              }}
              onOpenRun={(runId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                setSelectedRunId(runId);
                setTab("runs");
              }}
            />
          </div>
        )}

        {visitedTabs.has("runs") && (
          <div className={tab === "runs" ? "h-full overflow-hidden" : "hidden"}>
            <RunsPage
              runs={runs}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              selectedRunId={selectedRunId}
              onSelectRunId={setSelectedRunId}
              onRunsChanged={() => qc.invalidateQueries({ queryKey: ["runs"] })}
              focusPty={focusPty}
              focusCoordinatorNonce={focusCoordinatorNonce}
              onOpenMarkdownFile={(target) => {
                setOpenMarkdownTarget({ ...target, nonce: Date.now() });
                setTab("notes");
              }}
            />
          </div>
        )}

        {visitedTabs.has("skills") && (
          <div className={tab === "skills" ? "h-full overflow-hidden" : "hidden"}>
            <SkillsPage
              skills={skills}
              onRefreshSkills={async () => {
                await api.refreshSkills();
                await qc.invalidateQueries({ queryKey: ["skills"] });
              }}
              onSelectToRun={(skill) => setModalSkill(skill)}
            />
          </div>
        )}

        {visitedTabs.has("slack") && (
          <div className={tab === "slack" ? "h-full overflow-y-auto" : "hidden"}>
            <SlackPage
              templates={slackTemplates}
              onTemplatesChanged={() =>
                qc.invalidateQueries({ queryKey: ["slack-templates"] })
              }
              onTriggerSend={(tpl) =>
                setSlackModal({ open: true, template: tpl })
              }
              onDraftReleaseNote={async (prUrl, engine, perm) => {
                await launchRun({
                  skill_id: "workflow:release-note",
                  prompt: prUrl,
                  engine,
                  permission_mode: perm,
                  title: `Release Note: ${prUrl}`,
                });
              }}
            />
          </div>
        )}

        {visitedTabs.has("pr-review") && (
          <div className={tab === "pr-review" ? "h-full overflow-hidden" : "hidden"}>
            <PrReviewPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchSkillRun={launchRun}
              isActive={tab === "pr-review"}
              onOpenRun={(runId) => {
                setSelectedRunId(runId);
                setTab("runs");
              }}
            />
          </div>
        )}

        {visitedTabs.has("quick-notes") && (
          <div className={tab === "quick-notes" ? "h-full overflow-hidden" : "hidden"}>
            <QuickNotesPage
              projects={projects}
              selectedNoteId={selectedQuickNoteId}
              onSelectNoteId={setSelectedQuickNoteId}
              onDeepLink={handleDeepLink}
              onOpenTasks={() => setTab("tasks")}
              isActive={tab === "quick-notes"}
            />
          </div>
        )}

        {visitedTabs.has("notes") && (
          <div className={tab === "notes" ? "h-full overflow-hidden" : "hidden"}>
            <NotesMeetingsPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onRunCreated={(runId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                setSelectedRunId(runId);
                setTab("runs");
              }}
              onOpenTasks={() => setTab("tasks")}
              openTarget={openMarkdownTarget}
              onReturnToRun={(runId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                setSelectedRunId(runId);
                setTab("runs");
              }}
            />
          </div>
        )}

        {visitedTabs.has("ask") && (
          <div className={tab === "ask" ? "h-full overflow-hidden" : "hidden"}>
            <AskPage
              engine={chatEngine}
              onEngine={setChatEngine}
              model={chatModel}
              onModel={setChatModel}
              getContext={getChatContext}
              onLink={handleDeepLink}
              onOpenSettings={() => setTab("settings")}
              isActive={tab === "ask"}
              openChatId={askOpenChatId}
            />
          </div>
        )}

        {visitedTabs.has("flows") && (
          <div className={tab === "flows" ? "h-full overflow-hidden" : "hidden"}>
            <FlowsPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              skills={skills}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
            />
          </div>
        )}

        {visitedTabs.has("tasks") && (
          <div className={tab === "tasks" ? "h-full overflow-hidden" : "hidden"}>
            <TasksPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
              onOpenTerminal={(sid) => {
                setFocusPty({ id: sid, nonce: Date.now() });
                setTab("runs");
              }}
            />
          </div>
        )}

        {visitedTabs.has("vibexp") && (
          <div className={tab === "vibexp" ? "h-full overflow-hidden" : "hidden"}>
            <VibexpPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={setSelectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
            />
          </div>
        )}

        {visitedTabs.has("make") && (
          <div className={tab === "make" ? "h-full overflow-hidden" : "hidden"}>
            <MakePage />
          </div>
        )}


        {visitedTabs.has("settings") && (
          <div className={tab === "settings" ? "h-full overflow-y-auto" : "hidden"}>
            {settings ? (
              <SettingsPage
                settings={settings}
                health={health}
                onSaved={() => {
                  qc.invalidateQueries({ queryKey: ["settings"] });
                  qc.invalidateQueries({ queryKey: ["health"] });
                }}
              />
            ) : settingsIsError ? (
              <div className="mx-auto max-w-xl p-6">
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-xs text-rose-200 space-y-3">
                  <div className="flex items-center gap-2 font-semibold text-rose-300">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    Failed to load settings
                  </div>
                  <p className="text-rose-200/80">
                    {settingsError instanceof Error
                      ? settingsError.message
                      : "Could not reach /api/settings."}
                  </p>
                  <button
                    onClick={() => refetchSettings()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Retry
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-xs text-zinc-500">
                {settingsLoading ? "Loading settings..." : "Preparing settings..."}
              </div>
            )}
          </div>
        )}
        </Suspense>
      </main>
      <MiniDock
        tabs={dockTabs}
        activeTabId={activeDockTabId}
        collapsed={dockCollapsed}
        height={dockHeight}
        runs={runs}
        onSelectTab={setActiveDockTabId}
        onCloseTab={(id) => {
          setDockTabs((prev) => {
            const next = prev.filter((t) => t.id !== id);
            saveDockTabs(next);
            if (activeDockTabId === id) {
              setActiveDockTabId(next[0]?.id ?? null);
            }
            return next;
          });
        }}
        onToggleCollapsed={() => {
          setDockCollapsed((v) => {
            saveDockCollapsed(!v);
            return !v;
          });
        }}
        onResizeHeight={(h) => {
          setDockHeight(h);
          saveDockHeight(h);
        }}
        onPopOutRun={(runId) => {
          setSelectedRunId(runId);
          setTab("runs");
        }}
        onPopOutPty={(ptyId) => {
          setFocusPty({ id: ptyId, nonce: Date.now() });
          setTab("runs");
        }}
        onToast={showGlobalToast}
      />
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        className="shrink-0 border-t border-zinc-800 bg-zinc-950/95 pb-safe backdrop-blur md:hidden"
        aria-label="Primary"
      >
        <div className="grid h-14 grid-cols-5">
          {bottomTabs.map((id) => {
            const item = navItems.find((n) => n.id === id)!;
            const Icon = item.icon;
            const active = tab === id;
            return (
              <button
                key={id}
                onClick={() => {
                  setTab(id);
                  setMobileNavOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                  active ? "text-indigo-300" : "text-zinc-500 active:text-zinc-300"
                }`}
                aria-current={active ? "page" : undefined}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" />
                  {item.badge !== undefined && (
                    <span
                      className={`absolute -right-2.5 -top-1.5 min-w-4 rounded-full px-1 text-center text-[9px] font-bold leading-4 ${
                        item.badgeTone === "amber"
                          ? "bg-amber-500 text-zinc-950"
                          : "bg-indigo-500 text-white"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </span>
                {bottomTabLabels[id] ?? item.label}
              </button>
            );
          })}
          <button
            onClick={() => setMobileNavOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
              bottomTabs.includes(tab) ? "text-zinc-500 active:text-zinc-300" : "text-indigo-300"
            }`}
          >
            <MoreHorizontal className="h-5 w-5" />
            More
          </button>
        </div>
      </nav>

      {/* Modals & Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={projects}
        skills={skills}
        slackTemplates={slackTemplates}
        onNavigate={(t) => setTab(t as TabId)}
        onRunSkill={(s) => setModalSkill(s)}
        onSelectSlackTemplate={(tpl) =>
          setSlackModal({ open: true, template: tpl })
        }
        onSelectProject={setSelectedProjectId}
        onOpenRun={(runId) => {
          setSelectedRunId(runId);
          setTab("runs");
        }}
        onOpenQuickNote={(noteId) => {
          setSelectedQuickNoteId(noteId);
          setTab("quick-notes");
        }}
        onOpenObsidianNote={(filePath) => {
          setOpenMarkdownTarget({ path: filePath, nonce: Date.now() });
          setTab("notes");
        }}
        onOpenPr={(projectId, prNumber) => {
          setSelectedProjectId(projectId);
          setTab("pr-review");
          window.history.replaceState(
            null,
            "",
            `${window.location.pathname}?tab=pr-review&project=${encodeURIComponent(projectId)}&pr=${prNumber}`
          );
        }}
      />

      <FrontdoorDrawer
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        chatId={chatId}
        onChatId={setChatId}
        engine={chatEngine}
        onEngine={setChatEngine}
        model={chatModel}
        onModel={setChatModel}
        getContext={getChatContext}
        onLink={handleDeepLink}
        onOpenInAsk={() => {
          setAskOpenChatId(chatId);
          setChatOpen(false);
          setTab("ask");
        }}
        onOpenSettings={() => {
          setChatOpen(false);
          setTab("settings");
        }}
      />

      <ProjectSwitcher
        open={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProjectId={setSelectedProjectId}
        onNavigate={(t) => {
          setTab(t as TabId);
          setMobileNavOpen(false);
        }}
      />

      <RunSkillModal
        skill={modalSkill}
        projects={projects}
        selectedProjectId={selectedProjectId}
        defaultEngine={defaultEngine}
        defaultPermissionMode={defaultPerm}
        onClose={() => setModalSkill(null)}
        onLaunch={launchRun}
        onPin={async (pin) => {
          await api.createPinnedAction(pin);
          await qc.invalidateQueries({ queryKey: ["pinned-actions"] });
        }}
      />

      <SendSlackModal
        open={slackModal.open}
        template={slackModal.template}
        onClose={() => setSlackModal({ open: false, template: null })}
        onSent={() => qc.invalidateQueries({ queryKey: ["slack-history"] })}
      />

      <QuickCaptureModal
        open={quickCaptureOpen}
        initialDetail={quickCaptureDetail}
        currentContext={getQuickNoteContext()}
        onClose={() => setQuickCaptureOpen(false)}
        onOpenFullView={(noteId) => {
          if (noteId) setSelectedQuickNoteId(noteId);
          setTab("quick-notes");
        }}
        onToast={showGlobalToast}
      />

      <AttentionDrawer
        open={attentionOpen}
        onClose={() => setAttentionOpen(false)}
        snapshot={attentionSnapshot}
        onSnapshotChange={(snap) => {
          setAttentionSnapshot(snap);
          updateAppBadges(snap.active_count);
        }}
        onOpenRun={(runId) => {
          setSelectedRunId(runId);
          setTab("runs");
        }}
        onOpenPr={(projectId, prNumber) => {
          setSelectedProjectId(projectId);
          setTab("pr-review");
          window.history.replaceState(
            null,
            "",
            `${window.location.pathname}?tab=pr-review&project=${encodeURIComponent(projectId)}&pr=${prNumber}`
          );
        }}
        onOpenTasks={() => setTab("tasks")}
        onOpenRunsTab={() => setTab("runs")}
        onToast={showGlobalToast}
      />

      <ConnectMobileModal
        open={connectMobileOpen}
        onClose={() => setConnectMobileOpen(false)}
      />

    </div>
  );
}
