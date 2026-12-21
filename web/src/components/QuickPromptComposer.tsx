// @ui-tokens
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  Clock,
  CornerDownLeft,
  DoorOpen,
  FileText,
  FolderGit2,
  GitPullRequest,
  Home,
  Loader2,
  Pin,
  Play,
  Plus,
  Search,
  Send,
  Shield,
  ShieldAlert,
  Sparkles,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react";
import { agentLabel, choiceFields, choiceSummary, useAgents, type AgentChoice } from "../lib/agents";
import { AgentPicker } from "./AgentPicker";
import { mentionsFrontdoor } from "../lib/mentions";
import { PERMISSION_MODES, permissionModeInfo } from "../lib/permissionMode";
import {
  buildPromptBodyWithContext,
  clearQuickPromptDraft,
  loadQuickPromptDraft,
  loadRecentPrompts,
  saveQuickPromptDraft,
  type PagePromptContext,
  type RecentPromptRecord,
} from "../lib/quickPromptDraft";
import { useLaunchPinnedAction, useQuickPromptLaunch } from "../lib/useQuickPromptLaunch";
import { useLaunchHost } from "../lib/hosts";
import { HostPicker } from "./HostPicker";
import type { Engine, PermissionMode, PinnedAction, ProjectRecord, SkillSummary } from "../types";
import { SkillPromptInput, composeSkillPrompt } from "./SkillPromptInput";
import { useDialogLayer } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { Kbd, ShortcutKbd } from "./ui/Kbd";

/** Text, skill or page context to start the composer with (applied once per `nonce`). */
export interface QuickPromptSeed {
  nonce: number;
  prompt?: string;
  skill?: SkillSummary | null;
  attachContext?: boolean;
  projectId?: string | null;
}

export interface QuickPromptComposerProps {
  /** True while the composer is shown; restores the draft each time it turns on. */
  open: boolean;
  onClose: () => void;
  /** Back to the palette's search (Backspace in an empty box, or the back button). */
  onBack?: () => void;
  seed?: QuickPromptSeed | null;
  projects: ProjectRecord[];
  globalProjectId: string;
  pinnedActions: PinnedAction[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  pageContext: PagePromptContext | null;
}

type OpenMenu = "target" | "engine" | "permission" | null;

type QuickPickItem =
  | { kind: "pinned"; id: string; action: PinnedAction }
  | { kind: "recent"; id: string; recent: RecentPromptRecord };

// The prompt draft restores on reopen; without this the engine silently snapped back to
// the settings default, so a run could start on a different engine than the user picked.
const ENGINE_KEY = "wb.quickprompt.engine";

function loadSavedEngine(): Engine | null {
  try {
    const v = localStorage.getItem(ENGINE_KEY);
    return v ? v : null;
  } catch {
    return null;
  }
}

function saveEngine(engine: Engine): void {
  try {
    localStorage.setItem(ENGINE_KEY, engine);
  } catch {
    // Storage unavailable: the selection just won't persist.
  }
}

function permissionTone(mode: PermissionMode): string {
  if (mode === "bypass") return "border-danger/40 bg-danger/10 text-danger hover:bg-danger/15";
  if (mode === "auto") return "border-warning/40 bg-warning/10 text-warning hover:bg-warning/15";
  return "border-line bg-surface text-fg hover:border-fg-muted/40 hover:bg-line/40";
}

function contextIcon(kind: PagePromptContext["kind"]) {
  if (kind === "pr") return GitPullRequest;
  if (kind === "note") return FileText;
  return TerminalSquare;
}

/** The agent composer of the command palette (formerly the ⌘/ Spotlight dialog). */
export function QuickPromptComposer({
  open,
  onClose,
  onBack,
  seed,
  projects,
  globalProjectId,
  pinnedActions,
  defaultEngine,
  defaultPermissionMode,
  pageContext,
}: QuickPromptComposerProps) {
  const agents = useAgents();
  const launchPinned = useLaunchPinnedAction(projects);
  const { launching, launchError, setLaunchError, launchPrompt } = useQuickPromptLaunch(projects);

  const [prompt, setPrompt] = useState("");
  const [skill, setSkill] = useState<SkillSummary | null>(null);
  const [homeDir, setHomeDir] = useState(false);
  const [projectIdOverride, setProjectIdOverride] = useState<string | null | undefined>(undefined);
  const [attachContext, setAttachContext] = useState(false);
  const [agent, setAgent] = useState<AgentChoice>(() => ({ engine: loadSavedEngine() ?? defaultEngine }));
  const engine = agent.engine;
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(defaultPermissionMode);
  const [recentPrompts, setRecentPrompts] = useState<RecentPromptRecord[]>([]);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedPick, setSelectedPick] = useState<number>(-1);
  const [hadRestoredDraft, setHadRestoredDraft] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // Which open/seed the state was last restored for; the draft is saved only after that render,
  // so the restore pass (still holding the previous values) never overwrites the saved draft.
  const restoreKey = open ? String(seed?.nonce ?? 0) : "";
  const [hydratedKey, setHydratedKey] = useState("");
  const seedSnapshot = useRef<{
    prompt: string;
    skill: SkillSummary | null;
    homeDir: boolean;
    projectIdOverride: string | null | undefined;
    attachContext: boolean;
  } | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Close open control popovers on Escape before closing the Spotlight dialog.
  useDialogLayer(open && openMenu !== null, {
    modal: false,
    onEscape: () => setOpenMenu(null),
  });

  // Restore draft + recents whenever the modal opens.
  useEffect(() => {
    if (!open) {
      setHydratedKey("");
      setOpenMenu(null);
      setProjectSearch("");
      setSelectedPick(-1);
      return;
    }
    setLaunchError("");
    setRecentPrompts(loadRecentPrompts());
    setAgent({ engine: loadSavedEngine() ?? defaultEngine });
    setPermissionMode(defaultPermissionMode);
    const seeded = Boolean(
      seed && (seed.prompt !== undefined || seed.skill !== undefined || seed.attachContext !== undefined || seed.projectId !== undefined),
    );
    // A seeded open (page action, "?text", fallback row) starts clean: a saved draft's skill or
    // folder must not ride along with a new prompt. Only a bare open restores the draft.
    const saved = seeded ? null : loadQuickPromptDraft();
    seedSnapshot.current = null;
    if (saved) {
      setPrompt(saved.prompt);
      setSkill(saved.skill);
      setHomeDir(saved.homeDir);
      setProjectIdOverride(saved.projectIdOverride);
      setAttachContext(Boolean(saved.attachContext && pageContext));
      setHadRestoredDraft(true);
    } else {
      const projectId = seed?.projectId;
      const next = {
        prompt: seed?.prompt ?? "",
        skill: seed?.skill ?? null,
        attachContext: Boolean(seed?.attachContext && pageContext),
        projectIdOverride: projectId === undefined || projectId === (globalProjectId || null) ? undefined : projectId,
      };
      setPrompt(next.prompt);
      setSkill(next.skill);
      setHomeDir(false);
      setProjectIdOverride(next.projectIdOverride);
      setAttachContext(next.attachContext);
      setHadRestoredDraft(false);
      // Until the user edits the seeded prompt, keep their saved draft as it is.
      if (seeded) seedSnapshot.current = { ...next, homeDir: false };
    }
    setHydratedKey(restoreKey);
  }, [open, seed?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus before paint: keys typed right after "?" in the palette must land in the box.
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open, seed?.nonce]);

  // Persist draft while open.
  useEffect(() => {
    if (!open || hydratedKey !== restoreKey) return;
    const snap = seedSnapshot.current;
    if (snap) {
      const untouched =
        snap.prompt === prompt &&
        snap.skill?.id === skill?.id &&
        snap.homeDir === homeDir &&
        snap.projectIdOverride === projectIdOverride &&
        snap.attachContext === attachContext;
      if (untouched) return;
      seedSnapshot.current = null;
    }
    saveQuickPromptDraft({
      prompt,
      skill,
      homeDir,
      projectIdOverride,
      attachContext,
    });
  }, [open, hydratedKey, restoreKey, prompt, skill, homeDir, projectIdOverride, attachContext]);

  // Close inline control popovers when clicking outside them.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (t.closest?.("[data-layer-popover]")) return;
      if (menuContainerRef.current && !menuContainerRef.current.contains(t)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openMenu]);

  const effectiveProjectId =
    projectIdOverride !== undefined ? projectIdOverride : globalProjectId || null;
  const activeProject = useMemo(
    () => projects.find((p) => p.id === effectiveProjectId) ?? null,
    [projects, effectiveProjectId],
  );
  const launchHost = useLaunchHost(homeDir ? null : activeProject, agent.engine);
  const isOverridden =
    !homeDir && projectIdOverride !== undefined && projectIdOverride !== (globalProjectId || null);

  const mentionScope = useMemo(
    () => ({ projectId: homeDir ? null : effectiveProjectId }),
    [homeDir, effectiveProjectId],
  );

  const bodyWithContext = buildPromptBodyWithContext(prompt, pageContext, attachContext);
  const composedPrompt = composeSkillPrompt(skill, bodyWithContext);
  const toFrontdoor = mentionsFrontdoor(composedPrompt);
  const hasContent = Boolean(prompt.trim() || skill);

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
    );
  }, [projects, projectSearch]);

  const quickPicks = useMemo<QuickPickItem[]>(() => {
    if (hasContent) return [];
    const pinned: QuickPickItem[] = pinnedActions.slice(0, 4).map((action) => ({
      kind: "pinned",
      id: `pin-${action.id}`,
      action,
    }));
    const recent: QuickPickItem[] = recentPrompts.slice(0, 4).map((rec) => ({
      kind: "recent",
      id: `rec-${rec.id}`,
      recent: rec,
    }));
    return [...pinned, ...recent];
  }, [hasContent, pinnedActions, recentPrompts]);

  useEffect(() => {
    if (quickPicks.length === 0 || selectedPick >= quickPicks.length) {
      setSelectedPick(-1);
    }
  }, [quickPicks.length, selectedPick]);

  const handleClear = () => {
    setPrompt("");
    setSkill(null);
    setAttachContext(false);
    setLaunchError("");
    setHadRestoredDraft(false);
    clearQuickPromptDraft();
    inputRef.current?.focus();
  };

  const handleLaunch = async () => {
    if (!composedPrompt || launching) return;
    setOpenMenu(null);
    const res = await launchPrompt({
      prompt,
      skill,
      projectId: effectiveProjectId,
      homeDir,
      host: launchHost.host,
      engine,
      ...choiceFields(agent),
      permissionMode,
      context: pageContext,
      attachContext,
    });
    if (res.ok) {
      clearQuickPromptDraft();
      setPrompt("");
      setSkill(null);
      setAttachContext(false);
      setHadRestoredDraft(false);
      onClose();
    }
  };

  const handleLaunchPinned = async (act: PinnedAction) => {
    const run = await launchPinned(act);
    if (run) onClose();
  };

  const handleApplyRecent = (rec: RecentPromptRecord) => {
    setPrompt(rec.prompt);
    setSkill(rec.skill);
    setHomeDir(rec.homeDir);
    if (!rec.homeDir && rec.projectId && rec.projectId !== globalProjectId) {
      setProjectIdOverride(rec.projectId);
    }
    setSelectedPick(-1);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const activatePick = (item: QuickPickItem) => {
    if (item.kind === "pinned") {
      void handleLaunchPinned(item.action);
    } else {
      handleApplyRecent(item.recent);
    }
  };

  const permInfo = permissionModeInfo(permissionMode);
  const CtxIcon = pageContext ? contextIcon(pageContext.kind) : null;

  return (
      <div ref={menuContainerRef} className="flex flex-col" role="group" aria-label="Ask an agent or run a skill">
        {/* Top bar: identity, target project pill, opt-in page context chip, close */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2.5 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            {onBack && (
              <IconButton label="Back to search" onClick={onBack}>
                <ArrowLeft className="h-4 w-4" aria-hidden />
              </IconButton>
            )}
            <span
              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                toFrontdoor
                  ? "border-accent/40 bg-accent/20 text-accent"
                  : "border-accent/30 bg-accent/10 text-accent"
              }`}
              aria-hidden
            >
              {toFrontdoor ? <DoorOpen className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
            </span>
            <span id="quick-prompt-title" className="text-caption font-semibold text-fg">
              {toFrontdoor ? "Send to Frontdoor" : "Ask an agent"}
            </span>

            {/* Target Project / Home Directory pill */}
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={openMenu === "target"}
                onClick={() => {
                  setProjectSearch("");
                  setOpenMenu((m) => (m === "target" ? null : "target"));
                }}
                className={`inline-flex h-7 max-w-[14rem] items-center gap-1.5 rounded-full border px-2.5 text-caption font-medium transition-colors ${
                  homeDir
                    ? "border-accent/40 bg-accent/10 text-fg"
                    : isOverridden
                      ? "border-accent/40 bg-accent/10 text-fg"
                      : "border-line bg-surface text-fg hover:border-fg-muted/40 hover:bg-line/40"
                }`}
              >
                {homeDir ? (
                  <Home className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                ) : (
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                )}
                <span className="truncate">
                  {homeDir ? "Home directory" : activeProject?.name ?? "No project"}
                </span>
                {isOverridden && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                    title="One-off project override"
                    aria-label="Override"
                  />
                )}
                <ChevronDown className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
              </button>

              {openMenu === "target" && (
                <div
                  role="listbox"
                  aria-label="Select target project"
                  data-layer-popover=""
                  className="animate-pop absolute left-0 top-full z-50 mt-1.5 w-72 overflow-hidden rounded-xl border border-line bg-raised shadow-2xl shadow-black/60"
                >
                  <div className="border-b border-line p-1.5">
                    <button
                      type="button"
                      role="option"
                      aria-selected={homeDir}
                      onClick={() => {
                        setHomeDir((v) => !v);
                        setOpenMenu(null);
                        inputRef.current?.focus();
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-caption font-medium transition-colors ${
                        homeDir ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/60"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Home className="h-3.5 w-3.5 text-accent" aria-hidden />
                        Run in home directory (~)
                      </span>
                      {homeDir && <Check className="h-3.5 w-3.5 text-accent" aria-hidden />}
                    </button>
                  </div>

                  {projects.length > 5 && (
                    <div className="flex items-center gap-2 border-b border-line px-2.5 py-1.5">
                      <Search className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                      <input
                        type="text"
                        value={projectSearch}
                        onChange={(e) => setProjectSearch(e.target.value)}
                        placeholder="Filter projects…"
                        autoFocus
                        className="w-full bg-transparent text-caption text-fg placeholder-fg-muted outline-none"
                      />
                    </div>
                  )}

                  <div className="max-h-56 overflow-y-auto overscroll-contain p-1.5">
                    {filteredProjects.length === 0 ? (
                      <div className="px-2.5 py-3 text-center text-caption text-fg-muted">
                        No matching projects
                      </div>
                    ) : (
                      filteredProjects.map((p) => {
                        const selected = !homeDir && effectiveProjectId === p.id;
                        const isGlobal = p.id === globalProjectId;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              setHomeDir(false);
                              setProjectIdOverride(isGlobal ? undefined : p.id);
                              setOpenMenu(null);
                              inputRef.current?.focus();
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption transition-colors ${
                              selected ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/60"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                              <span className="truncate font-medium">{p.name}</span>
                              {isGlobal && (
                                <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                                  Current
                                </span>
                              )}
                            </span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Opt-in Page Context chip */}
            {pageContext && CtxIcon && (
              <button
                type="button"
                onClick={() => setAttachContext((v) => !v)}
                aria-pressed={attachContext}
                className={`inline-flex h-7 max-w-[14rem] items-center gap-1.5 rounded-full border px-2.5 text-caption font-medium transition-all ${
                  attachContext
                    ? "border-accent/50 bg-accent/15 text-fg shadow-sm"
                    : "border-dashed border-line bg-surface/60 text-fg-muted hover:border-accent/40 hover:text-fg"
                }`}
              >
                {attachContext ? (
                  <CtxIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                ) : (
                  <Plus className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
                )}
                <span className="truncate">
                  {attachContext ? pageContext.label : `Attach ${pageContext.label}`}
                </span>
                {attachContext && <X className="h-3 w-3 shrink-0 opacity-70" aria-hidden />}
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {hasContent && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption text-fg-muted transition-colors hover:bg-line/60 hover:text-fg"
                title={hadRestoredDraft ? "Discard restored draft" : "Clear prompt"}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden sm:inline">Clear</span>
              </button>
            )}
            <IconButton label="Close quick prompt" onClick={onClose}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
        </div>

        {/* Hero composer input */}
        <div className="px-3.5 pt-3 sm:px-4 sm:pt-3.5">
          <div
            className={`rounded-xl border bg-surface transition-all ${
              toFrontdoor
                ? "border-accent/60 ring-2 ring-accent/20"
                : "border-line focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-accent/20"
            }`}
          >
            <SkillPromptInput
              ref={inputRef}
              value={prompt}
              onValueChange={(v) => {
                setPrompt(v);
                if (launchError) setLaunchError("");
              }}
              skill={skill}
              onSkillChange={(s) => {
                setSkill(s);
                if (launchError) setLaunchError("");
              }}
              mentionScope={mentionScope}
              rows={2}
              autoGrow
              maxAutoGrowHeight={200}
              aria-labelledby="quick-prompt-title"
              placeholder="Ask anything, type / for a skill, or @ for files and @frontdoor…"
              className="min-h-16 w-full resize-none rounded-xl bg-transparent px-3.5 py-3 text-body text-fg placeholder-fg-muted outline-none"
              onKeyDown={(e) => {
                if (onBack && e.key === "Backspace" && !prompt && !skill) {
                  e.preventDefault();
                  onBack();
                  return;
                }
                if (quickPicks.length > 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedPick((i) => (i + 1) % quickPicks.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedPick((i) => (i <= 0 ? quickPicks.length - 1 : i - 1));
                    return;
                  }
                  if (e.key === "Enter" && selectedPick >= 0 && quickPicks[selectedPick]) {
                    e.preventDefault();
                    activatePick(quickPicks[selectedPick]);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleLaunch();
                }
              }}
            />
          </div>

          {launchError && (
            <div
              role="alert"
              className="mt-2.5 flex items-center gap-2 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-caption text-danger"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                Could not start: {launchError}. Your text is kept.
              </span>
              <button
                type="button"
                onClick={() => void handleLaunch()}
                disabled={launching || !composedPrompt}
                className="control shrink-0 rounded-md border border-danger/40 px-2.5 text-caption font-medium hover:bg-danger/15 disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          )}
        </div>

        {/* Interactive controls bar: Engine pill, Permission mode pill, Launch button */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Engine pill */}
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={openMenu === "engine"}
                onClick={() => setOpenMenu((m) => (m === "engine" ? null : "engine"))}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-caption font-medium text-fg transition-colors hover:border-fg-muted/40 hover:bg-line/40"
              >
                <Bot className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                <span className="max-w-[14rem] truncate">
                  {agentLabel(agents, engine)}
                  {choiceSummary(agent) && <span className="font-mono font-normal text-fg-muted"> · {choiceSummary(agent)}</span>}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
              </button>

              {openMenu === "engine" && (
                <div
                  data-layer-popover=""
                  className="animate-pop absolute left-0 top-full z-50 mt-1.5 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-line bg-raised p-2.5 shadow-2xl shadow-black/60"
                >
                  <AgentPicker
                    value={agent}
                    onChange={(c) => {
                      if (c.engine !== agent.engine) saveEngine(c.engine);
                      setAgent(c);
                    }}
                    aria-label="Agent"
                  />
                </div>
              )}
            </div>

            <HostPicker launch={launchHost} compact />

            {/* Permission mode pill */}
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={openMenu === "permission"}
                onClick={() => setOpenMenu((m) => (m === "permission" ? null : "permission"))}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-caption font-medium transition-colors ${permissionTone(permissionMode)}`}
              >
                {permInfo?.risky ? (
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
                ) : (
                  <Shield className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                )}
                <span>{permInfo?.label ?? permissionMode}</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
              </button>

              {openMenu === "permission" && (
                <div
                  role="listbox"
                  aria-label="Select permission mode"
                  data-layer-popover=""
                  className="animate-pop absolute left-0 top-full z-50 mt-1.5 w-72 overflow-hidden rounded-xl border border-line bg-raised p-1.5 shadow-2xl shadow-black/60"
                >
                  {PERMISSION_MODES.map((m) => {
                    const selected = m.value === permissionMode;
                    return (
                      <button
                        key={m.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setPermissionMode(m.value);
                          setOpenMenu(null);
                          inputRef.current?.focus();
                        }}
                        className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          selected ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/60"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-caption font-medium">
                            <span
                              aria-hidden
                              className={`h-1.5 w-1.5 rounded-full ${
                                m.value === "bypass"
                                  ? "bg-danger"
                                  : m.value === "auto"
                                    ? "bg-warning"
                                    : "bg-success"
                              }`}
                            />
                            <span>{m.label}</span>
                          </div>
                          <div className="mt-0.5 text-caption text-fg-muted">{m.help}</div>
                        </div>
                        {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={launching || !composedPrompt}
            onClick={() => void handleLaunch()}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-accent px-4 text-caption font-semibold text-on-accent shadow-sm transition-all hover:bg-accent/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {launching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : toFrontdoor ? (
              <DoorOpen className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Send className="h-3.5 w-3.5" aria-hidden />
            )}
            <span>
              {launching
                ? toFrontdoor
                  ? "Sending…"
                  : "Starting…"
                : toFrontdoor
                  ? "Send to frontdoor"
                  : "Launch"}
            </span>
            {!launching && composedPrompt && (
              <CornerDownLeft className="h-3 w-3 opacity-75" aria-hidden />
            )}
          </button>
        </div>

        {/* Empty-state Pinned & Recent quick picks */}
        {quickPicks.length > 0 && (
          <div className="border-t border-line/70 px-2.5 py-2 sm:px-3">
            <div className="max-h-52 space-y-2 overflow-y-auto overscroll-contain">
              {pinnedActions.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 px-2 pb-1 text-caption font-medium text-fg-muted">
                    <Pin className="h-3 w-3 text-warning" aria-hidden />
                    <span>Pinned actions</span>
                  </div>
                  <div className="space-y-0.5">
                    {quickPicks
                      .filter((it): it is Extract<QuickPickItem, { kind: "pinned" }> => it.kind === "pinned")
                      .map((item) => {
                        const idx = quickPicks.indexOf(item);
                        const active = idx === selectedPick;
                        const proj = projects.find((p) => p.id === item.action.project_id)?.name;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setSelectedPick(idx)}
                            onClick={() => activatePick(item)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption transition-colors ${
                              active ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/50"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Play className="h-3 w-3 shrink-0 text-accent" aria-hidden />
                              <span className="truncate font-medium">{item.action.title}</span>
                              {proj && (
                                <span className="hidden truncate text-fg-muted sm:inline">
                                  · {proj}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 font-mono text-caption text-fg-muted">
                              {item.action.engine}
                            </span>
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}

              {recentPrompts.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 px-2 pb-1 text-caption font-medium text-fg-muted">
                    <Clock className="h-3 w-3" aria-hidden />
                    <span>Recent</span>
                  </div>
                  <div className="space-y-0.5">
                    {quickPicks
                      .filter((it): it is Extract<QuickPickItem, { kind: "recent" }> => it.kind === "recent")
                      .map((item) => {
                        const idx = quickPicks.indexOf(item);
                        const active = idx === selectedPick;
                        const proj = item.recent.homeDir
                          ? "~ Home"
                          : projects.find((p) => p.id === item.recent.projectId)?.name;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setSelectedPick(idx)}
                            onClick={() => activatePick(item)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption transition-colors ${
                              active ? "bg-accent/15 text-fg" : "text-fg hover:bg-line/50"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Sparkles className="h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
                              <span className="truncate">{item.recent.label}</span>
                            </span>
                            {proj && (
                              <span className="shrink-0 truncate text-fg-muted">{proj}</span>
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Keycap footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-line/70 bg-surface/60 px-3.5 py-2 text-caption text-fg-muted sm:px-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <Kbd>/</Kbd> skills
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>@</Kbd> files &amp; frontdoor
            </span>
            {quickPicks.length > 0 && (
              <span className="hidden items-center gap-1 sm:inline-flex">
                <Kbd>↑↓</Kbd> picks
              </span>
            )}
          </div>
          <div className="flex items-center gap-x-3">
            <span className="hidden items-center gap-1 sm:inline-flex">
              <Kbd>⇧↵</Kbd> newline
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>↵</Kbd> {toFrontdoor ? "send" : "launch"}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutKbd id="quickprompt.open" /> toggle
            </span>
          </div>
        </div>
      </div>
  );
}
