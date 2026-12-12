import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Code2,
  FileText,
  HelpCircle,
  Loader2,
  Pin,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Bell,
  Wrench,
  X,
} from "lucide-react";
import { api, withAuthQuery } from "../api";
import { RunHealthBadge } from "./RunHealthBadge";
import type { PendingQuestion, QuestionHint, RunEventRecord, RunRecord } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { PtyTerminal } from "./PtyTerminal";
import { pinToDock } from "../lib/dockStore";
import { EngineBadge, StatusBadge } from "./StatusBadge";
import { VoiceTextarea } from "./DictationControls";

// Raw protocol chatter that carries no value in the timeline.
const NOISE_EVENT_TYPES = new Set([
  "stream_event",
  "rate_limit_event",
  "tool_progress",
  "system",
  "thinking",
  "step_update",
]);

interface ToolInfo {
  id?: string;
  name: string;
  input: Record<string, unknown>;
  result?: { text: string; isError: boolean };
}

type DisplayItem =
  | { kind: "event"; key: string; ev: RunEventRecord }
  | { kind: "tools"; key: string; tools: ToolInfo[] };

function safeParse(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function resultToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (typeof c === "string") return c;
        if (c && typeof c === "object") {
          const o = c as { text?: unknown; tool_name?: unknown; type?: unknown };
          if (typeof o.text === "string") return o.text;
          if (typeof o.tool_name === "string") return `→ ${o.tool_name}`;
          return JSON.stringify(c);
        }
        return String(c);
      })
      .join("\n");
  }
  if (content == null) return "";
  return JSON.stringify(content, null, 2);
}

function firstLine(s: string, max = 140): string {
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function toolSummary(name: string, input: Record<string, unknown>): string {
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  if (name === "Bash") return str("description") || firstLine(str("command"));
  // Antigravity tools: run_command, read_file, … carry a summary and PascalCase args.
  if (str("toolSummary")) return firstLine(str("toolSummary"));
  const pick =
    str("description") ||
    str("file_path") ||
    str("path") ||
    str("pattern") ||
    str("query") ||
    str("url") ||
    str("command") ||
    str("prompt") ||
    str("CommandLine") ||
    str("Path");
  if (pick) return firstLine(pick);
  const firstStr = Object.values(input).find((v) => typeof v === "string") as
    | string
    | undefined;
  return firstStr ? firstLine(firstStr) : "";
}

type RunView = "pretty" | "raw";
const VIEW_KEY_PREFIX = "wb.runView.";

function loadRunView(runId: string): RunView {
  try {
    return localStorage.getItem(`${VIEW_KEY_PREFIX}${runId}`) === "raw" ? "raw" : "pretty";
  } catch {
    return "pretty";
  }
}

interface RunDetailViewProps {
  runId: string;
  onOpenPty: (cwd: string) => void;
  /** Show a terminal (by session id) in the Terminal sub-tab. */
  onAttachPty?: (sessionId: string) => void;
  onRunUpdated: () => void;
  /** Open a markdown file referenced in this session in the Notes preview. */
  onOpenMarkdownFile?: (target: {
    path: string;
    repoPath: string;
    runId: string;
    runTitle: string;
  }) => void;
}

function isMarkdownHref(href: string): boolean {
  const t = href.trim();
  if (!t) return false;
  const cleaned = t.split("#")[0].split("?")[0].replace(/:L?\d+(?:-L?\d+)?$/i, "");
  if (!cleaned.toLowerCase().endsWith(".md")) return false;
  if (/^https?:\/\//i.test(cleaned)) {
    return /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(blob|raw)\/.+\.md$/i.test(cleaned);
  }
  return true;
}

function extractToolMarkdownPath(input: Record<string, unknown>): string | null {
  for (const key of ["file_path", "path", "Path", "TargetFile"]) {
    const val = input[key];
    if (typeof val === "string" && isMarkdownHref(val)) {
      return val.trim();
    }
  }
  return null;
}

export function RunDetailView({
  runId,
  onOpenPty,
  onAttachPty,
  onRunUpdated,
  onOpenMarkdownFile,
}: RunDetailViewProps) {
  // Pretty (rendered transcript) or Raw (the live terminal); remembered per run.
  const [view, setViewState] = useState<RunView>(() => loadRunView(runId));
  useEffect(() => setViewState(loadRunView(runId)), [runId]);
  const setView = (v: RunView) => {
    setViewState(v);
    try {
      localStorage.setItem(`${VIEW_KEY_PREFIX}${runId}`, v);
    } catch {
      // storage full or disabled: keep the choice for this session only
    }
  };
  const [openingTerm, setOpeningTerm] = useState(false);
  const [termError, setTermError] = useState("");
  const [run, setRun] = useState<RunRecord | null>(null);
  const [loadError, setLoadError] = useState("");
  const [streamWarning, setStreamWarning] = useState("");
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [showRaw, setShowRaw] = useState(false);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const pendingRef = useRef<RunEventRecord[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const fetchRunDetails = useCallback(() => {
    setLoadError("");
    return api
      .getRun(runId)
      .then((r) => {
        setRun(r);
        return r;
      })
      .catch((e) => {
        setLoadError(e instanceof Error ? e.message : "Failed to load run");
        return null;
      });
  }, [runId]);

  useEffect(() => {
    let cancelled = false;
    seenSeqRef.current = new Set();
    pendingRef.current = [];
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    setRun(null);
    setEvents([]);
    setError("");
    setLoadError("");
    setStreamWarning("");

    api
      .getRun(runId)
      .then((r) => {
        if (!cancelled) setRun(r);
      })
      .catch((e) => {
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : "Failed to load run");
        }
      });

    const es = new EventSource(
      withAuthQuery(`/api/runs/${encodeURIComponent(runId)}/stream`)
    );
    es.onopen = () => {
      if (!cancelled) setStreamWarning("");
    };
    es.onerror = () => {
      if (!cancelled) {
        setStreamWarning("Live stream disconnected; retrying...");
      }
    };
    es.onmessage = (msg) => {
      if (!cancelled) setStreamWarning("");
      try {
        const data = JSON.parse(msg.data);
        if (data.kind === "event" && data.event) {
          const ev = data.event as RunEventRecord;
          if (NOISE_EVENT_TYPES.has(ev.event_type)) return;
          if (seenSeqRef.current.has(ev.seq)) return;
          seenSeqRef.current.add(ev.seq);
          pendingRef.current.push(ev);
          // Batch bursts (initial replay / fast streaming) into one render.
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
        } else if (data.kind === "activity") {
          setRun((prev) => (prev ? { ...prev, activity: data.activity ?? null } : prev));
        } else if (data.kind === "status" && data.status) {
          setRun((prev) =>
            prev
              ? {
                  ...prev,
                  status: data.status,
                  pending_question_json: data.pending_question
                    ? JSON.stringify(data.pending_question)
                    : prev.pending_question_json,
                }
              : prev
          );
          api
            .getRun(runId)
            .then((r) => {
              if (!cancelled) setRun(r);
            })
            .catch(() => {
              // ignore transient refresh failure; status event already updated UI
            });
          onRunUpdated();
        }
      } catch {
        // ignore malformed SSE chunk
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

  const pendingQuestion = useMemo<PendingQuestion | null>(() => {
    if (!run?.pending_question_json) return null;
    try {
      return JSON.parse(run.pending_question_json) as PendingQuestion;
    } catch {
      return null;
    }
  }, [run?.pending_question_json]);

  // jev's guess at the likely option; advisory, never auto-answers. Refetched per asked question.
  const [questionHint, setQuestionHint] = useState<QuestionHint | null>(null);
  const hintKey = pendingQuestion ? `${pendingQuestion.question}|${pendingQuestion.current ?? 0}` : null;
  useEffect(() => {
    setQuestionHint(null);
    if (!hintKey || pendingQuestion?.multi_select) return;
    let cancelled = false;
    api
      .getQuestionHint(runId)
      .then((h) => {
        if (!cancelled) setQuestionHint(h);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, hintKey]);

  // Picks toggled on a multi-select question; cleared whenever the asked question changes.
  const [multiPicks, setMultiPicks] = useState<number[]>([]);
  useEffect(() => {
    setMultiPicks([]);
  }, [pendingQuestion?.question, pendingQuestion?.current]);

  const displayItems = useMemo<DisplayItem[]>(() => {
    if (showRaw) {
      return events.map((ev) => ({ kind: "event", key: `e${ev.seq}`, ev }));
    }

    // Pair each tool call with its result.
    const results = new Map<string, { text: string; isError: boolean }>();
    for (const ev of events) {
      if (ev.event_type !== "tool_result") continue;
      const p = safeParse(ev.payload_json);
      const list = Array.isArray(p.results) ? (p.results as Record<string, unknown>[]) : [];
      for (const r of list) {
        const id = typeof r.tool_use_id === "string" ? r.tool_use_id : "";
        if (id) {
          results.set(id, {
            text: resultToText(r.content),
            isError: r.is_error === true,
          });
        }
      }
    }

    const out: DisplayItem[] = [];
    for (const ev of events) {
      if (NOISE_EVENT_TYPES.has(ev.event_type) || ev.event_type === "tool_result") {
        continue;
      }

      if (ev.event_type === "tool_use") {
        const p = safeParse(ev.payload_json);
        const text = typeof p.text === "string" ? p.text : "";
        if (text.trim()) {
          out.push({
            kind: "event",
            key: `e${ev.seq}-t`,
            ev: { ...ev, event_type: "assistant", payload_json: JSON.stringify({ text }) },
          });
        }
        const rawTools = Array.isArray(p.tools) ? (p.tools as Record<string, unknown>[]) : [];
        const tools: ToolInfo[] = rawTools.map((t) => {
          const id = typeof t.id === "string" ? t.id : undefined;
          return {
            id,
            name: typeof t.name === "string" ? t.name : "tool",
            input:
              t.input && typeof t.input === "object"
                ? (t.input as Record<string, unknown>)
                : {},
            result: id ? results.get(id) : undefined,
          };
        });
        const last = out[out.length - 1];
        if (last && last.kind === "tools") {
          last.tools.push(...tools);
        } else {
          out.push({ kind: "tools", key: `tools${ev.seq}`, tools });
        }
        continue;
      }

      if (ev.event_type === "assistant_delta") {
        const last = out[out.length - 1];
        if (
          last &&
          last.kind === "event" &&
          (last.ev.event_type === "assistant_delta" || last.ev.event_type === "assistant")
        ) {
          const prev = safeParse(last.ev.payload_json) as { text?: string };
          const curr = safeParse(ev.payload_json) as { text?: string };
          last.ev = {
            ...last.ev,
            event_type: "assistant",
            payload_json: JSON.stringify({
              ...prev,
              text: `${prev.text || ""}${curr.text || ""}`,
            }),
          };
          continue;
        }
      }

      out.push({ kind: "event", key: `e${ev.seq}`, ev });
    }
    return out;
  }, [events, showRaw]);

  const currentActivity = useMemo(() => {
    for (let i = displayItems.length - 1; i >= 0; i--) {
      const it = displayItems[i];
      if (it.kind === "tools") {
        const pending = [...it.tools].reverse().find((t) => !t.result);
        if (pending) return `${pending.name}: ${toolSummary(pending.name, pending.input)}`;
        return null;
      }
      return null;
    }
    return null;
  }, [displayItems]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [displayItems.length]);

  const handleReply = async (textToSend: string, optionIndices?: number[]) => {
    if ((!textToSend.trim() && !optionIndices?.length) || sendingReply) return;
    setSendingReply(true);
    setError("");
    try {
      const updated = await api.replyRun(runId, textToSend.trim(), optionIndices);
      setRun(updated);
      setReplyText("");
      onRunUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send reply");
    } finally {
      setSendingReply(false);
    }
  };

  const handleCancel = async () => {
    if (
      run?.pty_session_id &&
      (run.status === "interactive" || run.status === "handed_off") &&
      !window.confirm("End this session? Its terminal will be closed.")
    ) {
      return;
    }
    setError("");
    try {
      await api.cancelRun(runId);
      const updated = await api.getRun(runId);
      setRun(updated);
      onRunUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to cancel run");
    }
  };

  if (loadError && !run) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            Failed to load run
          </div>
          <p className="font-mono text-[11px] text-rose-200/80 break-words">
            {loadError}
          </p>
          <button
            onClick={fetchRunDetails}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
          >
            <RefreshCw className="h-3 w-3" /> Retry
          </button>
        </div>
      </div>
    );
  }

  if (!run) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-zinc-500">
        Loading run...
      </div>
    );
  }

  const inTerminal =
    Boolean(run.pty_session_id) &&
    (run.status === "interactive" || run.status === "handed_off");
  const canReply =
    inTerminal ||
    (Boolean(run.provider_session_id) && run.status !== "running" && run.status !== "queued");
  const canOpenTerminal =
    run.status !== "running" &&
    run.status !== "queued" &&
    (Boolean(run.provider_session_id) || run.mode === "interactive");
  const showTerminal = inTerminal && view === "raw";
  const activity = run.activity ?? "";
  const agentWorking =
    run.status === "running" || (inTerminal && activity !== "done" && activity !== "idle" && activity !== "blocked");
  const terminalNeedsYou = inTerminal && activity === "blocked" && !pendingQuestion;

  const handleOpenTerminal = async () => {
    setOpeningTerm(true);
    setTermError("");
    try {
      const updated = await api.openRunTerminal(run.id);
      setRun(updated);
      onRunUpdated();
    } catch (e) {
      setTermError(e instanceof Error ? e.message : "Failed to open terminal");
    } finally {
      setOpeningTerm(false);
    }
  };

  const isTerminal =
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "cancelled";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:gap-3 border-b border-zinc-800 px-3 sm:px-5 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <EngineBadge engine={run.engine} />
            <StatusBadge status={run.status} activity={run.activity} hasPendingQuestion={Boolean(run.pending_question_json)} />
            <RunHealthBadge run={run} />
            {run.issue_number && (
              <span className="font-mono text-xs text-zinc-400">
                {run.github_repo}#{run.issue_number}
              </span>
            )}
          </div>
          <h2 className="mt-1 truncate text-sm font-semibold text-zinc-100">
            {run.title}
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
            <span className="max-w-full break-all md:truncate">{run.repo_path}</span>
            {run.provider_session_id && (
              <span>session: {run.provider_session_id.slice(0, 12)}…</span>
            )}
          </div>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 md:w-auto">
          {inTerminal && (
            <div
              className="inline-flex overflow-hidden rounded-lg border border-zinc-700 text-xs"
              role="radiogroup"
              aria-label="Run view"
            >
              {(["pretty", "raw"] as RunView[]).map((v) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  title={v === "pretty" ? "Rendered conversation" : "The live terminal session"}
                  className={`inline-flex min-h-10 items-center gap-1.5 md:min-h-0 px-2.5 py-1.5 ${view === v ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"}`}
                >
                  {v === "pretty" ? <Sparkles className="h-3.5 w-3.5" /> : <TerminalIcon className="h-3.5 w-3.5" />}
                  {v === "pretty" ? "Pretty" : "Raw"}
                </button>
              ))}
            </div>
          )}
          {!showTerminal && (
            <button
              onClick={() => setShowRaw((v) => !v)}
              title="Show the stored events as JSON"
              className={`inline-flex items-center gap-1.5 rounded-lg border min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs ${
                showRaw
                  ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                  : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
              }`}
            >
              <Code2 className="h-3.5 w-3.5" /> JSON
            </button>
          )}
          {inTerminal ? (
            <>
              {onAttachPty && (
                <button
                  onClick={() => onAttachPty(run.pty_session_id!)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                  title="Show in the Terminal tab"
                >
                  <TerminalIcon className="h-3.5 w-3.5" /> Terminal tab
                </button>
              )}
            </>
          ) : (
            canOpenTerminal && (
              <button
                disabled={openingTerm}
                onClick={handleOpenTerminal}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
                title={
                  run.provider_session_id
                    ? `Continue this ${run.engine} session interactively (resume ${run.provider_session_id.slice(0, 8)})`
                    : "Start this run in a terminal"
                }
              >
                <TerminalIcon className="h-3.5 w-3.5" />{" "}
                {openingTerm ? "Opening…" : run.provider_session_id ? "Continue in terminal" : "Open in terminal"}
              </button>
            )
          )}
          <button
            onClick={() =>
              pinToDock({
                kind: "run",
                targetId: run.id,
                title: run.title || `Run ${run.id.slice(0, 8)}`,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100"
            title="Pin this run to the persistent bottom dock"
          >
            <Pin className="h-3.5 w-3.5" /> Dock
          </button>
          <button
            onClick={() => onOpenPty(run.repo_path)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-700"
            title="Open a plain shell in this run's folder"
          >
            Shell here
          </button>
          {(run.status === "running" || run.status === "queued" || inTerminal) && (
            <button
              onClick={handleCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/15 min-h-10 md:min-h-0 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
            >
              <Square className="h-3.5 w-3.5" /> {inTerminal ? "End session" : "Stop"}
            </button>
          )}
        </div>
      </div>

      {termError && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-[11px] text-rose-300">
          {termError}
        </div>
      )}

      {showTerminal && (
        <div className="flex-1 min-h-0 bg-zinc-950 p-2">
          <PtyTerminal key={run.pty_session_id!} sessionId={run.pty_session_id!} />
        </div>
      )}

      {streamWarning && !isTerminal && !showTerminal && (
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-[11px] text-amber-300">
          {streamWarning}
        </div>
      )}

      {/* Pending Question Card */}
      {pendingQuestion && !showTerminal && (run.status === "waiting_for_input" || inTerminal) && (() => {
        const hasOptionDescriptions = pendingQuestion.options.some((o) => Boolean(o.description?.trim()));
        return (
        <div className="mx-3 sm:mx-5 mt-3 sm:mt-4 max-h-[45vh] shrink-0 overflow-y-auto rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 sm:p-4">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                Agent Waiting for Input ({pendingQuestion.source})
              </div>
              {(pendingQuestion.questions?.length ?? 0) > 1 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {pendingQuestion.questions!.map((q, i) => {
                    const cur = pendingQuestion.current ?? 0;
                    return (
                      <span
                        key={i}
                        title={q.question}
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          i === cur
                            ? "bg-amber-400/25 text-amber-100"
                            : i < cur
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-zinc-800/80 text-zinc-400"
                        }`}
                      >
                        {i < cur ? "✓ " : ""}
                        {q.header || `Q${i + 1}`}
                      </span>
                    );
                  })}
                  <span className="px-1 py-0.5 text-[10px] text-amber-300/80">
                    {(pendingQuestion.current ?? 0) + 1} of {pendingQuestion.questions!.length}
                  </span>
                </div>
              )}
              <p className="mt-1 text-sm text-zinc-100">{pendingQuestion.question}</p>
              {pendingQuestion.multi_select && inTerminal && (
                <p className="mt-0.5 text-[11px] text-amber-300/80">Pick one or more, then Next.</p>
              )}
              {pendingQuestion.options.length > 0 && (
                <div className={`mt-3 ${hasOptionDescriptions ? "flex flex-col gap-2" : "flex flex-wrap gap-2"}`}>
                  {pendingQuestion.options.map((opt, idx) => {
                    const multi = pendingQuestion.multi_select && inTerminal;
                    const picked = multi && multiPicks.includes(idx);
                    const desc = opt.description?.trim();
                    return (
                      <button
                        key={`${idx}-${opt.label}`}
                        disabled={sendingReply}
                        onClick={() =>
                          multi
                            ? setMultiPicks((p) => (p.includes(idx) ? p.filter((i) => i !== idx) : [...p, idx]))
                            : handleReply(opt.label, inTerminal ? [idx] : undefined)
                        }
                        className={`rounded-lg border text-xs transition-colors disabled:opacity-50 ${
                          hasOptionDescriptions ? "w-full px-3 py-2 text-left" : "px-3 py-1.5 font-medium"
                        } ${
                          picked
                            ? "border-amber-300 bg-amber-500/30 text-amber-50"
                            : "border-amber-400/30 bg-zinc-900/90 text-amber-200 hover:bg-amber-500/20"
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                          <span>
                            {picked ? "✓ " : ""}
                            {opt.label}
                          </span>
                          {questionHint?.likely_option === opt.label && questionHint.confidence >= 0.6 && (
                            <span
                              className="rounded-full border border-indigo-400/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-normal text-indigo-200"
                              title={`jev ${questionHint.confidence.toFixed(2)}`}
                            >
                              likely · {Math.round(questionHint.confidence * 100)}%
                            </span>
                          )}
                        </div>
                        {desc && (
                          <p
                            className={`mt-0.5 text-[11px] leading-snug font-normal ${
                              picked ? "text-amber-100/80" : "text-zinc-400"
                            }`}
                          >
                            {desc}
                          </p>
                        )}
                      </button>
                    );
                  })}
                  {pendingQuestion.multi_select && inTerminal && (
                    <button
                      disabled={sendingReply || multiPicks.length === 0}
                      onClick={() =>
                        handleReply(
                          multiPicks.map((i) => pendingQuestion.options[i]?.label ?? "").join(", "),
                          [...multiPicks].sort((a, b) => a - b)
                        )
                      }
                      className={`${hasOptionDescriptions ? "self-start" : ""} rounded-lg border border-amber-300/60 bg-amber-500/25 px-3 py-1.5 text-xs font-semibold text-amber-50 hover:bg-amber-500/35 disabled:opacity-40`}
                    >
                      Next
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Event Timeline */}
      <div className={`${showTerminal ? "hidden" : "flex-1"} min-w-0 space-y-3 overflow-y-auto p-3 sm:p-5`}>
        {displayItems.map((item) =>
          item.kind === "tools" ? (
            <ToolGroup
              key={item.key}
              tools={item.tools}
              onOpenMarkdownPath={
                onOpenMarkdownFile
                  ? (path) =>
                      onOpenMarkdownFile({
                        path,
                        repoPath: run.repo_path,
                        runId: run.id,
                        runTitle: run.title,
                      })
                  : undefined
              }
            />
          ) : (
            <EventRow
              key={item.key}
              event={item.ev}
              showRaw={showRaw}
              onOpenMarkdownPath={
                onOpenMarkdownFile
                  ? (path) =>
                      onOpenMarkdownFile({
                        path,
                        repoPath: run.repo_path,
                        runId: run.id,
                        runTitle: run.title,
                      })
                  : undefined
              }
            />
          )
        )}
        {agentWorking && !showRaw && (
          <div className="flex items-center gap-2 px-1 text-xs text-emerald-300">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span className="truncate">
              {currentActivity ? `Running ${currentActivity}` : "Working…"}
            </span>
          </div>
        )}
        {terminalNeedsYou && !showRaw && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">The terminal is waiting for you (a permission prompt or menu).</span>
            <button
              onClick={() => setView("raw")}
              className="rounded border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 font-medium hover:bg-amber-500/30"
            >
              Open Raw
            </button>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Follow-up / Resume Reply Bar */}
      <div className={`${showTerminal ? "hidden" : ""} border-t border-zinc-800 bg-zinc-950/60 p-3 sm:p-3.5`}>
        {error && (
          <div className="mb-2 text-xs text-rose-400">{error}</div>
        )}
        <div className="flex items-end gap-2">
          <VoiceTextarea
            value={replyText}
            onValueChange={setReplyText}
            rows={1}
            autoGrow
            maxAutoGrowHeight={140}
            wrapperClassName="min-w-0 flex-1"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleReply(replyText);
              }
            }}
            disabled={!canReply || sendingReply}
            placeholder={
              inTerminal
                ? "Message the agent (typed into its terminal)…"
                : canReply
                ? "Send a message to resume this session in a terminal…"
                : run.status === "running"
                  ? "Waiting for current turn to finish..."
                  : "Session has no resumable session ID yet"
            }
            className="min-h-11 w-full resize-none rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-sm leading-5 text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500 disabled:opacity-50"
          />
          <button
            disabled={!canReply || !replyText.trim() || sendingReply}
            onClick={() => handleReply(replyText)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 sm:px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sendingReply ? "Sending..." : inTerminal ? "Send" : "Resume"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ToolGroup({
  tools,
  onOpenMarkdownPath,
}: {
  tools: ToolInfo[];
  onOpenMarkdownPath?: (path: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div className="flex items-center gap-1.5 border-b border-zinc-800/70 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
        <Wrench className="h-3 w-3" />
        {tools.length} step{tools.length === 1 ? "" : "s"}
      </div>
      <div className="divide-y divide-zinc-800/50">
        {tools.map((t, i) => (
          <ToolRow key={t.id || i} tool={t} onOpenMarkdownPath={onOpenMarkdownPath} />
        ))}
      </div>
    </div>
  );
}

function ToolRow({
  tool,
  onOpenMarkdownPath,
}: {
  tool: ToolInfo;
  onOpenMarkdownPath?: (path: string) => void;
}) {
  const summary = toolSummary(tool.name, tool.input);
  const mdPath = onOpenMarkdownPath ? extractToolMarkdownPath(tool.input) : null;
  const rawCommand = tool.input.command ?? tool.input.CommandLine;
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const output = tool.result?.text ?? "";
  const trimmed = output.length > 6000 ? `${output.slice(0, 6000)}\n… (${output.length - 6000} more chars)` : output;

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-xs hover:bg-zinc-900/60 [&::-webkit-details-marker]:hidden">
        {!tool.result ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
        ) : tool.result.isError ? (
          <X className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}
        <span className="shrink-0 rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
          {tool.name.replace(/^mcp__/, "")}
        </span>
        <span className="min-w-0 flex-1 truncate text-zinc-300">{summary}</span>
        {mdPath && onOpenMarkdownPath && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenMarkdownPath(mdPath);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/25 hover:text-indigo-200"
            title="Open in Markdown Preview"
          >
            <FileText className="h-3 w-3" />
            Preview
          </button>
        )}
      </summary>
      <div className="space-y-2 bg-zinc-950 px-3 pb-3 pt-1">
        {command ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-[11px] text-zinc-300">
            $ {command}
          </pre>
        ) : (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-[11px] text-zinc-400">
            {JSON.stringify(tool.input, null, 2)}
          </pre>
        )}
        {tool.result && (
          <pre
            className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border p-2 font-mono text-[11px] ${
              tool.result.isError
                ? "border-rose-500/30 bg-rose-500/5 text-rose-200"
                : "border-zinc-800 bg-zinc-900/40 text-zinc-400"
            }`}
          >
            {trimmed || "(no output)"}
          </pre>
        )}
      </div>
    </details>
  );
}

function EventRow({
  event,
  showRaw,
  onOpenMarkdownPath,
}: {
  event: RunEventRecord;
  showRaw: boolean;
  onOpenMarkdownPath?: (path: string) => void;
}) {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(event.payload_json);
  } catch {
    payload = { text: event.payload_json };
  }

  if (showRaw && event.raw_json) {
    return (
      <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-400">
        {event.raw_json}
      </pre>
    );
  }

  switch (event.event_type) {
    case "user_prompt":
    case "user_reply": {
      const raw = String(payload.prompt || payload.text || "");
      if (raw.includes("<task-notification>")) return <TaskNotificationRow text={raw} />;
      return (
        <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
            {event.event_type === "user_prompt" ? "Prompt" : "Your Reply"}
          </div>
          <div className="mt-1 whitespace-pre-wrap font-mono text-xs text-zinc-100">
            {raw}
          </div>
        </div>
      );
    }
    case "assistant":
    case "assistant_delta": {
      const text = String(payload.text || "");
      if (!text.trim()) return null;
      return (
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/70 px-4 py-3">
          <MarkdownContent
            content={text}
            onLinkClick={
              onOpenMarkdownPath
                ? (href) => {
                    if (isMarkdownHref(href)) {
                      onOpenMarkdownPath(href);
                      return true;
                    }
                    return false;
                  }
                : undefined
            }
            onMarkdownPathClick={onOpenMarkdownPath}
          />
        </div>
      );
    }
    case "question": {
      type Opt = { label?: string; description?: string };
      type Q = { question?: string; header?: string | null; options?: Opt[]; multi_select?: boolean };
      const list: Q[] =
        Array.isArray(payload.questions) && payload.questions.length > 0
          ? (payload.questions as Q[])
          : [
              {
                question: String(payload.question || "Agent is waiting for input"),
                options: Array.isArray(payload.options) ? (payload.options as Opt[]) : [],
              },
            ];
      return (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
            <HelpCircle className="h-3.5 w-3.5" />
            {list.length > 1 ? `${list.length} Questions` : "Question"}
            {payload.step_type ? ` (${String(payload.step_type)})` : ""}
          </div>
          <div className="mt-1 space-y-2.5">
            {list.map((q, qi) => (
              <div key={qi}>
                {list.length > 1 && (
                  <div className="text-[10px] font-medium text-amber-300/80">
                    {qi + 1}. {q.header || "Question"}
                    {q.multi_select ? " · multi-select" : ""}
                  </div>
                )}
                <div className="text-xs text-zinc-100">{q.question || "Agent is waiting for input"}</div>
                {(q.options?.length ?? 0) > 0 && (() => {
                  const hasDescriptions = q.options!.some((o) => Boolean(o.description?.trim()));
                  return hasDescriptions ? (
                    <div className="mt-2 space-y-1.5">
                      {q.options!.map((opt, idx) => {
                        const desc = opt.description?.trim();
                        return (
                          <div
                            key={idx}
                            className="rounded-md border border-amber-500/25 bg-zinc-900/80 px-2.5 py-1.5"
                          >
                            <div className="text-[11px] font-medium text-amber-200">
                              {opt.label || "Option"}
                            </div>
                            {desc && (
                              <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                                {desc}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {q.options!.map((opt, idx) => (
                        <span
                          key={idx}
                          className="rounded border border-amber-500/30 bg-zinc-900 px-2 py-0.5 text-[11px] text-amber-200"
                        >
                          {opt.label || "Option"}
                        </span>
                      ))}
                    </div>
                  );
                })()}
              </div>
            ))}
          </div>
        </div>
      );
    }
    case "tool_use": {
      const tools = Array.isArray(payload.tools) ? payload.tools : [];
      return (
        <details className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
          <summary className="flex cursor-pointer items-center gap-2 text-xs font-medium text-zinc-300">
            <Wrench className="h-3.5 w-3.5 text-sky-400" />
            Tool call:{" "}
            <span className="font-mono text-sky-300">
              {tools.map((t: { name?: string }) => t.name || "tool").join(", ")}
            </span>
          </summary>
          <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    }
    case "tool_result":
      return (
        <details className="rounded-lg border border-zinc-800/60 bg-zinc-950/40 px-3 py-1.5">
          <summary className="cursor-pointer font-mono text-[11px] text-zinc-500">
            Tool result
          </summary>
          <pre className="mt-1.5 max-h-48 overflow-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    case "result":
      return (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            payload.is_error
              ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/25 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <div className="flex items-center justify-between font-medium">
            <span>{payload.is_error ? "Run Failed" : "Turn Complete"}</span>
            <span className="font-mono text-[11px] opacity-80">
              {payload.duration_ms ? `${payload.duration_ms}ms` : ""}
              {payload.duration_seconds
                ? `${Number(payload.duration_seconds).toFixed(1)}s`
                : ""}
              {payload.total_cost_usd
                ? ` · $${Number(payload.total_cost_usd).toFixed(4)}`
                : ""}
            </span>
          </div>
        </div>
      );
    case "stderr":
    case "error":
      return (
        <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 font-mono text-[11px] text-rose-300">
          {String(payload.message || payload.text || JSON.stringify(payload))}
        </div>
      );
    case "terminal_started":
    case "terminal_resumed":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-[10px] text-zinc-500">
          <TerminalIcon className="h-3 w-3" />
          {event.event_type === "terminal_started" ? "started in terminal" : "resumed in terminal"}
          {payload.terminal ? ` ${String(payload.terminal)}` : ""}
        </div>
      );
    case "auto_ended":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-[10px] text-zinc-500">
          <TerminalIcon className="h-3 w-3" />
          {String(payload.text || "session ended")}
        </div>
      );
    case "init": {
      const model = payload.model ? String(payload.model) : "";
      const cwd = payload.cwd ? String(payload.cwd) : "";
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 font-mono text-[10px] text-zinc-500">
          <span>session started</span>
          {model && <span>{model}</span>}
          {cwd && <span className="truncate">{cwd}</span>}
        </div>
      );
    }
    case "thinking":
    case "system":
    case "stream_event":
    case "rate_limit_event":
    case "tool_progress":
      return null;
    default:
      return (
        <details className="rounded border border-zinc-800/50 px-2.5 py-1">
          <summary className="cursor-pointer font-mono text-[11px] text-zinc-500">
            {event.event_type}
          </summary>
          <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
  }
}

// ---- Task notifications (`<task-notification>` blocks injected as user turns) ----

type TaskNotification = { fields: Record<string, string>; events: string[] };

function parseTaskNotifications(text: string): { items: TaskNotification[]; rest: string } {
  const items: TaskNotification[] = [];
  const rest = text
    .replace(/<task-notification>([\s\S]*?)<\/task-notification>/g, (_, body: string) => {
      const events = [...body.matchAll(/<event>([\s\S]*?)<\/event>/g)].map((m) => m[1].trim());
      const fields: Record<string, string> = {};
      for (const m of body.replace(/<event>[\s\S]*?<\/event>/g, "").matchAll(/<([\w-]+)>([\s\S]*?)<\/\1>/g)) {
        fields[m[1]] = m[2].trim();
      }
      items.push({ fields, events });
      return "";
    })
    .trim();
  return { items, rest };
}

const LEVEL_STYLES: Record<string, string> = {
  ERROR: "bg-rose-500/15 text-rose-300",
  FATAL: "bg-rose-500/15 text-rose-300",
  WARN: "bg-amber-500/15 text-amber-300",
  WARNING: "bg-amber-500/15 text-amber-300",
  INFO: "bg-sky-500/15 text-sky-300",
  DEBUG: "bg-zinc-700/40 text-zinc-400",
};

/** Monitor lines look like `2026-12-10 13:12:42\tERROR\t233\tmessage`; anything else stays plain. */
function NotificationEvent({ line }: { line: string }) {
  const parts = line.split("\t");
  const levelIdx = parts.findIndex((p) => LEVEL_STYLES[p.trim().toUpperCase()]);
  if (parts.length < 2 || levelIdx < 0) {
    return <div className="whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-300">{line}</div>;
  }
  const level = parts[levelIdx].trim().toUpperCase();
  const before = parts.slice(0, levelIdx).join(" ");
  const after = parts.slice(levelIdx + 1);
  const code = after.length > 1 && /^\d+$/.test(after[0].trim()) ? after.shift()!.trim() : "";
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px]">
      {before && <span className="font-mono text-zinc-500">{before}</span>}
      <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${LEVEL_STYLES[level]}`}>{level}</span>
      {code && <span className="font-mono text-zinc-500">#{code}</span>}
      <span className="min-w-0 break-words text-zinc-200">{after.join(" ")}</span>
    </div>
  );
}

function TaskNotificationRow({ text }: { text: string }) {
  const { items, rest } = parseTaskNotifications(text);
  return (
    <div className="space-y-2">
      {items.map(({ fields, events }, i) => {
        const { summary, status, "task-id": taskId, ...other } = fields;
        const hasError = events.some((e) => /\t(ERROR|FATAL)\t/i.test(e)) || /fail|error|killed/i.test(status ?? "");
        return (
          <div
            key={i}
            className={`rounded-lg border px-3.5 py-2.5 ${
              hasError ? "border-rose-500/30 bg-rose-500/5" : "border-violet-500/25 bg-violet-500/5"
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-semibold uppercase tracking-wider text-violet-300">
              <Bell className="h-3.5 w-3.5" />
              Task notification
              {status && (
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono normal-case tracking-normal text-zinc-300">
                  {status}
                </span>
              )}
              {taskId && (
                <span className="ml-auto font-mono font-normal normal-case tracking-normal text-zinc-500">{taskId}</span>
              )}
            </div>
            {summary && <div className="mt-1 text-xs text-zinc-100">{summary}</div>}
            {events.length > 0 && (
              <div className="mt-2 space-y-1 rounded border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5">
                {events.map((e, j) => (
                  <NotificationEvent key={j} line={e} />
                ))}
              </div>
            )}
            {Object.entries(other).map(([k, v]) => (
              <details key={k} className="mt-1.5">
                <summary className="cursor-pointer font-mono text-[10px] text-zinc-500">{k}</summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-400">
                  {v}
                </pre>
              </details>
            ))}
          </div>
        );
      })}
      {rest && (
        <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">Your Reply</div>
          <div className="mt-1 whitespace-pre-wrap font-mono text-xs text-zinc-100">{rest}</div>
        </div>
      )}
    </div>
  );
}
