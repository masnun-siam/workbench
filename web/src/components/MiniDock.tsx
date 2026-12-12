import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Send,
  Terminal,
  X,
} from "lucide-react";
import { api, withAuthQuery } from "../api";
import { PtyTerminal } from "./PtyTerminal";
import { StatusBadge } from "./StatusBadge";
import type { DockTab } from "../lib/dockStore";
import type { RunEventRecord, RunRecord } from "../types";

interface MiniDockProps {
  tabs: DockTab[];
  activeTabId: string | null;
  collapsed: boolean;
  height: number;
  runs: RunRecord[];
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onToggleCollapsed: () => void;
  onResizeHeight: (h: number) => void;
  onPopOutRun: (runId: string) => void;
  onPopOutPty: (ptyId: string) => void;
  onToast: (msg: string) => void;
}

function summarizeEvent(ev: RunEventRecord): { role: string; text: string } | null {
  try {
    const p = JSON.parse(ev.payload_json) as Record<string, unknown>;
    if (ev.event_type === "assistant" && typeof p.text === "string" && p.text.trim()) {
      return { role: "assistant", text: p.text.trim() };
    }
    if ((ev.event_type === "user_reply" || ev.event_type === "user_prompt") && typeof p.text === "string") {
      return { role: "user", text: p.text.trim() };
    }
    if (ev.event_type === "tool_use" && Array.isArray(p.tools)) {
      const names = p.tools
        .map((t) => (typeof (t as { name?: string }).name === "string" ? (t as { name: string }).name : "tool"))
        .join(", ");
      return { role: "tool", text: `Tools: ${names}` };
    }
    if (ev.event_type === "error" && typeof p.message === "string") {
      return { role: "error", text: p.message };
    }
    if (ev.event_type === "system" && typeof p.message === "string") {
      return { role: "system", text: p.message };
    }
  } catch {
    // ignore
  }
  return null;
}

function MiniRunBody({
  runId,
  run,
  onToast,
}: {
  runId: string;
  run?: RunRecord;
  onToast: (msg: string) => void;
}) {
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [status, setStatus] = useState<string>(run?.status || "running");
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (run?.status) setStatus(run.status);
  }, [run?.status]);

  useEffect(() => {
    setEvents([]);
    const es = new EventSource(withAuthQuery(`/api/runs/${encodeURIComponent(runId)}/stream`));
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          kind?: string;
          event?: RunEventRecord;
          status?: string;
        };
        if (msg.kind === "event" && msg.event) {
          setEvents((prev) => {
            if (prev.some((e) => e.seq === msg.event!.seq)) return prev;
            return [...prev, msg.event!].slice(-60);
          });
        } else if (msg.kind === "status" && msg.status) {
          setStatus(msg.status);
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [runId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events.length]);

  const rows = events
    .map((e) => ({ seq: e.seq, parsed: summarizeEvent(e) }))
    .filter((x): x is { seq: number; parsed: { role: string; text: string } } => x.parsed !== null)
    .slice(-24);

  const handleSend = async () => {
    if (!reply.trim() || sending) return;
    setSending(true);
    try {
      await api.replyRun(runId, reply.trim());
      setReply("");
      onToast("Reply sent");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to send reply");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 font-mono text-[11px]">
        {rows.length === 0 ? (
          <div className="text-zinc-500">Listening to run stream…</div>
        ) : (
          rows.map((r) => (
            <div key={r.seq} className="leading-relaxed">
              <span
                className={`mr-2 rounded px-1 py-0.5 text-[10px] uppercase ${
                  r.parsed.role === "assistant"
                    ? "bg-indigo-500/15 text-indigo-300"
                    : r.parsed.role === "user"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : r.parsed.role === "error"
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-zinc-800 text-zinc-400"
                }`}
              >
                {r.parsed.role}
              </span>
              <span className="text-zinc-200 whitespace-pre-wrap break-words">
                {r.parsed.text.slice(0, 400)}
              </span>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {(status === "waiting_for_input" || status === "running") && (
        <div className="flex shrink-0 items-center gap-2 border-t border-zinc-800 bg-zinc-900/60 px-3 py-1.5">
          <input
            type="text"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              status === "waiting_for_input"
                ? "Run is waiting for input — reply here…"
                : "Send message to run…"
            }
            className="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            onClick={() => void handleSend()}
            disabled={sending || !reply.trim()}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Send className="h-3 w-3" /> Send
          </button>
        </div>
      )}
    </div>
  );
}

export function MiniDock({
  tabs,
  activeTabId,
  collapsed,
  height,
  runs,
  onSelectTab,
  onCloseTab,
  onToggleCollapsed,
  onResizeHeight,
  onPopOutRun,
  onPopOutPty,
  onToast,
}: MiniDockProps) {
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startY - e.clientY;
      const next = Math.max(180, Math.min(Math.round(window.innerHeight * 0.65), dragRef.current.startH + delta));
      onResizeHeight(next);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [onResizeHeight]);

  if (tabs.length === 0) return null;

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const activeRun =
    activeTab.kind === "run" ? runs.find((r) => r.id === activeTab.targetId) : undefined;

  return (
    <div
      className="flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950 shadow-[0_-8px_24px_rgba(0,0,0,0.4)]"
      style={collapsed ? undefined : { height }}
    >
      {/* Drag handle */}
      {!collapsed && (
        <div
          onMouseDown={(e) => {
            dragRef.current = { startY: e.clientY, startH: height };
          }}
          className="h-1.5 w-full cursor-row-resize bg-transparent hover:bg-indigo-500/40 transition-colors"
          title="Drag to resize dock"
        />
      )}

      {/* Tab strip */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const isActive = t.id === activeTab.id;
            const runObj = t.kind === "run" ? runs.find((r) => r.id === t.targetId) : undefined;
            return (
              <div
                key={t.id}
                className={`group flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs cursor-pointer transition ${
                  isActive
                    ? "bg-zinc-800 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200 border border-transparent"
                }`}
                onClick={() => {
                  onSelectTab(t.id);
                  if (collapsed) onToggleCollapsed();
                }}
              >
                {t.kind === "run" ? (
                  <Activity className="h-3 w-3 shrink-0 text-sky-400" />
                ) : (
                  <Terminal className="h-3 w-3 shrink-0 text-emerald-400" />
                )}
                <span className="truncate">{t.title}</span>
                {runObj?.status === "waiting_for_input" && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(t.id);
                  }}
                  className="ml-0.5 rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200"
                  aria-label={`Unpin ${t.title}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeRun && <StatusBadge status={activeRun.status} />}
          <button
            onClick={() => {
              if (activeTab.kind === "run") onPopOutRun(activeTab.targetId);
              else onPopOutPty(activeTab.targetId);
            }}
            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Open in full Runs tab"
          >
            <ExternalLink className="h-3 w-3" />
          </button>
          <button
            onClick={onToggleCollapsed}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title={collapsed ? "Expand dock" : "Collapse dock"}
          >
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Body */}
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab.kind === "run" ? (
            <MiniRunBody key={activeTab.targetId} runId={activeTab.targetId} run={activeRun} onToast={onToast} />
          ) : (
            <div className="h-full w-full p-1">
              <PtyTerminal key={activeTab.targetId} sessionId={activeTab.targetId} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
