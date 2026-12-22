import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Bell,
  Bot,
  ChevronsUpDown,
  Command,
  Download,
  FolderGit2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  RefreshCw,
  Search,
  Settings2,
  TerminalSquare,
  Workflow,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { ApiError, api, bootstrapTokenFromUrl, withAuthQuery } from "./api";
import { UnlockScreen } from "./components/UnlockScreen";
import { AttentionDrawer } from "./components/AttentionDrawer";
import { FrontdoorBubble } from "./components/FrontdoorBubble";
import { MiniDock } from "./components/MiniDock";
import {
  loadDockCollapsed,
  loadDockHeight,
  loadDockTabs,
  onDockPin,
  saveDockCollapsed,
  saveDockHeight,
  saveDockTabs,
  pinToDock,
  type DockTab,
} from "./lib/dockStore";
import { usePaletteActions, type PaletteCommand } from "./lib/paletteActions";
import { useAgents } from "./lib/agents";
import { PERMISSION_MODES } from "./lib/permissionMode";
import {
  dispatchAlertNotification,
  isAppFocused,
  loadNotificationPrefs,
  updateAppBadges,
} from "./lib/notifications";
import { loadEngine, loadModel } from "./components/FrontdoorModel";
import { frontdoorLastActivity, isFrontdoorIdle, markFrontdoorActivity } from "./lib/frontdoorSession";
import { getPageContext } from "./lib/pageContext";
import { parseDeepLink, type DeepLink } from "./lib/deepLink";
import { projectForRepo } from "./lib/projectRepos";
import { interceptGithubLinkClick } from "./lib/githubLinkClick";
import { CommandPalette, type PaletteOpenRequest } from "./components/CommandPalette";
import { cliHealthState } from "./lib/cliUpdate";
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
import { onQuickPrompt, type PagePromptContext } from "./lib/quickPromptDraft";
import { onOpenFrontdoorChat, openFrontdoorChat } from "./lib/mentions";
import { useInstallPrompt } from "./lib/pwa";
import type { ProjectRecord, WorkbenchSettings } from "./types";
import type { AttentionItem, AttentionSnapshot, AttentionStreamEvent, Engine, FrontdoorEngine, FrontdoorModel, HealthResponse, OpenMarkdownTarget, PermissionMode, QuickNoteContext, SkillSummary, SlackTemplate } from "./types";
import { ToastProvider, useToast } from "./lib/toast";
import { ConfirmProvider } from "./lib/confirm";
import { OPEN_RUN_EVENT, type OpenRunDetail } from "./lib/agentLaunch";
import { runDisplayState } from "./lib/runDisplayState";
import {
  TabScope,
  isTabId,
  navigate,
  setHrefHandler,
  stripParams,
  useTab,
  useTabParam,
  type SetOptions,
  type TabId,
  type UrlParams,
} from "./lib/urlState";
import { BOTTOM_TABS, NAV_ITEMS, navItem } from "./lib/navItems";
import { useMediaQuery } from "./lib/useMediaQuery";
import { AppLink } from "./components/ui/AppLink";
import { Dialog, isAnyModalOpen } from "./components/ui/Dialog";
import { MoreSheet } from "./components/ui/MoreSheet";
import { Tooltip } from "./components/ui/Tooltip";
import { composeDocumentTitle, usePageTitleFor } from "./components/ui/PageHeader";
import { ProjectScopeProvider, useProjectScopeValue } from "./components/ui/ProjectScope";
// Keeps the theme in step with the OS and other tabs while the app runs (FR-5).
import { ChordIndicator } from "./components/ChordIndicator";
import { ariaKeyshortcuts, formatBinding, keysFor, runShortcut, useShortcut, useShortcutsVersion } from "./lib/shortcuts";
import "./lib/theme";

const CommandCenterPage = lazy(() => import("./pages/CommandCenterPage").then((m) => ({ default: m.CommandCenterPage })));
const NotesMeetingsPage = lazy(() => import("./pages/NotesMeetingsPage").then((m) => ({ default: m.NotesMeetingsPage })));
const QuickNotesPage = lazy(() => import("./pages/QuickNotesPage").then((m) => ({ default: m.QuickNotesPage })));
const PrReviewPage = lazy(() => import("./pages/PrReviewPage").then((m) => ({ default: m.PrReviewPage })));
const ProjectsIssuesPage = lazy(() => import("./pages/ProjectsIssuesPage").then((m) => ({ default: m.ProjectsIssuesPage })));
const RunsPage = lazy(() => import("./pages/RunsPage").then((m) => ({ default: m.RunsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const SkillsPage = lazy(() => import("./pages/SkillsPage").then((m) => ({ default: m.SkillsPage })));
const MailPage = lazy(() => import("./pages/MailPage").then((m) => ({ default: m.MailPage })));
const SlackPage = lazy(() => import("./pages/SlackPage").then((m) => ({ default: m.SlackPage })));
const TasksPage = lazy(() => import("./pages/TasksPage").then((m) => ({ default: m.TasksPage })));
const AskPage = lazy(() => import("./pages/AskPage").then((m) => ({ default: m.AskPage })));
const FlowsPage = lazy(() => import("./pages/FlowsPage").then((m) => ({ default: m.FlowsPage })));
const MakePage = lazy(() => import("./pages/MakePage").then((m) => ({ default: m.MakePage })));
const VibexpPage = lazy(() => import("./pages/VibexpPage").then((m) => ({ default: m.VibexpPage })));

const SIDEBAR_COLLAPSED_KEY = "wb.sidebar.collapsed";

function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveSidebarCollapsed(collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "1");
    else localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
  } catch {
    /* storage unavailable: expanded next time */
  }
}

/** The URL layer's params for a parsed link: the tab's own keys plus `project`. */
function linkParams(dl: DeepLink, project: string | undefined): UrlParams | undefined {
  const params: UrlParams = { ...dl.params };
  if (project) params.project = project;
  // A bare section link brings back the tab's last selection (D41).
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * Cold load (FR-11): every legacy link shape lands on its tab and is canonicalised
 * with replace, so it adds no history entry. Unknown `tab` is Home.
 */
function coldStart(): DeepLink {
  bootstrapTokenFromUrl();
  const dl = parseDeepLink(window.location.href) ?? { tab: "home" as TabId, params: {} };
  navigate(dl.tab, linkParams(dl, dl.project), { push: false });
  return dl;
}

/** Attention toasts stay long enough to read and act on. */
const ATTENTION_TOAST_MS = 8000;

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

/** One tab's page: mounted once visited, scoped for the URL layer, with the fallback `h1`. */
function TabPanel({
  id,
  active,
  visited,
  scroll = false,
  children,
}: {
  id: TabId;
  active: boolean;
  visited: boolean;
  scroll?: boolean;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [ownH1, setOwnH1] = useState(false);
  // Exactly one h1 in the DOM: the fallback is rendered only while the page has none of its own.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // Watches only until the page's own h1 appears (pages render it once, in PageHeader), so busy
    // panels such as run transcripts do not re-query on every mutation.
    const found = () => panel.querySelector("h1:not([data-fallback-h1])") !== null;
    if (found()) {
      setOwnH1(true);
      return;
    }
    const observer = new MutationObserver(() => {
      if (!found()) return;
      setOwnH1(true);
      observer.disconnect();
    });
    observer.observe(panel, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [visited]);
  if (!visited) return null;
  return (
    <TabScope tab={id}>
      <div
        ref={panelRef}
        data-tab-panel={id}
        className={active ? `relative h-full ${scroll ? "overflow-y-auto" : "overflow-hidden"}` : "hidden"}
      >
        {!ownH1 && (
          <h1 data-fallback-h1="" className="visually-hidden">
            {navItem(id).label}
          </h1>
        )}
        {children}
      </div>
    </TabScope>
  );
}

/** The sidebar's link to Settings › Diagnostics, where the CLIs are listed (D-60, D15). */
function LocalClis({ health, onNavigate }: { health: HealthResponse | undefined; onNavigate?: () => void }) {
  const { missing, outdated, tone } = cliHealthState(health?.tools || []);
  return (
    <div className="p-2">
      <AppLink
        tab="settings"
        params={{ section: "diagnostics" }}
        onClick={onNavigate}
        className="flex min-h-11 items-center gap-2 rounded-md px-2 text-caption text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 md:min-h-8"
      >
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${tone === "danger" ? "bg-rose-400" : tone === "warning" ? "bg-amber-400" : "bg-emerald-400"}`}
        />
        Local CLIs{missing ? ` · ${missing} missing` : outdated ? ` · ${outdated} outdated` : ""}
      </AppLink>
    </div>
  );
}

/** "g h", "g r"…: one go-to chord per section (lib/navItems.ts), rebindable in Settings. */
function NavShortcut({ id, onGo }: { id: TabId; onGo: (t: TabId) => boolean | void }) {
  useShortcut(`nav.${id}`, () => onGo(id));
  return null;
}

/** The live first key of a shortcut, formatted, or "" when it has none. */
function kbdFor(id: string): string {
  const k = keysFor(id)[0];
  return k ? formatBinding(k) : "";
}

function AppShell() {
  bootstrapTokenFromUrl();
  // Re-render hints (tooltips, kbd) when a shortcut is rebound in Settings.
  useShortcutsVersion();
  const [coldLink] = useState(coldStart);
  const qc = useQueryClient();
  const tab = useTab();
  const [visitedTabs, setVisitedTabs] = useState<Set<TabId>>(() => new Set<TabId>([tab]));
  const install = useInstallPrompt();
  const isLg = useMediaQuery("(min-width: 1024px)");
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(loadSidebarCollapsed);
  const setSidebarCollapsed = (v: boolean) => {
    setSidebarCollapsedState(v);
    saveSidebarCollapsed(v);
  };
  const [railOpen, setRailOpen] = useState(false);
  // The rail overlay exists only below 1024px: a resize past it closes it for good.
  useEffect(() => {
    if (isLg) setRailOpen(false);
  }, [isLg]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [connectMobileOpen, setConnectMobileOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const openSwitcher = useCallback(() => setSwitcherOpen(true), []);
  // Compat adapter (#6 step 3): Runs keeps its props until #8 calls useUrlParam.
  const [selectedRunId, setRunParam] = useTabParam("runs", "run");
  // Empty to a value replaces (an automatic pick); anything else pushes.
  const setSelectedRunId = (id: string | null) => setRunParam(id, { push: !(selectedRunId === null && id) });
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
  const [chatOpen, setChatOpenState] = useState(false);
  const chatOpenRef = useRef(false);
  // Opening the panel after 15 minutes of inactivity starts a new chat; hiding it counts as activity.
  const setChatOpen = useCallback((next: boolean | ((open: boolean) => boolean)) => {
    const was = chatOpenRef.current;
    const open = typeof next === "function" ? next(was) : next;
    if (open === was) return;
    chatOpenRef.current = open;
    if (open && isFrontdoorIdle(frontdoorLastActivity())) {
      setChatIdState(null);
      try {
        localStorage.removeItem("wb.frontdoor.chat");
      } catch {
        // ignore
      }
    }
    if (!open) markFrontdoorActivity();
    setChatOpenState(open);
  }, []);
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
  const [paletteRequest, setPaletteRequest] = useState<PaletteOpenRequest>({ nonce: 0, view: "search" });
  const [quickCaptureDetail, setQuickCaptureDetail] = useState<OpenQuickCaptureDetail | undefined>(undefined);
  const [focusPty, setFocusPty] = useState<{ id: string; nonce: number } | null>(null);
  const [focusCoordinatorNonce, setFocusCoordinatorNonce] = useState<number>(0);
  // `?tab=notes&path=` opens that file (same handler as a chat link) until #10 reads `path`.
  const [openMarkdownTarget, setOpenMarkdownTarget] = useState<OpenMarkdownTarget | null>(() =>
    coldLink.tab === "notes" && coldLink.path ? { path: coldLink.path, nonce: Date.now() } : null,
  );
  const toast = useToast();
  const showGlobalToast = (msg: string) => toast.info(msg);

  // A 401 is final (no retry). It is latched until health answers again: react-query clears the error
  // while a refetch of a never-loaded query runs, which would unmount the Unlock screen and lose the
  // typed token and its "Token rejected" message.
  const unauthorizedSeen = useRef(false);
  const {
    data: health,
    error: healthError,
    isPending: healthPending,
  } = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: () => (unauthorizedSeen.current ? false : 30000),
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 1,
  });
  const healthAnswered = useRef(false);
  if (!healthPending || healthError) healthAnswered.current = true;
  if (healthError instanceof ApiError && healthError.status === 401) unauthorizedSeen.current = true;
  else if (health) unauthorizedSeen.current = false;
  const isUnauthorized = unauthorizedSeen.current;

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
    refetchInterval: 60_000,
    enabled: !isUnauthorized,
  });

  const projectScope = useProjectScopeValue(projects, openSwitcher);
  const { project: selectedProject, projectId: selectedProjectId, setProjectId } = projectScope;
  /** A page's own project selector: pushes and says the project changed everywhere (FR-12). */
  const onPageSelectProject = (id: string) => setProjectId(id, { toast: true });
  /** The switcher and palette: a plain user action. */
  const onChooseProject = (id: string) => setProjectId(id);

  const setTab = (t: TabId) => navigate(t);
  /** Where an Attention item leads (alert toasts and the palette's Needs-you rows). */
  const openAttentionItem = (item: AttentionItem) => {
    if (item.chat_id) {
      openFrontdoorChat(item.chat_id);
    } else if (item.run_id) {
      navigate("runs", { run: item.run_id });
    } else if (item.kind === "tsk_reminder" && item.task_id) {
      navigate("tasks", { task: item.task_id });
    } else if ((item.kind === "pr_failing_ci" || item.kind === "pr_needs_review") && item.project_id && item.pr_number) {
      navigate("pr-review", { project: item.project_id, pr: String(item.pr_number) });
    } else if (item.kind === "slack_sweep") {
      navigate("slack");
    } else {
      setAttentionOpen(true);
    }
  };
  const openPalette = (view: "search" | "agent", seed?: PaletteOpenRequest["seed"]) => {
    setPaletteRequest({ nonce: Date.now(), view, seed });
    setPaletteOpen(true);
  };
  const openRun = (runId: string) => navigate("runs", { run: runId });
  const openQuickNote = (noteId?: string | null) => navigate("quick-notes", noteId ? { note: noteId } : undefined);
  const openPr = (projectId: string, prNumber: number) =>
    navigate("pr-review", { project: projectId, pr: String(prNumber) });

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, [tab]);

  // Kept: DictationControls dispatches it.
  useEffect(() => {
    const handler = (ev: Event) => {
      const target = (ev as CustomEvent<string>).detail;
      if (isTabId(target)) navigate(target);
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
      navigate("runs", { run: runId });
    };
    window.addEventListener(OPEN_RUN_EVENT, handler);
    return () => window.removeEventListener(OPEN_RUN_EVENT, handler);
  }, [qc]);

  // Global keys (lib/shortcuts/registry.ts; rebindable in Settings → Keyboard).
  // ⌘/ opens the palette straight in the agent composer; pressed again it closes it.
  useShortcut("quickprompt.open", () => {
    setSwitcherOpen(false);
    setQuickCaptureOpen(false);
    if (paletteOpen && paletteRequest.view === "agent") setPaletteOpen(false);
    else openPalette("agent");
  });
  useShortcut("frontdoor.toggle", () => {
    setSwitcherOpen(false);
    setPaletteOpen(false);
    setChatOpen((v) => !v);
  });
  useShortcut("palette.toggle", () => {
    setSwitcherOpen(false);
    setChatOpen(false);
    if (paletteOpen && paletteRequest.view === "search") setPaletteOpen(false);
    else openPalette("search");
  });
  // Overrides the browser's print dialog.
  useShortcut("project.switch", () => {
    setPaletteOpen(false);
    setSwitcherOpen((v) => !v);
  });
  // Quick Note on every page, also over the ⌘K drawer (A-54).
  useShortcut("quicknote.capture", () => {
    setPaletteOpen(false);
    setSwitcherOpen(false);
    setQuickCaptureDetail(undefined);
    setQuickCaptureOpen((v) => !v);
  });

  // Go-to keys also work over the palette and the switcher, but never move the page under another dialog.
  const goFromKeyboard = (id: TabId) => {
    if (isAnyModalOpen() && !paletteOpen && !switcherOpen) return false;
    setPaletteOpen(false);
    setSwitcherOpen(false);
    setTab(id);
  };
  // The Mac app's menu bar (mac/Sources/AppDelegate.swift) runs shortcuts by id.
  useEffect(() => {
    const onMenu = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      // ⌘N means "new", so it must not close a note being written.
      if (id === "quicknote.capture" && quickCaptureOpen) return;
      runShortcut(id);
    };
    window.addEventListener("workbench:shortcut", onMenu);
    return () => window.removeEventListener("workbench:shortcut", onMenu);
  }, [quickCaptureOpen]);

  // Bottom dock.
  const toggleDock = () =>
    setDockCollapsed((v) => {
      saveDockCollapsed(!v);
      return !v;
    });
  const showDockTab = (id: string) => {
    setActiveDockTabId(id);
    if (dockCollapsed) toggleDock();
  };
  const closeDockTab = (id: string) => {
    setDockTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      saveDockTabs(next);
      if (activeDockTabId === id) setActiveDockTabId(next[0]?.id ?? null);
      return next;
    });
  };
  const dockIdx = dockTabs.findIndex((t) => t.id === activeDockTabId);
  const hasDockTabs = dockTabs.length > 0;
  useShortcut("dock.toggle", toggleDock, { enabled: hasDockTabs });
  useShortcut("dock.prevTab", () => showDockTab(dockTabs[(dockIdx - 1 + dockTabs.length) % dockTabs.length].id), { enabled: hasDockTabs });
  useShortcut("dock.nextTab", () => showDockTab(dockTabs[(dockIdx + 1) % dockTabs.length].id), { enabled: hasDockTabs });
  useShortcut(
    "dock.tabByNumber",
    (_e, binding) => {
      const t = dockTabs[Number(binding.slice(-1)) - 1];
      if (!t) return false;
      showDockTab(t.id);
    },
    { enabled: hasDockTabs },
  );
  useShortcut("dock.close", () => (activeDockTabId ? closeDockTab(activeDockTabId) : false), { enabled: hasDockTabs });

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
    const offQuickPrompt = onQuickPrompt((detail) => {
      setSwitcherOpen(false);
      openPalette("agent", detail);
    });
    // The Android app (WebView) and links open the palette with this event.
    const onOpenPaletteEvent = (e: Event) => {
      const v = (e as CustomEvent<string | undefined>).detail;
      openPalette(v === "agent" ? "agent" : "search");
    };
    window.addEventListener("workbench:open-palette", onOpenPaletteEvent);
    const offFrontdoor = onFrontdoorPrompt(() => {
      setChatOpen(true);
    });
    const offOpenChat = onOpenFrontdoorChat((id) => {
      setChatId(id);
      setChatOpen(true);
    });
    return () => {
      offCapture();
      offQuickPrompt();
      window.removeEventListener("workbench:open-palette", onOpenPaletteEvent);
      offFrontdoor();
      offOpenChat();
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
      stripParams(["share", "share_title", "share_text", "share_url"]);
    } else if (sp.get("palette")) {
      // Android launcher shortcuts and links: ?palette=search | ?palette=agent
      openPalette(sp.get("palette") === "agent" ? "agent" : "search");
      stripParams(["palette"]);
    } else if (sp.get("capture") === "1") {
      setQuickCaptureDetail(undefined);
      setQuickCaptureOpen(true);
      stripParams(["capture"]);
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
            const openItem = () => openAttentionItem(msg.item);
            // Desktop notifications cover an unfocused tab; a toast covers the one you're looking at.
            if (prefs.toastEnabled && isAppFocused()) {
              const text = msg.item.subtitle ? `${msg.item.title} — ${msg.item.subtitle}` : msg.item.title;
              toast.info(text, { label: "Open", onClick: openItem }, { ms: ATTENTION_TOAST_MS });
            }
            dispatchAlertNotification(msg.item, prefs, openItem);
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

  const getPagePromptContext = (): PagePromptContext | null => {
    const extra = getPageContext();
    if (tab === "pr-review" && selectedProject && extra.pr !== undefined) {
      return {
        kind: "pr",
        label: `PR #${extra.pr}`,
        contextLine: `Context: PR #${extra.pr} in ${selectedProject.name}`,
      };
    }
    if (tab === "notes" && typeof extra.note === "string" && extra.note) {
      const base = extra.note.split(/[\\/]/).pop() || extra.note;
      return {
        kind: "note",
        label: base,
        contextLine: `Context: Note ${extra.note}`,
      };
    }
    if (tab === "runs" && selectedRunId) {
      const run = runs.find((r) => r.id === selectedRunId);
      const runLabel = run?.title
        ? run.title.length > 28
          ? `${run.title.slice(0, 28)}…`
          : run.title
        : `Run ${selectedRunId.slice(0, 8)}`;
      return {
        kind: "run",
        label: runLabel,
        contextLine: `Context: Run ${selectedRunId}${run?.title ? ` (${run.title})` : ""}`,
      };
    }
    return null;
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

  /**
   * The one handler for in-app links (FR-11): chat answers, Quick Note links and
   * `AppLink` clicks. Sets the project only if it exists.
   */
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const selectedProjectIdRef = useRef(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  const applyLink = useCallback((href: string, opts: SetOptions = {}): boolean => {
    const dl = parseDeepLink(href);
    if (!dl) return false;
    let project = dl.project && projectsRef.current.some((p) => p.id === dl.project) ? dl.project : undefined;
    if (dl.githubRepo) {
      // A github.com link opens in the project that owns the repo. The issue drawer needs one,
      // so an issue of a repo no project knows stays a GitHub link; PR review can fetch any repo.
      project = projectForRepo(projectsRef.current, dl.githubRepo, selectedProjectIdRef.current)?.id;
      if (!project && dl.tab === "projects") return false;
    }
    navigate(dl.tab, linkParams(dl, project), opts);
    if (dl.tab === "notes" && dl.path) setOpenMarkdownTarget({ path: dl.path, nonce: Date.now() });
    // The front-door panel is non-modal: it stays open over the page a link opens,
    // except on phones, where it covers the whole screen.
    if (window.matchMedia?.("(max-width: 639px)")?.matches) setChatOpen(false);
    return true;
  }, []);
  useEffect(() => {
    setHrefHandler(applyLink);
    return () => setHrefHandler(null);
  }, [applyLink]);
  // A click on any github.com PR or issue link opens it in Workbench, not on GitHub.
  useEffect(() => {
    const onClick = (e: MouseEvent) => interceptGithubLinkClick(e, (href) => applyLink(href, { push: true }));
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [applyLink]);
  const handleDeepLink = (href: string): boolean => applyLink(href, { push: true });

  // Counters use the one run-state rule (FR-10).
  const liveCount = runs.filter((r) => runDisplayState(r) === "live").length;
  const needsYouCount = runs.filter((r) => runDisplayState(r) === "needs_you").length;

  // document.title: "(N) ‹Page› · ‹project› — Workbench" (FR-6, D41).
  const pageTitle = usePageTitleFor(tab) ?? navItem(tab).label;
  useEffect(() => {
    document.title = composeDocumentTitle(pageTitle, selectedProject?.name, needsYouCount);
  }, [pageTitle, selectedProject?.name, needsYouCount]);

  const defaultEngine: Engine = settings?.default_engine || "claude";
  const defaultPerm: PermissionMode =
    settings?.default_permission_mode || "auto";

  /** A new shell in the bottom dock, in `project`'s folder (palette: "Open a terminal"). */
  const openTerminalIn = async (project: ProjectRecord | null) => {
    const name = project ? `Terminal · ${project.name}` : "Terminal";
    const session = await api.createPtySession({ command: "shell", name, ...(project?.path ? { cwd: project.path } : {}) });
    pinToDock({ kind: "pty", targetId: session.id, title: name });
  };

  const agentInfos = useAgents();
  const saveSettingsPatch = async (patch: Partial<WorkbenchSettings>, done: string) => {
    if (!settings) throw new Error("Settings are not loaded yet");
    await api.updateSettings({ ...settings, ...patch });
    await qc.invalidateQueries({ queryKey: ["settings"] });
    toast.info(done);
  };
  // Workbench-wide palette commands (pages add their own while visible).
  const globalPaletteCommands: PaletteCommand[] = [
    {
      id: "g-terminal",
      label: "Open a terminal in the dock",
      sub: selectedProject ? `In ${selectedProject.name}` : "In your home folder",
      icon: TerminalSquare,
      keywords: "shell pty console",
      run: () => openTerminalIn(selectedProject ?? null),
      alt: { label: "Open it in the home folder", run: () => openTerminalIn(null) },
    },
    {
      id: "g-coordinator",
      label: "Coordinator: start or watch issue runs",
      sub: "Runs → Coordinator",
      icon: Workflow,
      keywords: "parallel issues epic fan out",
      run: () => {
        setFocusCoordinatorNonce((n) => n + 1);
        setTab("runs");
      },
    },
    {
      id: "g-attention",
      label: "Open the Needs-you inbox",
      sub: `${attentionSnapshot.active_count} need you · ${attentionSnapshot.total_count} in total`,
      icon: Bell,
      keywords: "attention inbox notifications",
      run: () => setAttentionOpen(true),
    },
    {
      id: "g-attention-refresh",
      label: "Refresh Needs-you",
      sub: "Re-check PRs, runs, tasks and Slack now",
      icon: RefreshCw,
      keywords: "attention reload",
      run: async () => {
        const snap = await api.refreshAttention();
        setAttentionSnapshot(snap);
        toast.info(`Needs-you refreshed: ${snap.active_count} need you`);
      },
    },
    {
      id: "g-chat",
      label: "Ask Workbench (chat)",
      icon: Bot,
      keywords: "frontdoor chat",
      run: () => setChatOpen(true),
    },
    {
      id: "g-switch-project",
      label: "Switch project…",
      icon: FolderGit2,
      run: () => setSwitcherOpen(true),
    },
    ...agentInfos
      .filter((a) => a.id !== defaultEngine)
      .map<PaletteCommand>((a) => ({
        id: `g-engine-${a.id}`,
        label: `Default agent: ${a.label}`,
        sub: `Now ${agentInfos.find((x) => x.id === defaultEngine)?.label ?? defaultEngine}`,
        icon: Settings2,
        keywords: "settings engine default model",
        run: () => saveSettingsPatch({ default_engine: a.id }, `Default agent is now ${a.label}`),
      })),
    ...PERMISSION_MODES.filter((m) => m.value !== defaultPerm).map<PaletteCommand>((m) => ({
      id: `g-perm-${m.value}`,
      label: `Default permission: ${m.label}`,
      sub: m.help,
      icon: Settings2,
      keywords: "settings permission mode default",
      confirm: m.value === "bypass" ? "Make Bypass permissions the default for new runs" : undefined,
      run: () => saveSettingsPatch({ default_permission_mode: m.value }, `New runs now default to ${m.label}`),
    })),
  ];
  usePaletteActions("global", globalPaletteCommands);

  const launchRun = async (params: {
    project_id?: string | null;
    skill_id?: string;
    prompt: string;
    engine: Engine;
    model?: string;
    effort?: string;
    permission_mode: PermissionMode;
    title?: string;
    repo_path?: string;
    issue_number?: number;
    github_repo?: string;
    pr_number?: number;
  }) => {
    const created = await api.createRun(params);
    await qc.invalidateQueries({ queryKey: ["runs"] });
    openRun(created.id);
  };

  const runsBadge = needsYouCount > 0 ? needsYouCount : liveCount || undefined;
  const runsBadgeTone: "amber" | "indigo" = needsYouCount > 0 ? "amber" : "indigo";
  const badgeFor = (id: TabId) => (id === "runs" ? runsBadge : undefined);
  const badgeLabel = (id: TabId) =>
    id === "runs" && runsBadge !== undefined
      ? `${runsBadge} ${needsYouCount > 0 ? "need you" : "live"}`
      : undefined;
  const badgeClass = (tone: "amber" | "indigo") =>
    tone === "amber" ? "bg-amber-500/20 text-amber-300" : "bg-indigo-500/20 text-indigo-300";

  if (isUnauthorized) return <UnlockScreen onUnlocked={() => qc.invalidateQueries()} />;
  // No shell (and no 401 usage error) behind the Unlock screen while the first health answer is out.
  if (!healthAnswered.current) return <div className="min-h-dvh bg-surface" />;

  const openQuickCaptureModal = () => {
    setQuickCaptureDetail(undefined);
    setQuickCaptureOpen(true);
  };
  const attentionLabel = "Needs attention";
  // Named from its content ("Needs attention 3"), so the visible count is part of the name (A-71).
  const attentionBadge = attentionSnapshot.total_count > 0 && (
    <span
      className={`absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-caption font-bold leading-none text-white ${
        attentionSnapshot.active_count > 0 ? "bg-amber-600" : "bg-indigo-600"
      }`}
    >
      {attentionSnapshot.total_count}
    </span>
  );

  /** The four quick actions, 32px each, in their own row (G-05, D-64). */
  const quickActions = (vertical: boolean) => {
    const btn =
     "control relative inline-flex shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100";
    const items: { label: string; id?: string; kbd?: string; icon: ReactNode; onClick: () => void; extra?: ReactNode }[] = [
      {
        label: attentionLabel,
        icon: <Bell className="h-4 w-4" aria-hidden />,
        onClick: () => setAttentionOpen(true),
        extra: (
          <>
            <span className="visually-hidden">{attentionLabel}</span>
            {attentionBadge}
          </>
        ),
      },
      { label: "Ask an agent", id: "quickprompt.open", kbd: kbdFor("quickprompt.open"), icon: <Sparkles className="h-4 w-4 text-indigo-300" aria-hidden />, onClick: () => openPalette("agent") },
      { label: "Command Palette", id: "palette.toggle", kbd: kbdFor("palette.toggle"), icon: <Command className="h-4 w-4" aria-hidden />, onClick: () => openPalette("search") },
      { label: "Quick Note", id: "quicknote.capture", kbd: kbdFor("quicknote.capture"), icon: <StickyNote className="h-4 w-4 text-amber-300" aria-hidden />, onClick: openQuickCaptureModal },
      { label: "Ask Workbench", id: "frontdoor.toggle", kbd: kbdFor("frontdoor.toggle"), icon: <Bot className="h-4 w-4 text-indigo-300" aria-hidden />, onClick: () => setChatOpen(true) },
    ];
    return (
      <div className={`flex gap-1.5 ${vertical ? "flex-col items-center" : "items-center"}`}>
        {items.map((it) => (
          <Tooltip key={it.label} content={it.kbd ? `${it.label} (${it.kbd})` : it.label} describe={false}>
            <button type="button" aria-label={it.extra ? undefined : it.label} aria-keyshortcuts={it.id ? ariaKeyshortcuts(keysFor(it.id)[0]) : undefined} onClick={it.onClick} className={btn}>
              {it.icon}
              {it.extra}
            </button>
          </Tooltip>
        ))}
      </div>
    );
  };

  /** Section links for the sidebar ("expanded"), the rail ("rail") and the rail overlay. */
  const sectionLinks = (mode: "expanded" | "rail", onNavigate?: () => void) =>
    NAV_ITEMS.map((item) => {
      const Icon = item.icon;
      const active = tab === item.id;
      const badge = badgeFor(item.id);
      if (mode === "rail") {
        return (
          <Tooltip key={item.id} content={kbdFor(`nav.${item.id}`) ? `${item.label} (${kbdFor(`nav.${item.id}`)})` : item.label} describe={false}>
            <AppLink
              tab={item.id}
              aria-label={badgeLabel(item.id) ? `${item.label}, ${badgeLabel(item.id)}` : item.label}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate}
              className={`relative flex h-10 w-10 items-center justify-center rounded-lg ${
                active ? "bg-zinc-800 text-indigo-300" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden />
              {badge !== undefined && (
                <span
                  aria-hidden
                  className={`absolute -right-0.5 -top-0.5 min-w-4 rounded-full px-1 text-center text-caption font-bold leading-4 ${
                    runsBadgeTone === "amber" ? "bg-amber-500 text-zinc-950" : "bg-accent text-surface"
                  }`}
                >
                  {badge}
                </span>
              )}
            </AppLink>
          </Tooltip>
        );
      }
      return (
        <AppLink
          key={item.id}
          tab={item.id}
          aria-current={active ? "page" : undefined}
          onClick={onNavigate}
          title={kbdFor(`nav.${item.id}`) ? `${item.label} (${kbdFor(`nav.${item.id}`)})` : undefined}
          className={`flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-body font-medium transition-colors ${
            active ? "bg-zinc-800/90 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <Icon className={`h-4 w-4 shrink-0 ${active ? "text-indigo-400" : "text-zinc-400"}`} aria-hidden />
            <span>{item.label}</span>
          </span>
          {badge !== undefined && (
            <span className={`rounded-full px-1.5 py-0.5 text-caption font-semibold ${badgeClass(runsBadgeTone)}`}>
              {badge}
              <span className="visually-hidden"> {needsYouCount > 0 ? "need you" : "live"}</span>
            </span>
          )}
        </AppLink>
      );
    });

  const projectButton = (onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-10 w-full items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-left hover:border-zinc-700"
      title={`Switch project (${kbdFor("project.switch")})`}
    >
      <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-caption text-zinc-400">Project</span>
        <span className="block truncate text-body font-medium text-zinc-100">
          {selectedProject?.name ?? "None selected"}
        </span>
      </span>
      <kbd className="shrink-0 rounded bg-zinc-800 px-1 text-hint text-zinc-400">{kbdFor("project.switch")}</kbd>
      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
    </button>
  );

  const footerActions = (onAction?: () => void) => (
    <div className="space-y-1 border-t border-zinc-800 p-2">
      <button
        type="button"
        onClick={() => {
          onAction?.();
          setConnectMobileOpen(true);
        }}
        className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-body font-medium text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
      >
        <QrCode className="h-4 w-4 text-indigo-400" aria-hidden /> Connect Android
      </button>
      {install.canInstall && (
        <button
          type="button"
          onClick={install.prompt}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-body font-medium text-indigo-300 hover:bg-zinc-900"
        >
          <Download className="h-4 w-4" aria-hidden /> Install Workbench app
        </button>
      )}
    </div>
  );

  /** The expanded sidebar body, also the rail overlay's content. */
  const expandedSidebar = (navName: string, onNavigate?: () => void) => (
    <>
      <div className="space-y-2 border-b border-zinc-800 p-2">
        {quickActions(false)}
        {projectButton(() => {
          onNavigate?.();
          setSwitcherOpen(true);
        })}
      </div>
      {/* Nav list and footer scroll as one, so nothing is clipped (G-08). */}
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <nav aria-label={navName} className="space-y-0.5 p-2">
          {sectionLinks("expanded", onNavigate)}
        </nav>
        {footerActions(onNavigate)}
        <div className="border-t border-zinc-800">
          <LocalClis health={health} onNavigate={onNavigate} />
        </div>
      </div>
    </>
  );

  const wide = isLg && !sidebarCollapsed;
  const inMore = !BOTTOM_TABS.includes(tab);
  const tabLabel = navItem(tab).label;

  return (
    <div className="relative flex h-dvh w-full flex-col md:flex-row overflow-hidden bg-zinc-950 text-zinc-100 pl-safe pr-safe">
      {/* Skip link (FR-6): no href="#main", which would rewrite the hash legacy #/runs links use. */}
      <a
        href="#"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="fixed left-2 top-2 z-[70] -translate-y-[200%] rounded-lg bg-zinc-900 px-4 py-3 text-body font-semibold text-zinc-100 shadow-xl focus:translate-y-0"
      >
        Skip to main content
      </a>

      {/* Phone top bar: the full title (two lines allowed), status chip, project chip, bell. */}
      <header className="shrink-0 border-b border-zinc-800 bg-zinc-950/95 pt-safe backdrop-blur md:hidden">
        <div className="flex min-h-14 items-center justify-between gap-2 py-1 pl-4 pr-2">
          <div className="line-clamp-2 min-w-0 flex-1 break-words text-body font-semibold leading-tight tracking-tight text-zinc-100">
            {tabLabel}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {(needsYouCount > 0 || liveCount > 0) && (
              <AppLink
                tab="runs"
                className={`flex h-11 items-center rounded-full px-3 text-caption font-semibold ${
                  needsYouCount > 0 ? "bg-amber-500/20 text-amber-300" : "bg-indigo-500/20 text-indigo-300"
                }`}
              >
                {needsYouCount > 0 ? `${needsYouCount} need you` : `${liveCount} live`}
              </AppLink>
            )}
            <button
              type="button"
              onClick={() => setSwitcherOpen(true)}
              aria-label={`${selectedProject?.name ?? "Project"}: switch project`}
              className="flex h-11 max-w-[7rem] items-center gap-1 rounded-lg border border-zinc-800 px-2 text-caption text-zinc-200 active:bg-zinc-800"
            >
              <FolderGit2 className="h-4 w-4 shrink-0 text-amber-400" aria-hidden />
              <span className="truncate">{selectedProject?.name ?? "Project"}</span>
            </button>
            <button
              type="button"
              onClick={() => openPalette("search")}
              aria-label="Search and actions"
              className="flex h-11 w-11 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-800"
            >
              <Search className="h-5 w-5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setAttentionOpen(true)}
              className="relative flex h-11 w-11 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-800"
            >
              <Bell className="h-5 w-5" aria-hidden />
              <span className="visually-hidden">{attentionLabel}</span>
              {attentionBadge}
            </button>
          </div>
        </div>
      </header>

      {/* Sidebar from 768px: 64px rail below 1024px, 240px (collapsible) from 1024px. */}
      <aside
        aria-label="Workbench sidebar"
        className={`hidden shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 md:flex ${wide ? "w-60" : "w-16"}`}
      >
        <div
          className={`flex shrink-0 items-center border-b border-zinc-800 py-3 ${
            wide ? "justify-between gap-2 px-4" : "flex-col gap-2 px-2"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <div aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent text-caption font-bold text-surface">
              W
            </div>
            {wide && <span className="text-body font-semibold tracking-tight text-zinc-100">Workbench</span>}
          </div>
          {isLg ? (
            <Tooltip content={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} describe={false}>
              <button
                type="button"
                aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!sidebarCollapsed}
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" aria-hidden /> : <PanelLeftClose className="h-4 w-4" aria-hidden />}
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="Expand sidebar" describe={false}>
              <button
                type="button"
                aria-label="Expand sidebar"
                aria-expanded={railOpen}
                onClick={() => setRailOpen(true)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <PanelLeftOpen className="h-4 w-4" aria-hidden />
              </button>
            </Tooltip>
          )}
        </div>
        {wide ? (
          expandedSidebar("Sections")
        ) : (
          <>
            <div className="flex shrink-0 flex-col items-center gap-2 border-b border-zinc-800 py-2">
              {quickActions(true)}
              <Tooltip content={`Switch project (⌘P): ${selectedProject?.name ?? "none"}`} describe={false}>
                <button
                  type="button"
                  aria-label={`Switch project: ${selectedProject?.name ?? "none selected"}`}
                  onClick={() => setSwitcherOpen(true)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-amber-400 hover:border-zinc-700"
                >
                  <FolderGit2 className="h-4 w-4" aria-hidden />
                </button>
              </Tooltip>
            </div>
            <div className="relative min-h-0 flex-1 overflow-y-auto">
              <nav aria-label="Sections" className="flex flex-col items-center gap-1 py-2">
                {sectionLinks("rail")}
              </nav>
              <div className="flex justify-center border-t border-zinc-800 py-2">
                <Tooltip content="Connect Android" describe={false}>
                  <button
                    type="button"
                    aria-label="Connect Android"
                    onClick={() => setConnectMobileOpen(true)}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-indigo-400 hover:bg-zinc-900"
                  >
                    <QrCode className="h-4 w-4" aria-hidden />
                  </button>
                </Tooltip>
              </div>
            </div>
          </>
        )}
      </aside>

      {/* Main Content Area + Persistent Mini Dock */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-zinc-950">
      {/* Main area box: the front-door bubble and its panel float over its bottom-right corner,
          above the mini dock (desktop) and the bottom nav (phone). */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <main id="main" tabIndex={-1} className="flex-1 min-h-0 overflow-hidden bg-zinc-950">
        <ProjectScopeProvider value={projectScope}>
        <Suspense fallback={<div className="p-6 text-caption text-zinc-500">Loading…</div>}>
        <TabPanel id="home" active={tab === "home"} visited={visitedTabs.has("home")} scroll>
            <CommandCenterPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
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
              onSelectRun={openRun}
              onTriggerSlack={(tpl) => setSlackModal({ open: true, template: tpl })}
              onNavigate={(t) => isTabId(t) && setTab(t)}
              onOpenQuickNote={openQuickNote}
            />
        </TabPanel>

        <TabPanel id="projects" active={tab === "projects"} visited={visitedTabs.has("projects")}>
            <ProjectsIssuesPage
              isActive={tab === "projects"}
              projects={projects}
              skills={skills}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              defaultMaxParallel={settings?.max_parallel || 2}
              onProjectsChanged={() =>
                qc.invalidateQueries({ queryKey: ["projects"] })
              }
              onBatchDispatched={(firstId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                navigate("runs", firstId ? { run: firstId } : undefined);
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
                openRun(runId);
              }}
            />
        </TabPanel>

        <TabPanel id="runs" active={tab === "runs"} visited={visitedTabs.has("runs")}>
            <RunsPage
              runs={runs}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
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
        </TabPanel>

        <TabPanel id="skills" active={tab === "skills"} visited={visitedTabs.has("skills")}>
            <SkillsPage
              isActive={tab === "skills"}
              skills={skills}
              onRefreshSkills={async () => {
                await api.refreshSkills();
                await qc.invalidateQueries({ queryKey: ["skills"] });
              }}
              onSelectToRun={(skill) => setModalSkill(skill)}
            />
        </TabPanel>

        <TabPanel id="mail" active={tab === "mail"} visited={visitedTabs.has("mail")}>
            <MailPage />
        </TabPanel>

        <TabPanel id="slack" active={tab === "slack"} visited={visitedTabs.has("slack")} scroll>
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
        </TabPanel>

        <TabPanel id="pr-review" active={tab === "pr-review"} visited={visitedTabs.has("pr-review")}>
            <PrReviewPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchSkillRun={launchRun}
              isActive={tab === "pr-review"}
              onOpenRun={openRun}
            />
        </TabPanel>

        <TabPanel id="quick-notes" active={tab === "quick-notes"} visited={visitedTabs.has("quick-notes")}>
            <QuickNotesPage
              projects={projects}
              onDeepLink={handleDeepLink}
              onOpenTasks={() => setTab("tasks")}
              isActive={tab === "quick-notes"}
            />
        </TabPanel>

        <TabPanel id="notes" active={tab === "notes"} visited={visitedTabs.has("notes")}>
            <NotesMeetingsPage
              isActive={tab === "notes"}
              projects={projects}
              selectedProjectId={selectedProjectId}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onRunCreated={(runId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                openRun(runId);
              }}
              onOpenTasks={() => setTab("tasks")}
              openTarget={openMarkdownTarget}
              onReturnToRun={(runId) => {
                qc.invalidateQueries({ queryKey: ["runs"] });
                openRun(runId);
              }}
            />
        </TabPanel>

        <TabPanel id="ask" active={tab === "ask"} visited={visitedTabs.has("ask")}>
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
        </TabPanel>

        <TabPanel id="flows" active={tab === "flows"} visited={visitedTabs.has("flows")}>
            <FlowsPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
              skills={skills}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
            />
        </TabPanel>

        <TabPanel id="tasks" active={tab === "tasks"} visited={visitedTabs.has("tasks")}>
            <TasksPage
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
              onOpenTerminal={(sid) => {
                setFocusPty({ id: sid, nonce: Date.now() });
                setTab("runs");
              }}
            />
        </TabPanel>

        <TabPanel id="vibexp" active={tab === "vibexp"} visited={visitedTabs.has("vibexp")}>
            <VibexpPage
              isActive={tab === "vibexp"}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProjectId={onPageSelectProject}
              defaultEngine={defaultEngine}
              defaultPermissionMode={defaultPerm}
              onLaunchRun={launchRun}
            />
        </TabPanel>

        <TabPanel id="make" active={tab === "make"} visited={visitedTabs.has("make")}>
            <MakePage />
        </TabPanel>

        <TabPanel id="settings" active={tab === "settings"} visited={visitedTabs.has("settings")} scroll>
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
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-caption text-rose-200 space-y-3">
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
                    className="control inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 text-caption font-medium text-rose-100 hover:bg-rose-500/30"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Retry
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-caption text-zinc-500">
                {settingsLoading ? "Loading settings..." : "Preparing settings..."}
              </div>
            )}
        </TabPanel>
        </Suspense>
        </ProjectScopeProvider>
      </main>
      <FrontdoorBubble
        open={chatOpen}
        onOpen={() => setChatOpen(true)}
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
      </div>
      <MiniDock
        tabs={dockTabs}
        activeTabId={activeDockTabId}
        collapsed={dockCollapsed}
        height={dockHeight}
        runs={runs}
        onSelectTab={setActiveDockTabId}
        onCloseTab={closeDockTab}
        onToggleCollapsed={toggleDock}
        onResizeHeight={(h) => {
          setDockHeight(h);
          saveDockHeight(h);
        }}
        onPopOutRun={openRun}
        onPopOutPty={(ptyId) => {
          setFocusPty({ id: ptyId, nonce: Date.now() });
          setTab("runs");
        }}
        onToast={showGlobalToast}
      />
      </div>

      {NAV_ITEMS.map((n) => (
        <NavShortcut key={n.id} id={n.id} onGo={goFromKeyboard} />
      ))}
      <ChordIndicator />

      {/* Phone bottom nav: four sections and "More" (the one control for the rest). */}
      <nav
        className="shrink-0 border-t border-zinc-800 bg-zinc-950/95 pb-safe backdrop-blur md:hidden"
        aria-label="Primary"
      >
        <div className="grid h-14 grid-cols-5">
          {BOTTOM_TABS.map((id) => {
            const item = navItem(id);
            const Icon = item.icon;
            const active = tab === id;
            const badge = badgeFor(id);
            return (
              <AppLink
                key={id}
                tab={id}
                aria-current={active ? "page" : undefined}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-caption font-medium ${
                  active ? "text-indigo-300" : "text-zinc-400 active:text-zinc-300"
                }`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" aria-hidden />
                  {badge !== undefined && (
                    <span
                      aria-hidden
                      className={`absolute -right-2.5 -top-1.5 min-w-4 rounded-full px-1 text-center text-caption font-bold leading-4 ${
                        runsBadgeTone === "amber" ? "bg-amber-500 text-zinc-950" : "bg-accent text-surface"
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </span>
                {item.shortLabel ?? item.label}
                {badge !== undefined && <span className="visually-hidden">, {badgeLabel(id)}</span>}
              </AppLink>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
            aria-haspopup="dialog"
            aria-label={inMore ? `More, current: ${tabLabel}` : "More"}
            className={`flex flex-col items-center justify-center gap-0.5 text-caption font-medium ${
              inMore ? "text-indigo-300" : "text-zinc-400 active:text-zinc-300"
            }`}
          >
            <MoreHorizontal className="h-5 w-5" aria-hidden />
            More
          </button>
        </div>
      </nav>

      {/* Rail overlay (768-1023px): the full sidebar as a drawer; closes on route change. */}
      <Dialog
        open={railOpen && !isLg}
        onClose={() => setRailOpen(false)}
        label="Workbench sidebar"
        variant="drawer"
        side="left"
        viewKey={tab}
      >
        <div className="flex h-full flex-col">{expandedSidebar("All sections", () => setRailOpen(false))}</div>
      </Dialog>

      <MoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} viewKey={tab}>
        <nav aria-label="More sections" className="space-y-0.5 p-2">
          {NAV_ITEMS.filter((n) => !BOTTOM_TABS.includes(n.id)).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <AppLink
                key={item.id}
                tab={item.id}
                aria-current={active ? "page" : undefined}
                onClick={() => setMoreOpen(false)}
                className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-body font-medium ${
                  active ? "bg-zinc-800 text-zinc-100" : "text-zinc-300 active:bg-zinc-800"
                }`}
              >
                <Icon className={`h-5 w-5 ${active ? "text-indigo-400" : "text-zinc-400"}`} aria-hidden />
                {item.label}
              </AppLink>
            );
          })}
        </nav>
        <div className="space-y-0.5 border-t border-zinc-800 p-2">
          {[
            { label: "Ask an agent or run a skill", icon: <Sparkles className="h-5 w-5 text-indigo-300" aria-hidden />, run: () => openPalette("agent") },
            { label: "New quick note", icon: <StickyNote className="h-5 w-5 text-amber-300" aria-hidden />, run: openQuickCaptureModal },
            { label: "Ask Workbench", icon: <Bot className="h-5 w-5 text-indigo-300" aria-hidden />, run: () => setChatOpen(true) },
            { label: "Search & actions", icon: <Search className="h-5 w-5 text-zinc-300" aria-hidden />, run: () => openPalette("search") },
            { label: "Connect Android", icon: <QrCode className="h-5 w-5 text-indigo-400" aria-hidden />, run: () => setConnectMobileOpen(true) },
            ...(install.canInstall
              ? [{ label: "Install Workbench app", icon: <Download className="h-5 w-5 text-indigo-300" aria-hidden />, run: install.prompt }]
              : []),
          ].map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={() => {
                setMoreOpen(false);
                a.run();
              }}
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-body font-medium text-zinc-300 active:bg-zinc-800"
            >
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
        <div className="border-t border-zinc-800">
          <LocalClis health={health} onNavigate={() => setMoreOpen(false)} />
        </div>
      </MoreSheet>

      {/* Modals & Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        request={paletteRequest}
        onViewChange={(view) => setPaletteRequest((r) => (r.view === view ? r : { ...r, view }))}
        projects={projects}
        skills={skills}
        slackTemplates={slackTemplates}
        pinnedActions={pinnedActions}
        attentionItems={attentionSnapshot.items}
        pageContext={paletteOpen ? getPagePromptContext() : null}
        globalProjectId={selectedProjectId}
        defaultEngine={defaultEngine}
        defaultPermissionMode={defaultPerm}
        onOpenAttentionItem={openAttentionItem}
        onOpenTerminal={openTerminalIn}
        onNavigate={(t) => isTabId(t) && setTab(t)}
        onRunSkill={(s) => setModalSkill(s)}
        onSelectSlackTemplate={(tpl) =>
          setSlackModal({ open: true, template: tpl })
        }
        onSelectProject={onChooseProject}
        onOpenRun={openRun}
        onOpenQuickNote={openQuickNote}
        onOpenObsidianNote={(filePath) => {
          setOpenMarkdownTarget({ path: filePath, nonce: Date.now() });
          navigate("notes", { path: filePath });
        }}
        onOpenPr={openPr}
      />

      <ProjectSwitcher
        open={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProjectId={onChooseProject}
        onNavigate={(t) => isTabId(t) && setTab(t)}
      />

      <ProjectScopeProvider value={projectScope}>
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
      </ProjectScopeProvider>

      <SendSlackModal
        open={slackModal.open}
        template={slackModal.template}
        onClose={() => setSlackModal({ open: false, template: null })}
        onSent={() => {
          qc.invalidateQueries({ queryKey: ["slack-history"] });
          qc.invalidateQueries({ queryKey: ["slack-templates"] });
        }}
      />


      <QuickCaptureModal
        open={quickCaptureOpen}
        initialDetail={quickCaptureDetail}
        currentContext={getQuickNoteContext()}
        onClose={() => setQuickCaptureOpen(false)}
        onOpenFullView={openQuickNote}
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
        onOpenRun={openRun}
        onOpenPr={openPr}
        onOpenTasks={(taskId) => (taskId ? navigate("tasks", { task: taskId }) : setTab("tasks"))}
        onOpenRunsTab={() => setTab("runs")}
        onOpenSlack={() => setTab("slack")}
        onToast={showGlobalToast}
        runs={runs}
      />

      <ConnectMobileModal
        open={connectMobileOpen}
        onClose={() => setConnectMobileOpen(false)}
      />

    </div>
  );
}
