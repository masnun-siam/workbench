import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, History, MessageSquarePlus, X } from "lucide-react";
import { api } from "../api";
import type { FrontdoorEngine, FrontdoorModel, RunRecord } from "../types";
import { EngineToggle, ModelToggle } from "./FrontdoorModel";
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
const HINT = "⇧⌘O new · ⌘J history · ⌘[ ⌘] prev/next · / focus";

export function FrontdoorDrawer({ open, onClose, chatId, onChatId, engine, onEngine, model, onModel, getContext, onLink, onOpenInAsk, onOpenSettings }: Props) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Bumped to pull focus back into the chat input.
  const [focusTick, setFocusTick] = useState(0);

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
  const state = useRef({ chats, chatId, switcherOpen, onChatId, onClose });
  state.current = { chats, chatId, switcherOpen, onChatId, onClose };

  const go = (id: string | null) => {
    setSwitcherOpen(false);
    onChatId(id);
    setFocusTick((n) => n + 1);
  };
  const goRef = useRef(go);
  goRef.current = go;

  useEffect(() => {
    if (!open) return;
    // Capture phase so these win over page-level shortcuts underneath the drawer
    // (e.g. the PR review page's plain "/" and "[" "]").
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      let handled = true;

      if (e.key === "Escape") {
        if (s.switcherOpen) {
          setSwitcherOpen(false);
          setFocusTick((n) => n + 1);
        } else {
          s.onClose();
        }
      } else if (mod && e.shiftKey && !e.altKey && key === "o") {
        // ⇧⌘O: new chat (⌘N is reserved by the browser for a new window).
        goRef.current(null);
      } else if (mod && !e.shiftKey && !e.altKey && key === "j") {
        // ⌘J: chat history switcher.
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

  return (
    <>
      <div
        className={`fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] transition-opacity duration-200 ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-label="Ask Workbench"
        aria-hidden={!open}
        className={`fixed inset-y-0 right-0 z-[70] flex w-full flex-col border-l border-zinc-800 bg-zinc-950 pt-safe shadow-2xl transition-[transform,visibility] duration-200 ease-out sm:w-[28rem] ${
          open ? "translate-x-0" : "invisible translate-x-full"
        }`}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
          <span className="text-sm font-semibold text-zinc-100">Ask</span>
          <EngineToggle
            engine={chatId ? (chats.find((c) => c.id === chatId)?.engine === "claude" ? "claude" : "hermes") : engine}
            onChange={(e) => {
              onEngine(e);
              go(null);
            }}
          />
          {(chatId ? chats.find((c) => c.id === chatId)?.engine === "claude" : engine === "claude") && (
            <ModelToggle model={model} onChange={onModel} />
          )}
          <div className="ml-auto flex items-center gap-0.5">
            <button
              onClick={() => go(null)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 md:h-8 md:w-8"
              aria-label="New chat"
              aria-keyshortcuts="Meta+Shift+O Control+Shift+O"
              title="New chat (⇧⌘O)"
            >
              <MessageSquarePlus className="h-4 w-4" />
            </button>
            <button
              onClick={() => setSwitcherOpen((v) => !v)}
              className={`flex h-10 w-10 items-center justify-center rounded-lg hover:bg-zinc-900 hover:text-zinc-100 md:h-8 md:w-8 ${
                switcherOpen ? "bg-zinc-900 text-zinc-100" : "text-zinc-400"
              }`}
              aria-label="Chat history"
              aria-keyshortcuts="Meta+J Control+J"
              title="Chat history (⌘J) · previous/next (⌘[ / ⌘])"
            >
              <History className="h-4 w-4" />
            </button>
            <button
              onClick={onOpenInAsk}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 md:h-8 md:w-8"
              aria-label="Open Ask page"
              title="History & activity"
            >
              <ExternalLink className="h-4 w-4" />
            </button>
            <button
              onClick={onClose}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 md:h-8 md:w-8"
              aria-label="Close"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="relative min-h-0 flex-1">
          {open && (
            <Suspense fallback={<div className="p-4 text-xs text-zinc-500">Loading…</div>}>
              <FrontdoorChat
                chatId={chatId}
                onChatCreated={(c: RunRecord) => onChatId(c.id)}
                getContext={getContext}
                onLink={onLink}
                engine={engine}
                model={model}
                onOpenSettings={onOpenSettings}
                onSwitchEngine={(e) => {
                  onEngine(e);
                  go(null);
                }}
                autoFocus
                focusTick={focusTick}
                hint={HINT}
              />
            </Suspense>
          )}
          {open && switcherOpen && (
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
      </aside>
    </>
  );
}
