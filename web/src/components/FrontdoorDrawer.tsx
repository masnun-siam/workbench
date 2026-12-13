// @ui-tokens
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { History, Keyboard, Maximize2, MessageSquarePlus, X } from "lucide-react";
import { api } from "../api";
import type { FrontdoorEngine, FrontdoorModel, RunRecord } from "../types";
import { EngineBadge, EngineToggle, ModelToggle } from "./FrontdoorModel";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { ShortcutsHelp } from "./ShortcutsHelp";
import { useUrlParam } from "../lib/urlState";
import { FrontdoorChatSwitcher } from "./FrontdoorChatSwitcher";

// The chat pulls in the markdown stack (react-markdown, remark-gfm, micromark);
// load it only when the drawer is first opened so it stays out of the entry chunk.
const FrontdoorChat = lazy(() => import("./FrontdoorChat").then((m) => ({ default: m.FrontdoorChat })));

interface Props {
  open: boolean;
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

/** Drawer-only shortcuts, listed for hints. */
const HINT = "⇧⌘O new · ⇧⌘J history · ⌘[ ⌘] prev/next · / focus · ? shortcuts";

export function FrontdoorDrawer({ open, onClose, chatId, onChatId, engine, onEngine, model, onModel, getContext, onLink, onOpenInAsk, onOpenSettings }: Props) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Bumped to pull focus back into the chat input.
  const [focusTick, setFocusTick] = useState(0);
  const [tab] = useUrlParam("tab");

  // Opening the drawer while on the Ask page jumps to that page instead.
  const jump = useRef({ tab, onOpenInAsk });
  jump.current = { tab, onOpenInAsk };
  useEffect(() => {
    if (open && jump.current.tab === "ask") jump.current.onOpenInAsk();
  }, [open]);

  const { data: chats = [] } = useQuery({
    queryKey: ["fd-chats"],
    queryFn: () => api.frontdoorListChats(100),
    enabled: open,
    retry: false,
  });

  useEffect(() => {
    if (!open) setSwitcherOpen(false);
  }, [open]);

  // Latest values for the key handler without re-binding it on every render.
  const state = useRef({ chats, chatId, switcherOpen, helpOpen, open });
  state.current = { chats, chatId, switcherOpen, helpOpen, open };

  const go = (id: string | null) => {
    setSwitcherOpen(false);
    onChatId(id);
    setFocusTick((n) => n + 1);
  };
  const goRef = useRef(go);
  goRef.current = go;

  // "?" toggles the shortcuts help, whether or not the drawer is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target)) return;
      const s = state.current;
      const inDialog = e.target instanceof Element && e.target.closest("[data-dialog-layer]");
      if (inDialog && !s.helpOpen && !s.open) return;
      e.preventDefault();
      e.stopPropagation();
      setHelpOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Capture phase so these win over page-level shortcuts underneath the drawer
    // (e.g. the PR review page's plain "/" and "[" "]"). Escape is the dialog stack's;
    // ⌘J is Quick Note, handled by the app.
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      if (s.helpOpen) return;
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

  return (
    <>
      <Dialog open={open} onClose={onClose} variant="drawer" label="Ask Workbench" hideHeader>
        <div className="flex h-full min-h-0 flex-col pt-safe">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <span className="text-body font-semibold text-fg">Ask</span>
            {chatId ? (
              effectiveEngine && <EngineBadge engine={effectiveEngine} />
            ) : (
              <EngineToggle engine={engine} onChange={onEngine} />
            )}
            {effectiveEngine === "claude" && <ModelToggle model={model} onChange={onModel} />}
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
              <IconButton label="Keyboard shortcuts" onClick={() => setHelpOpen(true)}>
                <Keyboard className="h-4 w-4" aria-hidden />
              </IconButton>
              <IconButton label="Close" onClick={onClose}>
                <X className="h-4 w-4" aria-hidden />
              </IconButton>
            </div>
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
      </Dialog>
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}
