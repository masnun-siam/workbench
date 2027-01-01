// @ui-tokens
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowRightLeft,
  Code2,
  Loader2,
  MoreHorizontal,
  Link2,
  PanelBottom,
  Pin,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";
import { api, ApiError, withAuthQuery } from "../api";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { useFollowBottom } from "../lib/useFollowBottom";
import { useMediaQuery } from "../lib/useMediaQuery";
import { DetailNotFound } from "./ui/ListDetail";
import { ErrorState } from "./ui/ListState";
import { Menu } from "./ui/Menu";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Tooltip } from "./ui/Tooltip";
import { RunHealthBadge } from "./RunHealthBadge";
import type { PendingQuestion, QuestionHint, RunEventRecord, RunRecord, SkillSummary } from "../types";
import { PtyTerminal } from "./PtyTerminal";
import { ContinueWithEngineModal } from "./ContinueWithEngineModal";
import { openRun } from "../lib/agentLaunch";
import { pinToDock } from "../lib/dockStore";
import { attachProxyConfirm } from "./CoordinatorProxyPanel";
import { canHaveProxy, proxyCardNote, runProxyKey, RunProxyDialog, useRunProxy } from "./RunProxyDialog";
import { EngineBadge, StatusBadge } from "./StatusBadge";
import { HostBadge } from "./HostBadge";
import { ModelEffortChip } from "./ModelEffortChip";
import { SkillPromptInput, composeSkillPrompt } from "./SkillPromptInput";
import { mentionedFiles, mentionsFrontdoor } from "../lib/mentions";
import { isPermission, permissionDetail } from "../lib/pendingQuestion";
import { loadEngine, loadModel } from "./FrontdoorModel";
import {
  buildDisplayItems,
  EventRow,
  getCurrentActivity,
  NOISE_EVENT_TYPES,
  sortEventsBySeq,
  ToolGroup,
} from "./RunTranscript";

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
  /** Optional external pinned state from the runs list so shortcuts stay in sync. */
  pinned?: number;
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
  /** Leave a run that does not exist (stale URL id): back to the list. */
  onBackToList?: () => void;
}

export function RunDetailView({
  runId,
  pinned: pinnedProp,
  onOpenPty,
  onAttachPty,
  onRunUpdated,
  onOpenMarkdownFile,
  onBackToList,
}: RunDetailViewProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const wide = useMediaQuery("(min-width: 1024px)");
  // The id the current load belongs to: a late answer for the previous run is dropped.
  const runIdRef = useRef(runId);
  runIdRef.current = runId;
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
  const [togglingPin, setTogglingPin] = useState(false);
  const [termError, setTermError] = useState("");
  const [showContinueModal, setShowContinueModal] = useState(false);
  const [showDecisions, setShowDecisions] = useState(false);
  const [run, setRun] = useState<RunRecord | null>(null);
  const queryClient = useQueryClient();
  const { data: proxy } = useRunProxy(runId, {
    enabled: run?.id === runId && canHaveProxy(run),
    live: run?.status === "interactive" || run?.status === "handed_off",
  });
  useEffect(() => {
    if (pinnedProp === undefined) return;
    setRun((prev) => (prev && prev.id === runId && prev.pinned !== pinnedProp ? { ...prev, pinned: pinnedProp } : prev));
  }, [pinnedProp, runId]);
  const [loadError, setLoadError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [streamWarning, setStreamWarning] = useState("");
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [showRaw, setShowRaw] = useState(false);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const pendingRef = useRef<RunEventRecord[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replySkill, setReplySkill] = useState<SkillSummary | null>(null);
  const composedReply = composeSkillPrompt(replySkill, replyText);
  const toFrontdoor = mentionsFrontdoor(composedReply);
  const mentionScope = useMemo(() => ({ runId }), [runId]);
  const [sendingReply, setSendingReply] = useState(false);
  const [error, setError] = useState("");
  const [behind, setBehind] = useState(false);
  const { scrollRef, followRef, scrollToBottom } = useFollowBottom(() => setBehind(false));

  const fetchRunDetails = useCallback(() => {
    setLoadError("");
    setNotFound(false);
    return api
      .getRun(runId)
      .then((r) => {
        if (runIdRef.current !== runId) return null;
        setRun(r);
        return r;
      })
      .catch((e) => {
        if (runIdRef.current !== runId) return null;
        if (e instanceof ApiError && e.status === 404) setNotFound(true);
        else setLoadError(e instanceof Error ? e.message : "Failed to load run");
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
    setNotFound(false);
    setStreamWarning("");
    followRef.current = true;
    setBehind(false);

    api
      .getRun(runId)
      .then((r) => {
        if (!cancelled) setRun(r);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setNotFound(true);
        else setLoadError(e instanceof Error ? e.message : "Failed to load run");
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
              setEvents((prev) => sortEventsBySeq([...prev, ...batch]));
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

  // Picks toggled on a multi-select question and free-text "Other" input; cleared whenever the asked question changes.
  const [multiPicks, setMultiPicks] = useState<number[]>([]);
  const [customAnswerText, setCustomAnswerText] = useState("");
  useEffect(() => {
    setMultiPicks([]);
    setCustomAnswerText("");
  }, [pendingQuestion?.question, pendingQuestion?.current]);

  const displayItems = useMemo(
    () => buildDisplayItems(events, showRaw),
    [events, showRaw]
  );

  const currentActivity = useMemo(
    () => getCurrentActivity(displayItems),
    [displayItems]
  );

  // New output while the reader is scrolled up: offer "Jump to latest".
  useEffect(() => {
    if (!followRef.current) setBehind(true);
  }, [displayItems]);

  const handleReply = async (textToSend: string, optionIndices?: number[], customAnswer?: boolean) => {
    if ((!textToSend.trim() && !optionIndices?.length) || sendingReply) return;
    // @frontdoor goes to the front door, never to the agent (and works while the agent is busy).
    if (!optionIndices?.length && !customAnswer && mentionsFrontdoor(textToSend)) {
      setSendingReply(true);
      setError("");
      try {
        await api.frontdoorMention({
          message: textToSend.trim(),
          run_id: runId,
          files: mentionedFiles(textToSend),
          engine: loadEngine(),
          model: loadModel(),
        });
        if (runIdRef.current !== runId) return;
        setReplyText("");
        setReplySkill(null);
      } catch (e) {
        if (runIdRef.current === runId) setError(e instanceof Error ? e.message : "Failed to reach frontdoor");
      } finally {
        setSendingReply(false);
      }
      return;
    }
    if (!canReply) return;
    setSendingReply(true);
    setError("");
    try {
      const updated = customAnswer
        ? await api.replyRun(runId, textToSend.trim(), optionIndices, true)
        : await api.replyRun(runId, textToSend.trim(), optionIndices);
      if (runIdRef.current !== runId) return;
      setRun(updated);
      setReplyText("");
      setReplySkill(null);
      setCustomAnswerText("");
      onRunUpdated();
    } catch (e) {
      if (runIdRef.current === runId) setError(e instanceof Error ? e.message : "Failed to send reply");
    } finally {
      setSendingReply(false);
    }
  };

  const handleCancel = async () => {
    const inSession =
      Boolean(run?.pty_session_id) && (run?.status === "interactive" || run?.status === "handed_off");
    setError("");
    await confirm({
      title: inSession ? "End this session" : "Stop this run",
      target: run?.title,
      body: inSession ? "Its terminal will be closed." : "The run is cancelled and cannot be resumed from here.",
      confirmLabel: inSession ? "End session" : "Stop run",
      danger: true,
      onConfirm: async () => {
        await api.cancelRun(runId);
        const updated = await api.getRun(runId);
        if (runIdRef.current !== runId) return;
        setRun(updated);
        onRunUpdated();
      },
    });
  };

  if (notFound) {
    return <DetailNotFound what="Run" id={runId} onBack={onBackToList ?? (() => {})} />;
  }

  if (loadError && !run) {
    return <ErrorState message={`Could not load this run. ${loadError}`} onRetry={() => void fetchRunDetails()} />;
  }

  if (!run) {
    return (
      <div role="status" className="flex h-full items-center justify-center text-caption text-fg-muted">
        Loading run…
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
      if (runIdRef.current !== runId) return;
      setRun(updated);
      onRunUpdated();
    } catch (e) {
      if (runIdRef.current === runId) setTermError(e instanceof Error ? e.message : "Failed to open terminal");
    } finally {
      setOpeningTerm(false);
    }
  };

  const isTerminal =
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "cancelled";

  const canStop = run.status === "running" || run.status === "queued" || inTerminal;
  const isPinned = Boolean(run.pinned);
  const handleTogglePin = async () => {
    if (togglingPin) return;
    const nextPinned = !isPinned;
    setTogglingPin(true);
    try {
      const updated = await api.updateRun(run.id, { pinned: nextPinned });
      setRun(updated);
      onRunUpdated();
      if (!nextPinned) {
        toast.undo({
          message: `Unpinned ${run.title || "run"}`,
          onUndo: async () => {
            const restored = await api.updateRun(run.id, { pinned: true });
            setRun(restored);
            onRunUpdated();
          },
        });
      }
    } catch (e) {
      toast.error(`Could not ${nextPinned ? "pin" : "unpin"} run: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTogglingPin(false);
    }
  };
  const actionBtn =
   "control inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-caption";
  interface HeaderAction {
    label: string;
    title: string;
    icon: React.ReactNode;
    onSelect: () => void;
    pressed?: boolean;
    tone?: "accent" | "warning";
    /** Coloured like a pressed toggle, for a button that only opens something. */
    highlight?: "accent" | "warning";
    disabled?: boolean;
  }
  const actions: HeaderAction[] = [
    {
      label: isPinned ? "Pinned" : "Pin",
      title: isPinned
        ? "Unpin this run (pinned runs stay in Active and skip auto-end cleanup)"
        : "Pin this run to keep it at the top of Active and skip auto-end cleanup",
      icon: <Pin className={`h-3.5 w-3.5 ${isPinned ? "fill-current" : ""}`} aria-hidden />,
      pressed: isPinned,
      tone: "warning",
      disabled: togglingPin,
      onSelect: () => void handleTogglePin(),
    },
  ];
  if (!showTerminal) {
    actions.push({
      label: "JSON",
      title: "Show the stored events as JSON",
      icon: <Code2 className="h-3.5 w-3.5" aria-hidden />,
      pressed: showRaw,
      onSelect: () => setShowRaw((v) => !v),
    });
  }
  if (inTerminal) {
    if (onAttachPty) {
      actions.push({
        label: "Terminal tab",
        title: "Show in the Terminal tab",
        icon: <TerminalIcon className="h-3.5 w-3.5" aria-hidden />,
        onSelect: () => onAttachPty(run.pty_session_id!),
      });
    }
  } else if (canOpenTerminal) {
    actions.push({
      label: openingTerm ? "Opening…" : run.provider_session_id ? "Continue in terminal" : "Open in terminal",
      title: run.provider_session_id
        ? `Continue this ${run.engine} session interactively (resume ${run.provider_session_id.slice(0, 8)})`
        : "Start this run in a terminal",
      icon: <TerminalIcon className="h-3.5 w-3.5" aria-hidden />,
      disabled: openingTerm,
      onSelect: handleOpenTerminal,
    });
  }
  if (run.status !== "queued") {
    actions.push({
      label: "Switch engine",
      title: "Start a new run on another engine with this run's prompt and full conversation",
      icon: <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden />,
      onSelect: () => setShowContinueModal(true),
    });
  }
  actions.push(
    {
      label: "Dock",
      title: "Open this run in the persistent bottom dock",
      icon: <PanelBottom className="h-3.5 w-3.5" aria-hidden />,
      onSelect: () => pinToDock({ kind: "run", targetId: run.id, title: run.title || `Run ${run.id.slice(0, 8)}` }),
    },
    {
      label: "Open shell",
      title: "Open a plain shell in this run's folder",
      icon: <TerminalIcon className="h-3.5 w-3.5" aria-hidden />,
      onSelect: () => onOpenPty(run.repo_path),
    },
  );
  const live = inTerminal || run.status === "queued" || run.status === "running";
  const lastProxy = proxy?.attachments[0];
  if (canHaveProxy(run) && proxy && live && !proxy.active) {
    actions.push({
      label: lastProxy?.status === "lost" ? "Re-attach proxy" : "Attach proxy",
      title: proxy.eligible
        ? "Start a background proxy owner that answers this run's questions and permission prompts for you"
        : (proxy.ineligible_reason ?? "A proxy cannot be attached now"),
      icon: <Link2 className="h-3.5 w-3.5" aria-hidden />,
      disabled: !proxy.eligible,
      onSelect: () =>
        void confirm(
          attachProxyConfirm(run.title, proxy.kind, async () => {
            await api.attachRunProxy(run.id);
            await queryClient.invalidateQueries({ queryKey: runProxyKey(run.id) });
          }),
        ),
    });
  }
  if (canHaveProxy(run) && proxy && lastProxy) {
    const lost = !proxy.active && lastProxy.status === "lost";
    actions.push({
      label: `${lost ? "Proxy lost · " : ""}Decisions (${proxy.decisions.length})`,
      title: "See what the proxy owner decided, or detach it",
      icon: <ShieldCheck className="h-3.5 w-3.5" aria-hidden />,
      highlight: lost ? "warning" : proxy.active ? "accent" : undefined,
      onSelect: () => setShowDecisions(true),
    });
  }
  const cardNote = proxyCardNote(proxy);
  const menuItems = [
    ...(inTerminal
      ? [
          {
            label: view === "raw" ? "Show conversation" : "Show terminal",
            icon: view === "raw" ? <Sparkles className="h-4 w-4" aria-hidden /> : <TerminalIcon className="h-4 w-4" aria-hidden />,
            onSelect: () => setView(view === "raw" ? "pretty" : "raw"),
          },
        ]
      : []),
    ...actions.map((a) => ({ label: a.label, icon: a.icon, onSelect: a.onSelect, disabled: a.disabled })),
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header: one compact row below 1024px, secondary actions in "More" */}
      <div className="sticky top-0 z-10 shrink-0 border-b border-line bg-surface px-3 py-2 sm:px-5 sm:py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <EngineBadge engine={run.engine} />
              <ModelEffortChip model={run.model} effort={run.effort} />
              <StatusBadge status={run.status} activity={run.activity} hasPendingQuestion={Boolean(run.pending_question_json)} />
              <RunHealthBadge run={run} />
              <HostBadge hostName={run.host_name} hostState={run.host_state} />
              {run.issue_number && (
                <span className="font-mono text-caption text-fg-muted">
                  {run.github_repo}#{run.issue_number}
                </span>
              )}
            </div>
            <h2 className="mt-1 line-clamp-2 text-body font-semibold text-fg" title={run.title}>
              {run.title}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 font-mono text-caption text-fg-muted">
              <span className="max-w-full truncate" title={run.repo_path}>
                {run.repo_path}
              </span>
              {run.provider_session_id && <span>session: {run.provider_session_id.slice(0, 12)}…</span>}
              {run.parent_run_id && (
                <button
                  type="button"
                  onClick={() => openRun(run.parent_run_id!)}
                  className="inline-flex items-center gap-1 text-accent hover:underline"
                  title={`Open previous run ${run.parent_run_id}`}
                >
                  <ArrowRightLeft className="h-3 w-3" aria-hidden />
                  continued from {run.parent_run_id.slice(0, 8)}
                </button>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canStop && (
              <button type="button" onClick={handleCancel} className={`${actionBtn} border-danger/30 bg-danger/15 font-medium text-danger hover:bg-danger/25`}>
                <Square className="h-3.5 w-3.5" aria-hidden /> {inTerminal ? "End session" : "Stop"}
              </button>
            )}
            {!wide && <Menu label="More actions" trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />} items={menuItems} />}
          </div>
        </div>
        {wide && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {inTerminal && (
              <SegmentedControl
                label="Run view"
                value={view}
                onChange={(v) => setView(v as RunView)}
                options={[
                  { value: "pretty", label: "Pretty" },
                  { value: "raw", label: "Raw" },
                ]}
              />
            )}
            {actions.map((a) => (
              <Tooltip key={a.label} content={a.title}>
                <button
                  type="button"
                  disabled={a.disabled}
                  // A disabled button gets no hover events, so the Tooltip cannot say why.
                  title={a.disabled ? a.title : undefined}
                  aria-pressed={a.pressed}
                  onClick={a.onSelect}
                  className={`${actionBtn} ${
                    a.pressed || a.highlight
                      ? (a.highlight ?? a.tone) === "warning"
                        ? "border-warning/40 bg-warning/15 text-warning"
                        : "border-accent/40 bg-accent/15 text-accent"
                      : "border-line bg-raised text-fg hover:bg-line"
                  } disabled:opacity-50`}
                >
                  {a.icon}
                  {a.label}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
      </div>

      {termError && (
        <div className="border-b border-danger/30 bg-danger/10 px-4 py-1.5 text-caption text-danger">
          {termError}
        </div>
      )}

      {showTerminal && (
        <div className="flex-1 min-h-0 bg-surface p-2">
          <PtyTerminal key={run.pty_session_id!} sessionId={run.pty_session_id!} />
        </div>
      )}

      {streamWarning && !isTerminal && !showTerminal && (
        <div className="border-b border-warning/30 bg-warning/10 px-4 py-1.5 text-caption text-warning">
          {streamWarning}
        </div>
      )}

      {/* A question that was open when the run ended: greyed, nothing to answer. */}
      {pendingQuestion && !showTerminal && isTerminal && (
        <div className="mx-3 mt-3 shrink-0 rounded-xl border border-line bg-raised/40 p-3.5 opacity-70 sm:mx-5 sm:p-4">
          <div className="flex items-center justify-between gap-2 text-caption font-semibold text-fg-muted">
            <span>Question ({pendingQuestion.source})</span>
            <span className="normal-case tracking-normal">Run ended</span>
          </div>
          <p className="mt-1 text-body text-fg-muted">{pendingQuestion.question}</p>
        </div>
      )}

      {/* Pending Question Card */}
      {pendingQuestion && !showTerminal && (run.status === "waiting_for_input" || inTerminal) && (() => {
        const hasOptionDescriptions = pendingQuestion.options.some((o) => Boolean(o.description?.trim()));
        return (
        <div className="mx-3 sm:mx-5 mt-3 sm:mt-4 max-h-[45vh] shrink-0 overflow-y-auto rounded-xl border border-warning/40 bg-warning/10 p-3.5 sm:p-4">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <div className="text-caption font-semibold text-warning">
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
                        className={`rounded px-1.5 py-0.5 text-caption font-medium ${
                          i === cur
                            ? "bg-warning/25 text-warning"
                            : i < cur
                              ? "bg-success/15 text-success"
                              : "bg-raised/80 text-fg-muted"
                        }`}
                      >
                        {i < cur ? "✓ " : ""}
                        {q.header || `Q${i + 1}`}
                      </span>
                    );
                  })}
                  <span className="px-1 py-0.5 text-caption text-warning/80">
                    {(pendingQuestion.current ?? 0) + 1} of {pendingQuestion.questions!.length}
                  </span>
                </div>
              )}
              <p className="mt-1 text-body text-fg">{pendingQuestion.question}</p>
              {permissionDetail(pendingQuestion) && (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-2 font-mono text-caption text-fg">
                  {permissionDetail(pendingQuestion)}
                </pre>
              )}
              {cardNote && (
                <p role="status" className="mt-1.5 flex items-center gap-1.5 text-caption text-fg-muted">
                  {cardNote.deciding ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
                  ) : (
                    <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden />
                  )}
                  {cardNote.text}
                </p>
              )}
              {pendingQuestion.multi_select && inTerminal && (
                <p className="mt-0.5 text-caption text-warning/80">Pick one or more, then Next.</p>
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
                        className={`rounded-lg border text-caption transition-colors disabled:opacity-50 ${
                          hasOptionDescriptions ? "w-full px-3 py-2 text-left" : "px-3 py-1.5 font-medium"
                        } ${
                          picked
                            ? "border-warning bg-warning/30 text-warning"
                            : "border-warning/30 bg-surface/90 text-warning hover:bg-warning/20"
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                          <span>
                            {picked ? "✓ " : ""}
                            {opt.label}
                          </span>
                          {questionHint?.likely_option === opt.label && questionHint.confidence >= 0.6 && (
                            <span
                              className="rounded-full border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-caption font-normal text-accent"
                              title={`jev ${questionHint.confidence.toFixed(2)}`}
                            >
                              likely · {Math.round(questionHint.confidence * 100)}%
                            </span>
                          )}
                        </div>
                        {desc && (
                          <p
                            className={`mt-0.5 text-caption leading-snug font-normal ${
                              picked ? "text-warning/80" : "text-fg-muted"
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
                      disabled={sendingReply || (multiPicks.length === 0 && !customAnswerText.trim())}
                      onClick={() => {
                        const sortedPicks = [...multiPicks].sort((a, b) => a - b);
                        if (customAnswerText.trim()) {
                          void handleReply(
                            customAnswerText,
                            sortedPicks.length > 0 ? sortedPicks : undefined,
                            true
                          );
                        } else {
                          void handleReply(
                            multiPicks.map((i) => pendingQuestion.options[i]?.label ?? "").join(", "),
                            sortedPicks
                          );
                        }
                      }}
                      className={`control ${hasOptionDescriptions ? "self-start" : ""} rounded-lg border border-warning/60 bg-warning/25 px-3 text-caption font-semibold text-warning hover:bg-warning/35 disabled:opacity-40`}
                    >
                      Next
                    </button>
                  )}
                </div>
              )}
              {!isPermission(pendingQuestion) && (
                <div className="mt-2.5 flex items-center gap-2">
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
                        void handleReply(customAnswerText, sortedPicks, true);
                      }
                    }}
                    disabled={sendingReply}
                    aria-label="Custom answer"
                    placeholder={
                      pendingQuestion.multi_select && inTerminal
                        ? "Or add your own answer…"
                        : "Or type your own answer…"
                    }
                    className="min-w-0 flex-1 rounded-lg border border-warning/30 bg-surface/90 px-3 py-1.5 text-caption text-fg placeholder-fg-muted focus:border-warning focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={sendingReply || !customAnswerText.trim()}
                    onClick={() => {
                      const sortedPicks =
                        pendingQuestion.multi_select && inTerminal && multiPicks.length > 0
                          ? [...multiPicks].sort((a, b) => a - b)
                          : undefined;
                      void handleReply(customAnswerText, sortedPicks, true);
                    }}
                    className="control inline-flex shrink-0 items-center gap-1 rounded-lg border border-warning/60 bg-warning/25 px-3 text-caption font-semibold text-warning hover:bg-warning/35 disabled:opacity-40"
                  >
                    <Send className="h-3 w-3" />
                    Send
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Event Timeline */}
      <div className={`${showTerminal ? "hidden" : "relative flex min-h-0 flex-1 flex-col"}`}>
      <div
        ref={scrollRef}
        data-testid="run-timeline"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-5"
      >
        <div className="space-y-3">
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
              runEnded={isTerminal}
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
          <div className="flex items-center gap-2 px-1 text-caption text-success">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span className="truncate">
              {currentActivity ? `Running ${currentActivity}` : "Working…"}
            </span>
          </div>
        )}
        {terminalNeedsYou && !showRaw && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">The terminal is waiting for you (a permission prompt or menu).</span>
            <button
              onClick={() => setView("raw")}
              className="rounded border border-warning/40 bg-warning/20 px-2 py-0.5 font-medium hover:bg-warning/30"
            >
              Open raw
            </button>
          </div>
        )}
        </div>
      </div>
      {behind && (
        <button
          type="button"
          onClick={() => {
            scrollToBottom();
            setBehind(false);
          }}
          className="control absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-caption font-medium text-fg shadow-lg hover:bg-line"
        >
          <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          Jump to latest
        </button>
      )}
      </div>

      {/* Follow-up / Resume Reply Bar */}
      <div className={`${showTerminal ? "hidden" : ""} border-t border-line bg-surface/60 p-3 sm:p-3.5`}>
        {error && (
          <div className="mb-2 text-caption text-danger">{error}</div>
        )}
        <div className="flex items-end gap-2">
          <SkillPromptInput
            value={replyText}
            onValueChange={setReplyText}
            skill={replySkill}
            onSkillChange={setReplySkill}
            mentionScope={mentionScope}
            rows={1}
            autoGrow
            maxAutoGrowHeight={140}
            wrapperClassName="min-w-0 flex-1"
            buttonSize="md"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleReply(composedReply);
              }
            }}
            disabled={sendingReply}
            aria-label="Message the agent"
            placeholder={
              inTerminal
                ? "Message the agent (typed into its terminal)…"
                : isTerminal
                  ? canReply
                    ? "This run ended. Send a message to resume it in a terminal…"
                    : "This run ended and has no session to resume"
                  : canReply
                    ? "Send a message to resume this session in a terminal…"
                    : run.status === "running"
                      ? "Waiting for current turn to finish…"
                      : "Session has no resumable session ID yet"
            }
            className="min-h-11 w-full resize-none rounded-lg border border-line bg-surface px-3.5 py-2.5 text-body leading-5 text-fg placeholder-fg-muted focus:border-accent disabled:opacity-50"
          />
          <button
            disabled={(!canReply && !toFrontdoor) || !composedReply || sendingReply}
            onClick={() => handleReply(composedReply)}
            className="control-lg inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 sm:px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sendingReply ? "Sending..." : toFrontdoor ? "Frontdoor" : inTerminal ? "Send" : "Resume"}
          </button>
        </div>
      </div>
      <ContinueWithEngineModal
        run={run}
        open={showContinueModal}
        onClose={() => setShowContinueModal(false)}
        onContinued={() => onRunUpdated()}
      />
      <RunProxyDialog run={run} open={showDecisions} onClose={() => setShowDecisions(false)} onOpenPty={onAttachPty} />
    </div>
  );
}
