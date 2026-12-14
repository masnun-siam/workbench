// @ui-tokens
import { Suspense, lazy, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, ChevronDown, History, Maximize2, MessageSquarePlus, X } from "lucide-react";
import { api } from "../api";
import type { FrontdoorEngine, FrontdoorModel, RunRecord } from "../types";
import { EngineBadge, EngineToggle, ModelToggle } from "./FrontdoorModel";
import { useAnyModalOpen } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { Tooltip } from "./ui/Tooltip";
import { ShortcutsHelp } from "./ShortcutsHelp";
import { useUrlParam } from "../lib/urlState";
import { useMediaQuery } from "../lib/useMediaQuery";
import { FrontdoorChatSwitcher } from "./FrontdoorChatSwitcher";

// The chat pulls in the markdown stack (react-markdown, remark-gfm, micromark);
// load it only when the panel is first opened so it stays out of the entry chunk.
const FrontdoorChat = lazy(() => import("./FrontdoorChat").then((m) => ({ default: m.FrontdoorChat })));

interface Props {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  chatId: string | null;
  onChatId: (id: string | null) => void;
  engine: FrontdoorEngine;
  onEngine: (e: FrontdoorEngine) => void;
  model: FrontdoorModel;
  onModel: (m: FrontdoorModel) => void;
  getContext: () => Record<string, unknown>;
  onLink: (href: string) => boolean;
  onOpenInAsk: () => void;
  onOpenSettings?: () => void;
}

function isEditable(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

/** Panel-only shortcuts (while focus is in the panel), listed for hints. */
const HINT = "⇧⌘O new · ⇧⌘J history · ⌘[ ⌘] prev/next · / focus · ? shortcuts";

/** Phone widths: the panel goes full screen and the bubble hides while it is open. */
const PHONE = "(max-width: 639px)";

/**
 * The front door as a floating chat bubble (bottom-right of the main area) and a
 * non-modal panel anchored to it. The page stays usable while the panel is open.
 * Once opened, the chat stays mounted when collapsed, so a running reply keeps
 * streaming and the bubble can show it (ring while busy, dot when a reply lands).
 * Render it inside a `relative` box around the main content.
 */
export function FrontdoorBubble({
  open,
  onOpen,
  onClose,
  chatId,
  onChatId,
  engine,
  onEngine,
  model,
  onModel,
  getContext,
  onLink,
  onOpenInAsk,
  onOpenSettings,
}: Props) {
  const panelId = useId();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [mounted, setMounted] = useState(open);
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false);
  // Bumped to pull focus back into the chat input.
  const [focusTick, setFocusTick] = useState(0);
  const [tab] = useUrlParam("tab");
  const phone = useMediaQuery(PHONE);
  const modalOpen = useAnyModalOpen();
  const panelRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLButtonElement>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // The Ask page is the full-size front door: opening (or landing on it while open) hands over to it.
  const jump = useRef(onOpenInAsk);
  jump.current = onOpenInAsk;
  useEffect(() => {
    if (open && tab === "ask") jump.current();
  }, [open, tab]);

  useEffect(() => {
    if (!open) {
      setSwitcherOpen(false);
      // Focus was in the panel: return it to the bubble rather than losing it to <body>.
      const active = document.activeElement;
      if (active instanceof Node && panelRef.current?.contains(active)) {
        if (bubbleRef.current?.isConnected && bubbleRef.current.offsetParent) bubbleRef.current.focus();
        else (active as HTMLElement).blur();
      }
      return;
    }
    setMounted(true);
    setUnread(false);
    setFocusTick((n) => n + 1);
  }, [open]);

  // Phone: the back gesture closes the full-screen panel, as it would a native screen.
  useEffect(() => {
    if (!open || !phone) return;
    window.history.pushState({ ...(window.history.state ?? {}), wbFrontdoorPanel: true }, "");
    let popped = false;
    const onPop = () => {
      popped = true;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      // Closed some other way: drop the entry we pushed (unless a navigation already replaced it).
      if (!popped && window.history.state?.wbFrontdoorPanel) window.history.back();
    };
  }, [open, phone]);

  // A reply that finishes while the panel is collapsed leaves an unread dot on the bubble.
  const openRef = useRef(open);
  openRef.current = open;
  const onBusyChange = (b: boolean) => {
    setBusy((prev) => {
      if (prev && !b && !openRef.current) setUnread(true);
      return b;
    });
  };

  const { data: chats = [] } = useQuery({
    queryKey: ["fd-chats"],
    queryFn: () => api.frontdoorListChats(100),
    enabled: open,
    retry: false,
  });

  // Latest values for the key handlers without re-binding them on every render.
  const state = useRef({ chats, chatId, switcherOpen, helpOpen, open });
  state.current = { chats, chatId, switcherOpen, helpOpen, open };

  const go = (id: string | null) => {
    setSwitcherOpen(false);
    onChatId(id);
    setFocusTick((n) => n + 1);
  };
  const goRef = useRef(go);
  goRef.current = go;

  // "?" toggles the shortcuts help anywhere outside text fields and modal dialogs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target)) return;
      const s = state.current;
      const inDialog = e.target instanceof Element && e.target.closest("[data-dialog-layer]");
      if (inDialog && !s.helpOpen) return;
      e.preventDefault();
      e.stopPropagation();
      setHelpOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Only while focus is in the panel: it is non-modal, so the page underneath keeps
    // its own shortcuts (e.g. the PR review page's plain "/" and "[" "]"). Capture phase
    // so these win over page handlers. ⌘J is Quick Note, handled by the app.
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      if (s.helpOpen) return;
      if (!(e.target instanceof Node) || !panelRef.current?.contains(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      let handled = true;

      if (mod && e.shiftKey && !e.altKey && key === "o") {
        // ⇧⌘O: new chat (⌘N is reserved by the browser for a new window).
        goRef.current(null);
      } else if (mod && e.shiftKey && !e.altKey && key === "j") {
        // ⇧⌘J: chat history switcher.
        if (s.switcherOpen) setFocusTick((n) => n + 1);
        setSwitcherOpen(!s.switcherOpen);
      } else if (mod && !e.shiftKey && !e.altKey && (e.key === "[" || e.key === "]") && !s.switcherOpen) {
        // ⌘[ older chat, ⌘] newer chat; newer than the newest is a new chat.
        const ids = s.chats.map((c: RunRecord) => c.id);
        const i = s.chatId ? ids.indexOf(s.chatId) : -1;
        if (e.key === "[") {
          const next = ids[i + 1];
          if (next) goRef.current(next);
        } else if (i > 0) {
          goRef.current(ids[i - 1]);
        } else if (i === 0) {
          goRef.current(null);
        }
      } else if (e.key === "/" && !mod && !e.altKey && !s.switcherOpen && !isEditable(e.target)) {
        // "/": focus the chat input when focus has wandered off it.
        setFocusTick((n) => n + 1);
      } else {
        handled = false;
      }

      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const current = chatId ? chats.find((c) => c.id === chatId) : undefined;
  const effectiveEngine: FrontdoorEngine | null = chatId ? (current ? (current.engine === "claude" ? "claude" : "hermes") : null) : engine;

  const showBubble = tab !== "ask" && !modalOpen && !(open && phone);
  const bubbleLabel = open ? "Hide Ask Workbench" : unread ? "Ask Workbench: new reply" : busy ? "Ask Workbench: working" : "Ask Workbench";

  return (
    <>
      {mounted && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label="Ask Workbench"
          data-frontdoor-panel=""
          hidden={!open}
          onKeyDown={(e) => {
            // Escape closes the panel only while focus is inside it. Inner layers
            // (history switcher, tooltips) take Escape first via the dialog stack.
            if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onClose();
            }
          }}
          className={
            phone
              ? "fixed inset-0 z-40 flex flex-col overflow-hidden bg-raised text-fg"
              : "absolute right-4 bottom-24 z-30 flex h-[min(640px,calc(100%-7rem))] w-[400px] max-w-[calc(100%-2rem)] animate-pop flex-col overflow-hidden rounded-xl border border-line bg-raised text-fg shadow-2xl"
          }
        >
          <div className={`shrink-0 border-b border-line px-3 py-2 ${phone ? "pt-safe" : ""}`}>
            <div className="flex items-center gap-2">
              <span className="text-body font-semibold text-fg">Ask</span>
              {chatId ? (
                effectiveEngine && <EngineBadge engine={effectiveEngine} />
              ) : (
                <EngineToggle engine={engine} onChange={onEngine} />
              )}
              <div className="ml-auto flex items-center gap-0.5">
                <IconButton label="New chat" onClick={() => go(null)} aria-keyshortcuts="Meta+Shift+O Control+Shift+O">
                  <MessageSquarePlus className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton
                  label="Chat history"
                  onClick={() => setSwitcherOpen((v) => !v)}
                  aria-keyshortcuts="Meta+Shift+J Control+Shift+J"
                  aria-expanded={switcherOpen}
                  className={switcherOpen ? "bg-line text-fg" : ""}
                >
                  <History className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton label="Open in Ask" onClick={onOpenInAsk}>
                  <Maximize2 className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton label="Close" onClick={onClose}>
                  <X className="h-4 w-4" aria-hidden />
                </IconButton>
              </div>
            </div>
            {effectiveEngine === "claude" && (
              <div className="mt-1.5 flex items-center">
                <ModelToggle model={model} onChange={onModel} />
              </div>
            )}
          </div>
          <div className="relative min-h-0 flex-1">
            <Suspense fallback={<div className="p-4 text-caption text-fg-muted">Loading…</div>}>
              <FrontdoorChat
                chatId={chatId}
                onChatCreated={(c: RunRecord) => onChatId(c.id)}
                getContext={getContext}
                onLink={onLink}
                engine={engine}
                model={model}
                onOpenSettings={onOpenSettings}
                onSwitchEngine={chatId ? undefined : onEngine}
                autoFocus
                focusTick={focusTick}
                hint={HINT}
                onBusyChange={onBusyChange}
              />
            </Suspense>
            {switcherOpen && (
              <FrontdoorChatSwitcher
                chats={chats}
                currentId={chatId}
                onPick={go}
                onClose={() => {
                  setSwitcherOpen(false);
                  setFocusTick((n) => n + 1);
                }}
              />
            )}
          </div>
        </div>
      )}

      {showBubble && (
        <div className="absolute right-4 bottom-4 z-30">
          <Tooltip content={open ? "Hide Ask Workbench (⌘K)" : "Ask Workbench (⌘K)"} describe={false}>
            <button
              ref={bubbleRef}
              type="button"
              data-frontdoor-bubble=""
              aria-label={bubbleLabel}
              aria-expanded={open}
              aria-controls={mounted ? panelId : undefined}
              aria-keyshortcuts="Meta+K Control+K"
              onClick={open ? onClose : onOpen}
              className="relative flex h-14 w-14 items-center justify-center rounded-full bg-accent text-surface shadow-lg transition-transform hover:scale-105 active:scale-95"
            >
              {busy && !open && (
                <span data-frontdoor-busy="" aria-hidden className="absolute inset-0 animate-ping rounded-full border-2 border-accent" />
              )}
              {open ? <ChevronDown className="h-6 w-6" aria-hidden /> : <Bot className="h-6 w-6" aria-hidden />}
              {unread && !open && (
                <span
                  data-frontdoor-unread=""
                  aria-hidden
                  className="absolute top-0.5 right-0.5 h-3.5 w-3.5 rounded-full border-2 border-surface bg-danger"
                />
              )}
            </button>
          </Tooltip>
        </div>
      )}
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}
