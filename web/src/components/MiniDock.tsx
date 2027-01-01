import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Send,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { api, withAuthQuery } from "../api";
import { PtyTerminal } from "./PtyTerminal";
import {
  buildDisplayItems,
  EventRow,
  getCurrentActivity,
  NOISE_EVENT_TYPES,
  ToolGroup,
} from "./RunTranscript";
import { StatusBadge } from "./StatusBadge";
import { HostBadge } from "./HostBadge";
import { IconButton } from "./ui/IconButton";
import type { DockTab } from "../lib/dockStore";
import { formatBinding, keysFor, useShortcut } from "../lib/shortcuts";
import { isPermission, permissionDetail } from "../lib/pendingQuestion";
import type { PendingQuestion, RunEventRecord, RunRecord } from "../types";

type DockRunView = "pretty" | "raw";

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

function MiniRunBody({
  runId,
  run,
  view,
  onSwitchToRaw,
  onToast,
}: {
  runId: string;
  run?: RunRecord;
  view: DockRunView;
  onSwitchToRaw: () => void;
  onToast: (msg: string) => void;
}) {
  const [runDetail, setRunDetail] = useState<RunRecord | null>(run ?? null);
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [multiPicks, setMultiPicks] = useState<number[]>([]);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const pendingRef = useRef<RunEventRecord[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (run) {
      setRunDetail((prev) => (prev ? { ...prev, ...run } : run));
    }
  }, [run]);

  useEffect(() => {
    let cancelled = false;
    seenSeqRef.current = new Set();
    pendingRef.current = [];
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    setEvents([]);

    api
      .getRun(runId)
      .then((r) => {
        if (!cancelled) setRunDetail(r);
      })
      .catch(() => {
        // fallback to prop run if transient error
      });

    const es = new EventSource(withAuthQuery(`/api/runs/${encodeURIComponent(runId)}/stream`));
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          kind?: string;
          event?: RunEventRecord;
          status?: string;
          activity?: string | null;
          pending_question?: PendingQuestion | null;
        };
        if (msg.kind === "event" && msg.event) {
          const rec = msg.event;
          if (NOISE_EVENT_TYPES.has(rec.event_type)) return;
          if (seenSeqRef.current.has(rec.seq)) return;
          seenSeqRef.current.add(rec.seq);
          pendingRef.current.push(rec);
          if (flushTimerRef.current === null) {
            flushTimerRef.current = window.setTimeout(() => {
              flushTimerRef.current = null;
              if (cancelled) return;
              const batch = pendingRef.current;
              pendingRef.current = [];
              if (batch.length === 0) return;
              setEvents((prev) => [...prev, ...batch]);
            }, 120);
          }
        } else if (msg.kind === "activity") {
          setRunDetail((prev) => (prev ? { ...prev, activity: msg.activity ?? null } : prev));
        } else if (msg.kind === "status" && msg.status) {
          setRunDetail((prev) =>
            prev
              ? {
                  ...prev,
                  status: msg.status as RunRecord["status"],
                  pending_question_json: msg.pending_question
                    ? JSON.stringify(msg.pending_question)
                    : prev.pending_question_json,
                }
              : prev
          );
          api
            .getRun(runId)
            .then((r) => {
              if (!cancelled) setRunDetail(r);
            })
            .catch(() => {});
        }
      } catch {
        // ignore
      }
    };
    return () => {
      cancelled = true;
      es.close();
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, [runId]);

  const effectiveRun = runDetail ?? run ?? null;
  const status = effectiveRun?.status ?? "running";
  const inTerminal =
    Boolean(effectiveRun?.pty_session_id) &&
    (status === "interactive" || status === "handed_off");
  const showTerminal = inTerminal && view === "raw";

  const pendingQuestion = useMemo<PendingQuestion | null>(() => {
    if (!effectiveRun?.pending_question_json) return null;
    try {
      return JSON.parse(effectiveRun.pending_question_json) as PendingQuestion;
    } catch {
      return null;
    }
  }, [effectiveRun?.pending_question_json]);

  const [customAnswerText, setCustomAnswerText] = useState("");
  useEffect(() => {
    setMultiPicks([]);
    setCustomAnswerText("");
  }, [pendingQuestion?.question, pendingQuestion?.current]);

  const displayItems = useMemo(() => buildDisplayItems(events), [events]);
  const currentActivity = useMemo(() => getCurrentActivity(displayItems), [displayItems]);

  const activity = effectiveRun?.activity ?? "";
  const agentWorking =
    status === "running" ||
    (inTerminal && activity !== "done" && activity !== "idle" && activity !== "blocked");
  const terminalNeedsYou = inTerminal && activity === "blocked" && !pendingQuestion;
  const canReply =
    inTerminal ||
    status === "waiting_for_input" ||
    (Boolean(effectiveRun?.provider_session_id) && status !== "running" && status !== "queued");

  useEffect(() => {
    if (!showTerminal) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [displayItems.length, currentActivity, showTerminal]);

  const handleSend = async (textToSend?: string, optionIndices?: number[], customAnswer?: boolean) => {
    const text = (textToSend ?? reply).trim();
    if ((!text && !optionIndices?.length) || sending) return;
    setSending(true);
    try {
      const updated = customAnswer
        ? await api.replyRun(runId, text, optionIndices, true)
        : await api.replyRun(runId, text, optionIndices);
      setRunDetail(updated);
      if (textToSend === undefined) setReply("");
      if (customAnswer) setCustomAnswerText("");
      onToast("Reply sent");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to send reply");
    } finally {
      setSending(false);
    }
  };

  if (showTerminal && effectiveRun?.pty_session_id) {
    return (
      <div className="h-full w-full p-1">
        <PtyTerminal key={effectiveRun.pty_session_id} sessionId={effectiveRun.pty_session_id} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Compact Pending Question Banner */}
      {pendingQuestion && (status === "waiting_for_input" || inTerminal) && (
        <div className="mx-2.5 mt-2 max-h-36 shrink-0 overflow-y-auto rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="text-caption font-semibold text-amber-300">
                Waiting for input ({pendingQuestion.source})
              </div>
              <p className="mt-0.5 text-caption text-zinc-100">{pendingQuestion.question}</p>
              {permissionDetail(pendingQuestion) && (
                <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-caption text-zinc-300">
                  {permissionDetail(pendingQuestion)}
                </pre>
              )}
              {pendingQuestion.options.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {pendingQuestion.options.map((opt, idx) => {
                    const multi = Boolean(pendingQuestion.multi_select && inTerminal);
                    const picked = multi && multiPicks.includes(idx);
                    return (
                      <button
                        key={`${idx}-${opt.label}`}
                        disabled={sending}
                        title={opt.description?.trim() || undefined}
                        onClick={() =>
                          multi
                            ? setMultiPicks((p) =>
                                p.includes(idx) ? p.filter((i) => i !== idx) : [...p, idx]
                              )
                            : void handleSend(opt.label, inTerminal ? [idx] : undefined)
                        }
                        className={`control rounded-md border px-2 text-caption font-medium transition-colors disabled:opacity-50 ${
                          picked
                            ? "border-amber-300 bg-amber-500/30 text-amber-50"
                            : "border-amber-400/30 bg-zinc-900/90 text-amber-200 hover:bg-amber-500/20"
                        }`}
                      >
                        {picked ? "✓ " : ""}
                        {opt.label}
                      </button>
                    );
                  })}
                  {pendingQuestion.multi_select && inTerminal && (
                    <button
                      disabled={sending || (multiPicks.length === 0 && !customAnswerText.trim())}
                      onClick={() => {
                        const sortedPicks = [...multiPicks].sort((a, b) => a - b);
                        if (customAnswerText.trim()) {
                          void handleSend(
                            customAnswerText,
                            sortedPicks.length > 0 ? sortedPicks : undefined,
                            true
                          );
                        } else {
                          void handleSend(
                            multiPicks.map((i) => pendingQuestion.options[i]?.label ?? "").join(", "),
                            sortedPicks
                          );
                        }
                      }}
                      className="control rounded-md border border-amber-300/60 bg-amber-500/25 px-2.5 text-caption font-semibold text-amber-50 hover:bg-amber-500/35 disabled:opacity-40"
                    >
                      Next
                    </button>
                  )}
                </div>
              )}
              {!isPermission(pendingQuestion) && (
                <div className="mt-1.5 flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customAnswerText}
                    onChange={(e) => setCustomAnswerText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && customAnswerText.trim()) {
                        e.preventDefault();
                        const sortedPicks =
                          pendingQuestion.multi_select && inTerminal && multiPicks.length > 0
                            ? [...multiPicks].sort((a, b) => a - b)
                            : undefined;
                        void handleSend(customAnswerText, sortedPicks, true);
                      }
                    }}
                    disabled={sending}
                    aria-label="Custom answer"
                    placeholder="Or type your own answer…"
                    className="min-w-0 flex-1 rounded-md border border-amber-400/30 bg-zinc-900/90 px-2 py-1 text-caption text-zinc-100 placeholder-zinc-400 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={sending || !customAnswerText.trim()}
                    onClick={() => {
                      const sortedPicks =
                        pendingQuestion.multi_select && inTerminal && multiPicks.length > 0
                          ? [...multiPicks].sort((a, b) => a - b)
                          : undefined;
                      void handleSend(customAnswerText, sortedPicks, true);
                    }}
                    className="control shrink-0 rounded-md border border-amber-300/60 bg-amber-500/25 px-2 text-caption font-semibold text-amber-50 hover:bg-amber-500/35 disabled:opacity-40"
                  >
                    Send
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rich Pretty Transcript */}
      <div className="flex-1 min-w-0 overflow-y-auto px-3 py-2.5 space-y-2">
        {displayItems.length === 0 ? (
          <div className="flex items-center gap-2 text-caption text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Listening to run stream…
          </div>
        ) : (
          displayItems.map((item) =>
            item.kind === "tools" ? (
              <ToolGroup key={item.key} tools={item.tools} />
            ) : (
              <EventRow key={item.key} event={item.ev} />
            )
          )
        )}

        {agentWorking && (
          <div className="flex items-center gap-2 px-1 text-caption text-emerald-300">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="truncate">
              {currentActivity ? `Running ${currentActivity}` : "Working…"}
            </span>
          </div>
        )}

        {terminalNeedsYou && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-caption text-amber-200">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              The terminal is waiting for you (a permission prompt or menu).
            </span>
            <button
              onClick={onSwitchToRaw}
              className="control rounded border border-amber-400/40 bg-amber-500/20 px-2 font-medium hover:bg-amber-500/30"
            >
              Open raw
            </button>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Reply Bar */}
      {canReply && (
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
                : inTerminal
                  ? "Message the agent (typed into its terminal)…"
                  : "Send a message to resume this session…"
            }
            className="control flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-caption text-zinc-100 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            onClick={() => void handleSend()}
            disabled={sending || !reply.trim()}
            className="control inline-flex items-center justify-center gap-1 rounded-md bg-accent px-2.5 text-caption font-medium text-surface hover:bg-accent/90 disabled:opacity-50"
          >
            <Send className="h-3 w-3" /> {inTerminal || status === "waiting_for_input" ? "Send" : "Resume"}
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
  const [runViews, setRunViews] = useState<Record<string, DockRunView>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  // Focus the dock's terminal (expanding the dock first); without one, the dock itself.
  useShortcut(
    "dock.focus",
    () => {
      if (collapsed) onToggleCollapsed();
      requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root) return;
        const term = root.querySelector<HTMLElement>(".xterm-helper-textarea");
        (term ?? root).focus();
      });
    },
    { enabled: tabs.length > 0 },
  );
  // Leave the terminal: plain Esc stays with it (vim and TUIs need it).
  useShortcut(
    "dock.leave",
    () => {
      (document.activeElement as HTMLElement | null)?.blur();
      const page = document.querySelector<HTMLElement>("main");
      if (page) {
        if (!page.hasAttribute("tabindex")) page.setAttribute("tabindex", "-1");
        page.focus({ preventScroll: true });
      }
    },
    { enabled: tabs.length > 0, when: (e) => e.target instanceof Node && !!rootRef.current?.contains(e.target) },
  );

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
  const activeInTerminal =
    Boolean(activeRun?.pty_session_id) &&
    (activeRun?.status === "interactive" || activeRun?.status === "handed_off");
  const activeRunView: DockRunView = runViews[activeTab.targetId] ?? "pretty";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      aria-label="Bottom dock"
      className="flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950 shadow-[0_-8px_24px_rgba(0,0,0,0.4)] outline-none"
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
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const isActive = t.id === activeTab.id;
            const runObj = t.kind === "run" ? runs.find((r) => r.id === t.targetId) : undefined;
            const needsAttention =
              runObj?.status === "waiting_for_input" ||
              Boolean(runObj?.pending_question_json) ||
              runObj?.activity === "blocked";
            return (
              <div
                key={t.id}
                className={`group flex max-w-[200px] shrink-0 items-center gap-0.5 rounded-md text-caption transition ${
                  isActive
                    ? "bg-zinc-800 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200 border border-transparent"
                }`}
              >
                <button
                  type="button"
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => {
                    onSelectTab(t.id);
                    if (collapsed) onToggleCollapsed();
                  }}
                  className="hit-target flex min-w-0 flex-1 items-center gap-1.5 rounded-md pl-2 text-left"
                >
                  {t.kind === "run" ? (
                    <Activity className="h-3 w-3 shrink-0 text-sky-400" aria-hidden />
                  ) : (
                    <Terminal className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden />
                  )}
                  <span className="truncate">{t.title}</span>
                  <HostBadge hostName={runObj?.host_name} hostState={runObj?.host_state} className="shrink-0" />
                  {needsAttention && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" role="img" aria-label="Needs attention" />
                  )}
                </button>
                <IconButton label={`Unpin ${t.title}`} onClick={() => onCloseTab(t.id)}>
                  <X className="h-3 w-3" aria-hidden />
                </IconButton>
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {activeTab.kind === "run" && activeInTerminal && !collapsed && (
            <div
              className="inline-flex overflow-hidden rounded border border-zinc-700 text-caption"
              role="radiogroup"
              aria-label="Docked run view"
            >
              {(["pretty", "raw"] as DockRunView[]).map((v) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={activeRunView === v}
                  onClick={() =>
                    setRunViews((prev) => ({ ...prev, [activeTab.targetId]: v }))
                  }
                  title={v === "pretty" ? "Rendered conversation" : "Live terminal"}
                  className={`hit-target inline-flex items-center gap-1 px-1.5 ${
                    activeRunView === v
                      ? "bg-accent text-surface"
                      : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                  }`}
                >
                  {v === "pretty" ? (
                    <Sparkles className="h-2.5 w-2.5" />
                  ) : (
                    <Terminal className="h-2.5 w-2.5" />
                  )}
                  {v === "pretty" ? "Pretty" : "Raw"}
                </button>
              ))}
            </div>
          )}
          {activeRun && (
            <StatusBadge
              status={activeRun.status}
              activity={activeRun.activity}
              hasPendingQuestion={Boolean(activeRun.pending_question_json)}
            />
          )}
          <IconButton
            label="Open in full Runs tab"
            onClick={() => {
              if (activeTab.kind === "run") onPopOutRun(activeTab.targetId);
              else onPopOutPty(activeTab.targetId);
            }}
          >
            <ExternalLink className="h-3 w-3" aria-hidden />
          </IconButton>
          <IconButton label={`${collapsed ? "Expand dock" : "Collapse dock"} (${formatBinding(keysFor("dock.toggle")[0] ?? "")})`} onClick={onToggleCollapsed}>
            {collapsed ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            )}
          </IconButton>
        </div>
      </div>

      {/* Body */}
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab.kind === "run" ? (
            <MiniRunBody
              key={activeTab.targetId}
              runId={activeTab.targetId}
              run={activeRun}
              view={activeRunView}
              onSwitchToRaw={() =>
                setRunViews((prev) => ({ ...prev, [activeTab.targetId]: "raw" }))
              }
              onToast={onToast}
            />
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
