// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { useFollow } from "../lib/useFollow";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  Copy,
  Hand,
  LogOut,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { PtyTerminal } from "../components/PtyTerminal";
import { pinToDock } from "../lib/dockStore";
import { usePaletteActions, type PaletteCommand } from "../lib/paletteActions";
import { openQuickPrompt } from "../lib/quickPromptDraft";
import { useListNav } from "../lib/shortcuts/useListNav";
import { useShortcut } from "../lib/shortcuts/dispatcher";
import { RunDetailView } from "../components/RunDetailView";
import { CoordinatorRunView, CoordinatorStatusBadge } from "../components/CoordinatorRunView";
import { CoordinatorRunControls, NewCoordinatorModal } from "../components/CoordinatorControls";
import { engineLabel, StatusBadge } from "../components/StatusBadge";
import { ModelEffortChip } from "../components/ModelEffortChip";
import { EndDoneModal } from "../components/EndDoneModal";
import { RunHealthBadge } from "../components/RunHealthBadge";
import { HostBadge } from "../components/HostBadge";
import { useHosts } from "../lib/hosts";
import type { ProjectRecord, PtySessionInfo, RunRecord } from "../types";
import SearchableSelect from "../components/SearchableSelect";
import Select from "../components/Select";
import { AppLink } from "../components/ui/AppLink";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { ListDetail } from "../components/ui/ListDetail";
import { EmptyState, NoResults } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tabs } from "../components/ui/Tabs";
import { Tooltip } from "../components/ui/Tooltip";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { formatDuration, formatFullTime, formatTime, shortPath } from "../lib/format";
import { filterRunsByView, isPinnedRun, RUN_VIEWS, RUNS_FETCH_LIMIT, runViewCountLabel, runViewCounts, sortRuns, type RunViewId } from "../lib/runList";
import { closeView, useTab, useUrlParam } from "../lib/urlState";
import { useMediaQuery } from "../lib/useMediaQuery";
import { EngineSelect } from "../components/AgentSelect";

type View = "runs" | "coordinator" | "terminal";

const rowBase = "w-full rounded-lg px-3 py-2.5 text-left transition-colors";
// Selected: the same accent edge as the keyboard cursor, so the two read as one state.
const rowCls = (active: boolean) =>
  `${rowBase} ${active ? "bg-accent/10 shadow-[inset_2px_0_0_var(--color-accent)]" : "hover:bg-line"}`;
const smallBtn =
  "control inline-flex items-center gap-1 rounded-md border px-2.5 text-caption font-medium disabled:opacity-50";

interface RunsPageProps {
  runs: RunRecord[];
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); the Terminal folder picker only reads it. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  selectedRunId: string | null;
  onSelectRunId: (id: string) => void;
  onRunsChanged: () => void;
  /** Ask the page to show this terminal (from Tasks, Coordinator, ...). */
  focusPty?: { id: string; nonce: number } | null;
  /** Ask the page to switch to the Coordinator sub-tab (from Project Summary, ...). */
  focusCoordinatorNonce?: number;
  /** Open a markdown file referenced in a run inside the Notes preview. */
  onOpenMarkdownFile?: (target: {
    path: string;
    repoPath: string;
    runId: string;
    runTitle: string;
  }) => void;
}

export function RunsPage({
  runs,
  projects,
  selectedProjectId,
  selectedRunId,
  onSelectRunId,
  onRunsChanged,
  focusPty,
  focusCoordinatorNonce,
  onOpenMarkdownFile,
}: RunsPageProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const wide = useMediaQuery("(min-width: 1024px)");
  const active = useTab() === "runs";
  const [viewParam, setViewParam] = useUrlParam("view");
  const [, setRunParam] = useUrlParam("run");
  const view: View = viewParam === "coordinator" || viewParam === "terminal" ? viewParam : "runs";
  const [runFilter, setRunFilter] = useState<RunViewId>("active");
  // "" = all machines, "local" = the hub, else a machine id.
  const [hostFilter, setHostFilter] = useState("");
  const { data: hosts = [] } = useHosts();
  const remoteHosts = hosts.filter((h) => h.id !== "local" && !h.removed);
  const [activePtyId, setActivePtyId] = useState<string | null>(null);
  // Terminal folder follows the global project; "Home Directory" is a local-only override.
  const globalPath = projects.find((p) => p.id === selectedProjectId)?.path ?? "";
  const [ptyCwd, setPtyCwd] = useFollow(globalPath);
  const [ptyCmd, setPtyCmd] = useState<string>("shell");
  const [ptySendText, setPtySendText] = useState("");
  const [ptyForceSend, setPtyForceSend] = useState(false);
  const [ptyError, setPtyError] = useState("");
  const [openingPty, setOpeningPty] = useState(false);

  useEffect(() => {
    if (focusPty) {
      setActivePtyId(focusPty.id);
      setViewParam("terminal");
    }
  }, [focusPty]);

  useEffect(() => {
    if (focusCoordinatorNonce) {
      setCoordKey(null);
      setViewParam("coordinator");
    }
  }, [focusCoordinatorNonce]);

  // Picking a run from elsewhere (a link, the dock, a toast) shows the runs view; a reload keeps `view`.
  const seenRun = useRef(selectedRunId);
  useEffect(() => {
    if (selectedRunId && selectedRunId !== seenRun.current && view !== "runs") setViewParam("runs", { push: false });
    seenRun.current = selectedRunId;
  }, [selectedRunId]);

  const [showNewCoord, setShowNewCoord] = useState(false);
  const [showEndDone, setShowEndDone] = useState(false);
  const {
    data: coordRuns = [],
    refetch: refetchCoordRuns,
    isLoading: coordLoading,
  } = useQuery({
    queryKey: ["coordinator-runs"],
    queryFn: api.listCoordinatorRuns,
    refetchInterval: view === "coordinator" ? 5000 : 15000,
  });

  const { data: ptySessions = [], refetch: refetchPty } = useQuery({
    queryKey: ["pty-sessions"],
    queryFn: api.listPtySessions,
    refetchInterval: view === "terminal" ? 4000 : 15000,
  });

  const [coordKey, setCoordKey] = useState<string | null>(null);
  const [coordError, setCoordError] = useState("");
  const sortedCoordRuns = [...coordRuns].sort(
    (a, b) => Number(b.is_live) - Number(a.is_live) || b.id.localeCompare(a.id)
  );
  const activeCoordRun =
    sortedCoordRuns.find((c) => `${c.repo_dir}/${c.id}` === coordKey) || sortedCoordRuns[0] || null;

  const openCoordinatorSession = async (sessionId: string) => {
    setCoordError("");
    const fresh = (await refetchPty()).data ?? ptySessions;
    if (!fresh.some((s) => s.id === sessionId)) {
      setCoordError(`Session ${sessionId} is not a live terminal (the run may use another terminal backend, or the pane closed).`);
      return;
    }
    setActivePtyId(sessionId);
    setViewParam("terminal");
  };

  // The Terminal tab lists only terminals started from Workbench's terminal pool.
  // Run terminals live in their run's Raw view; other panes stay hidden unless one is attached right now.
  const tabPtySessions = ptySessions.filter(
    (s) => (s.managed_by_workbench && !s.run_id) || s.id === activePtyId
  );
  const hiddenPtyCount = ptySessions.length - tabPtySessions.length;
  const runOwnedPtyCount = ptySessions.filter((s) => s.run_id && !tabPtySessions.includes(s)).length;
  const blockedPtyCount = tabPtySessions.filter((s) => s.status === "blocked").length;

  const openPty = async (cwdOverride?: string, cmdOverride?: string) => {
    if (openingPty) return;
    setPtyError("");
    setOpeningPty(true);
    try {
      const targetCwd = cwdOverride || ptyCwd || projects[0]?.path || undefined;
      const session = await api.createPtySession({
        cwd: targetCwd,
        command: cmdOverride || ptyCmd,
      });
      await refetchPty();
      setActivePtyId(session.id);
      setViewParam("terminal");
    } catch (e) {
      setPtyError(e instanceof Error ? e.message : "Failed to start terminal");
      setViewParam("terminal");
    } finally {
      setOpeningPty(false);
    }
  };

  // Killing a terminal always confirms (D39).
  const closePty = (s: PtySessionInfo) => {
    setPtyError("");
    return confirm({
      title: s.role === "proxy" ? "Disconnect proxy and close its terminal" : "Kill terminal",
      target: `${s.id} (${s.where_label || s.command})`,
      body: "The terminal and anything running in it are closed.",
      confirmLabel: s.role === "proxy" ? "Disconnect" : "Kill terminal",
      danger: true,
      onConfirm: async () => {
        await api.deletePtySession(s.id);
        await refetchPty();
        if (activePtyId === s.id) setActivePtyId(null);
      },
    });
  };

  const handleSendToPty = async () => {
    if (!activePtyId || !ptySendText.trim()) return;
    setPtyError("");
    try {
      await api.sendPtyText(activePtyId, ptySendText.trim(), ptyForceSend);
      setPtySendText("");
      await refetchPty();
    } catch (e) {
      setPtyError(e instanceof Error ? e.message : "Failed to send");
    }
  };

  const handleInterruptPty = async () => {
    if (!activePtyId) return;
    setPtyError("");
    try {
      await api.interruptPty(activePtyId);
      await refetchPty();
    } catch (e) {
      setPtyError(e instanceof Error ? e.message : "Failed to interrupt");
    }
  };

  const scopedRuns = hostFilter
    ? runs.filter((r) => (hostFilter === "local" ? !r.host_id : r.host_id === hostFilter))
    : runs;
  const filterCounts = runViewCounts(scopedRuns);
  // /api/runs returns the newest RUNS_FETCH_LIMIT runs; a full page means there are more.
  const capped = runs.length >= RUNS_FETCH_LIMIT;
  const visibleRuns = filterRunsByView(sortRuns(scopedRuns), runFilter);
  // A coordinator-mode run takes its coordinator's one status.
  const coordOf = (runId: string) => coordRuns.find((c) => c.coordinator_session?.run_id === runId);

  const endableCount = runs.filter(
    (r) =>
      !isPinnedRun(r) &&
      r.status === "interactive" &&
      (r.activity === "done" || r.activity === "idle") &&
      !r.pending_question_json &&
      r.mode !== "coordinator" &&
      r.mode !== "proxy"
  ).length;

  // Wide screens open the first visible run when the URL names none (D37), written as a replace.
  useEffect(() => {
    if (active && wide && view === "runs" && !selectedRunId && visibleRuns[0]) onSelectRunId(visibleRuns[0].id);
  }, [active, wide, view, selectedRunId, visibleRuns[0]?.id]);

  const selectRun = (id: string) => setRunParam(id);
  // Controlled: moving the cursor selects, because selecting only shows the run in the side pane.
  const listNavOn = active && view === "runs";
  const { rowProps } = useListNav({
    listKey: "runs",
    items: visibleRuns,
    getId: (r) => r.id,
    enabled: listNavOn,
    activeId: selectedRunId,
    onSelect: selectRun,
  });
  const selectedRun = visibleRuns.find((r) => r.id === selectedRunId);
  // Same confirm and API call as the Stop / End session button in RunDetailView.
  useShortcut(
    "runs.stop",
    () => {
      const r = selectedRun;
      if (!r) return false;
      const inSession = Boolean(r.pty_session_id) && (r.status === "interactive" || r.status === "handed_off");
      if (!(r.status === "running" || r.status === "queued" || inSession)) return false;
      void confirm({
        title: inSession ? "End this session" : "Stop this run",
        target: r.title,
        body: inSession ? "Its terminal will be closed." : "The run is cancelled and cannot be resumed from here.",
        confirmLabel: inSession ? "End session" : "Stop run",
        danger: true,
        onConfirm: async () => {
          await api.cancelRun(r.id);
          onRunsChanged();
        },
      });
    },
    { enabled: listNavOn && !!selectedRun },
  );
  // Same targets as the header's "Terminal tab" / "Open in terminal" actions.
  useShortcut(
    "runs.terminal",
    () => {
      const r = selectedRun;
      if (!r) return false;
      const inSession = Boolean(r.pty_session_id) && (r.status === "interactive" || r.status === "handed_off");
      if (inSession) {
        refetchPty();
        setActivePtyId(r.pty_session_id!);
        setViewParam("terminal");
        return;
      }
      const canOpen = r.status !== "running" && r.status !== "queued" && (Boolean(r.provider_session_id) || r.mode === "interactive");
      if (!canOpen) return false;
      void api
        .openRunTerminal(r.id)
        .then(() => onRunsChanged())
        .catch(() => {});
    },
    { enabled: listNavOn && !!selectedRun },
  );
  useShortcut(
    "runs.pin",
    () => {
      const r = selectedRun;
      if (!r) return false;
      const nextPinned = !isPinnedRun(r);
      void api
        .updateRun(r.id, { pinned: nextPinned })
        .then(() => {
          onRunsChanged();
          if (!nextPinned) {
            toast.undo({
              message: `Unpinned ${r.title || "run"}`,
              onUndo: async () => {
                await api.updateRun(r.id, { pinned: true });
                onRunsChanged();
              },
            });
          }
        })
        .catch((e) => {
          toast.error(`Could not ${nextPinned ? "pin" : "unpin"} run: ${e instanceof Error ? e.message : String(e)}`);
        });
    },
    { enabled: listNavOn && !!selectedRun },
  );
  const activePty = ptySessions.find((s) => s.id === activePtyId);

  // Command palette: actions for the run on screen (⌘⇧K, "On this page").
  const paletteRun = runs.find((r) => r.id === selectedRunId);
  const paletteCommands: PaletteCommand[] = [];
  if (paletteRun) {
    const r = paletteRun;
    const name = r.title || `Run ${r.id.slice(0, 8)}`;
    const inSession = Boolean(r.pty_session_id) && (r.status === "interactive" || r.status === "handed_off");
    const live = r.status === "running" || r.status === "queued" || inSession;
    const canResume = r.status !== "running" && r.status !== "queued" && (Boolean(r.provider_session_id) || r.mode === "interactive");
    if (inSession) {
      paletteCommands.push({
        id: "run-terminal",
        label: "Show its terminal",
        sub: name,
        icon: TerminalIcon,
        run: () => {
          refetchPty();
          setActivePtyId(r.pty_session_id!);
          setViewParam("terminal");
        },
      });
    } else if (canResume) {
      paletteCommands.push({
        id: "run-resume",
        label: "Resume in a terminal",
        sub: name,
        icon: TerminalIcon,
        keywords: "continue open session",
        run: async () => {
          await api.openRunTerminal(r.id);
          onRunsChanged();
        },
      });
    }
    if (live) {
      paletteCommands.push({
        id: "run-stop",
        label: inSession ? "End this session" : "Stop this run",
        sub: name,
        icon: X,
        keywords: "cancel kill",
        confirm: inSession ? `End the session “${name}”` : `Stop “${name}”`,
        run: async () => {
          await api.cancelRun(r.id);
          onRunsChanged();
        },
      });
    }
    paletteCommands.push(
      {
        id: "run-dock",
        label: "Pin to the dock",
        sub: "Keep it open at the bottom of every page",
        icon: Pin,
        run: () => pinToDock({ kind: "run", targetId: r.id, title: name }),
      },
      {
        id: "run-pin",
        label: isPinnedRun(r) ? "Unpin this run" : "Pin this run",
        sub: name,
        icon: Pin,
        run: async () => {
          await api.updateRun(r.id, { pinned: !isPinnedRun(r) });
          onRunsChanged();
        },
      },
      {
        id: "run-ask",
        label: "Ask an agent about this run",
        sub: `Attaches ${name} as context`,
        icon: Activity,
        run: () => openQuickPrompt({ attachContext: true }),
      },
      {
        id: "run-copy",
        label: "Copy run id",
        sub: r.id,
        icon: Copy,
        run: async () => {
          await navigator.clipboard.writeText(r.id);
          toast.info("Run id copied");
        },
      },
    );
  }
  usePaletteActions("page", paletteCommands, active && view === "runs");

  // Pinned runs sit in their own tray at the top; the Pinned view is all pinned, so it needs none.
  const pinnedRows = runFilter === "pinned" ? [] : visibleRuns.filter(isPinnedRun);
  const otherRows = runFilter === "pinned" ? visibleRuns : visibleRuns.filter((r) => !isPinnedRun(r));
  const renderRunRow = (r: RunRecord) => {
    const coord = coordOf(r.id);
    const end = r.finished_at ? Date.parse(r.finished_at) : Date.now();
    const start = Date.parse(r.started_at ?? r.created_at);
    return (
      <li key={r.id} className="rounded-lg" {...rowProps(r.id)}>
        <button
          type="button"
          onClick={() => selectRun(r.id)}
          aria-current={selectedRunId === r.id ? "true" : undefined}
          className={rowCls(selectedRunId === r.id)}
        >
          <div className="flex items-start gap-2">
            <div className="line-clamp-2 min-w-0 flex-1 text-body font-medium text-fg" title={r.title}>
              {r.title}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {coord ? (
                <CoordinatorStatusBadge run={coord} />
              ) : (
                <StatusBadge status={r.status} activity={r.activity} hasPendingQuestion={Boolean(r.pending_question_json)} />
              )}
              <RunHealthBadge run={r} />
            </div>
          </div>
          <div className="mt-1 truncate font-mono text-caption text-fg-muted" title={r.repo_path}>
            {shortPath(r.repo_path)}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-caption text-fg-muted">
            <span className="font-medium text-fg">{engineLabel(r.engine)}</span>
            <ModelEffortChip model={r.model} effort={r.effort} />
            <span aria-hidden>·</span>
            {/* Not <Time>: its focusable element would nest inside the row button. */}
            <span title={formatFullTime(r.started_at ?? r.created_at)}>{formatTime(r.started_at ?? r.created_at)}</span>
            <span aria-hidden>·</span>
            <span>{formatDuration(end - start)}</span>
            <HostBadge hostName={r.host_name} hostState={r.host_state} className="ml-auto" />
          </div>
        </button>
      </li>
    );
  };

  const runsList = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-1.5 border-b border-line p-2">
        <SegmentedControl
          label="Filter runs"
          stretch
          hideCheck
          value={runFilter}
          onChange={(v) => setRunFilter(v as RunViewId)}
          options={RUN_VIEWS.map((f) => ({
            value: f.id,
            label: f.label,
            count: runViewCountLabel(f.id, filterCounts[f.id], capped),
          }))}
        />
        {(remoteHosts.length > 0 || runs.some((r) => r.host_id)) && (
          <Select
            aria-label="Filter by machine"
            value={hostFilter}
            onChange={(e) => setHostFilter(e.target.value)}
            className="w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg"
          >
            <option value="">All machines</option>
            <option value="local">This machine</option>
            {remoteHosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
                {h.state === "connected" ? "" : " (offline)"}
              </option>
            ))}
          </Select>
        )}
        {endableCount > 0 && (
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-caption text-fg-muted">
              {endableCount} idle {endableCount === 1 ? "session" : "sessions"}
            </span>
            <Tooltip content={`Ask jev which of the ${endableCount} idle/done terminal sessions are really finished, then end them`}>
              <button
                type="button"
                onClick={() => setShowEndDone(true)}
                className="control inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 text-caption font-medium text-fg-muted hover:bg-raised hover:text-fg"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden /> Clean up
              </button>
            </Tooltip>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
      {pinnedRows.length > 0 && (
        <section aria-labelledby="runs-pinned-heading" className="rounded-xl border border-line bg-raised p-1">
          <h3
            id="runs-pinned-heading"
            className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-caption font-medium text-fg-muted"
          >
            <Pin className="h-3.5 w-3.5 -rotate-45" aria-hidden /> Pinned
          </h3>
          <ul className="space-y-0.5">{pinnedRows.map(renderRunRow)}</ul>
        </section>
      )}
      {otherRows.length > 0 && <ul className="space-y-0.5">{otherRows.map(renderRunRow)}</ul>}
      {runs.length === 0 ? (
        <EmptyState title="No Workbench runs yet" body="Runs you start from Projects, Skills or Home appear here." />
      ) : (
        visibleRuns.length === 0 &&
        (runFilter === "active" ? (
          <EmptyState
            title="Nothing active"
            body="No runs are running, blocked or idle."
            action={
              filterCounts.finished > 0 && (
                <button
                  type="button"
                  onClick={() => setRunFilter("finished")}
                  className="control inline-flex items-center justify-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line"
                >
                  Show {filterCounts.finished} finished
                </button>
              )
            }
          />
        ) : runFilter === "pinned" ? (
          <EmptyState
            title="No pinned runs"
            body="Pin a run to keep it at the top of Active and protect it from auto-end cleanup."
          />
        ) : (
          <NoResults query={RUN_VIEWS.find((f) => f.id === runFilter)?.label ?? ""} onClear={() => setRunFilter("all")} />
        ))
      )}
      </div>
    </div>
  );

  const runsDetail = selectedRunId ? (
    <RunDetailView
      runId={selectedRunId}
      pinned={runs.find((r) => r.id === selectedRunId)?.pinned}
      onOpenPty={(cwd) => openPty(cwd, "shell")}
      onAttachPty={(sid) => {
        refetchPty();
        setActivePtyId(sid);
        setViewParam("terminal");
      }}
      onRunUpdated={onRunsChanged}
      onOpenMarkdownFile={onOpenMarkdownFile}
      onBackToList={() => closeView("run")}
    />
  ) : (
    <EmptyState title="Select a run" body="Pick a run to view its live output." />
  );

  const coordList = (
    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <span className="text-caption text-fg-muted">
          From <code className="text-fg-muted">~/.claude/project-coordinator</code>
        </span>
        <button
          type="button"
          onClick={() => setShowNewCoord(true)}
          className="control inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-medium text-surface hover:bg-accent/90"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> New
        </button>
      </div>
      {coordLoading && <ListSkeleton label="Loading coordinator runs…" />}
      {sortedCoordRuns.map((cr) => {
        const key = `${cr.repo_dir}/${cr.id}`;
        const needs = cr.issues.filter((i) => i.needs_you).length + (cr.refines ?? []).filter((r) => r.needs_you).length;
        const working = cr.issues.filter((i) => i.holds_slot).length;
        return (
          <button
            key={key}
            type="button"
            onClick={() => setCoordKey(key)}
            className={rowCls(Boolean(activeCoordRun && `${activeCoordRun.repo_dir}/${activeCoordRun.id}` === key))}
          >
            <div className="flex items-center justify-between gap-2">
              <Tooltip content={cr.repo || cr.repo_dir}>
                <span className="min-w-0 truncate text-body font-medium text-fg">{(cr.repo || cr.repo_dir).split("/").pop()}</span>
              </Tooltip>
              <CoordinatorStatusBadge run={cr} />
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-caption text-fg-muted">
              <span>{cr.id}</span>
              {cr.children.length > 0 && <span>{cr.children.length} repos</span>}
              <span>
                {working}/{cr.max_slots ?? "?"} slots
              </span>
              {needs > 0 && <span className="text-warning">{needs} need you</span>}
            </div>
          </button>
        );
      })}
      {!coordLoading && coordRuns.length === 0 && (
        <EmptyState title="No coordinator-plus runs found" body="Runs created here or by the coordinator-plus skill show up on disk." />
      )}
    </div>
  );

  const coordDetail = (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 lg:p-5">
      {coordError && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-caption text-danger">
          <span>{coordError}</span>
          <IconButton label="Dismiss" onClick={() => setCoordError("")}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
        </div>
      )}
      {activeCoordRun ? (
        <CoordinatorRunView
          run={activeCoordRun}
          onOpenSession={openCoordinatorSession}
          onOpenPty={openCoordinatorSession}
          onChanged={() => void refetchCoordRuns()}
          controls={<CoordinatorRunControls run={activeCoordRun} onChanged={() => refetchCoordRuns()} />}
        />
      ) : (
        <EmptyState title="Select a run" />
      )}
    </div>
  );

  const ptyList = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center justify-between">
          <span className="text-caption font-semibold text-fg-muted">
            Terminals ({tabPtySessions.length})
            {hiddenPtyCount > 0 && (
              <span
                className="ml-1.5 font-normal normal-case tracking-normal text-fg-muted"
                title="Run terminals are in each run's Raw view"
              >
                · {hiddenPtyCount} in runs
              </span>
            )}
          </span>
          <IconButton label="Refresh terminals" onClick={() => refetchPty()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
        </div>
        <div role="group" aria-labelledby="pty-folder-label" className="space-y-1">
          <span id="pty-folder-label" className="block text-caption font-medium text-fg">
            Folder
          </span>
          <SearchableSelect
            value={ptyCwd}
            onChange={setPtyCwd}
            searchPlaceholder="Search folders…"
            className="w-full !bg-raised !px-2"
            options={[
              { value: "", label: "Home Directory" },
              ...projects.map((p) => ({ value: p.path, label: p.name, hint: p.path })),
            ]}
          />
        </div>
        <Field label="Type">
          <EngineSelect
            value={ptyCmd}
            onChange={setPtyCmd}
            extra={[{ value: "shell", label: "Shell" }]}
            className="w-full rounded-lg border border-line bg-raised px-2 text-caption text-fg"
          />
        </Field>
        <button
          type="button"
          disabled={openingPty}
          onClick={() => openPty()}
          className="control inline-flex w-full items-center justify-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> New terminal
        </button>
        {ptyError && !activePtyId && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-caption text-danger">
            <span className="flex min-w-0 items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="break-words">{ptyError}</span>
            </span>
            <IconButton label="Dismiss" onClick={() => setPtyError("")}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </IconButton>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {tabPtySessions.map((s) => {
          const activeRow = activePtyId === s.id;
          const statusTone =
            s.status === "blocked"
              ? "bg-warning/20 text-warning border-warning/30"
              : s.status === "working"
                ? "bg-success/15 text-success border-success/30"
                : s.status === "error"
                  ? "bg-danger/15 text-danger border-danger/30"
                  : "bg-raised text-fg-muted border-line";

          return (
            <div
              key={s.id}
              className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                activeRow ? "border-accent/40 bg-accent/15" : "border-transparent hover:bg-line"
              }`}
            >
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => {
                    setPtyError("");
                    setActivePtyId(s.id);
                  }}
                  className="hit-target block w-full min-w-0 text-left"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-caption font-semibold text-accent">{s.id}</span>
                    <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-caption text-fg">{s.command}</span>
                    {s.role && (
                      <span
                        className={`rounded border px-1.5 py-0.5 text-caption font-medium ${
                          s.role === "proxy"
                            ? "border-warning/30 bg-warning/10 text-warning"
                            : "border-accent/30 bg-accent/10 text-accent"
                        }`}
                      >
                        {s.role}
                      </span>
                    )}
                    {s.status && (
                      <span className={`rounded border px-1.5 py-0.5 text-caption font-medium ${statusTone}`}>
                        {s.status}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate text-caption font-medium text-fg">
                    {(s.run_id && runs.find((r) => r.id === s.run_id)?.title) ||
                      s.where_label ||
                      s.name ||
                      s.cwd.split("/").pop() ||
                      s.cwd}
                  </div>
                </button>
                <div className="mt-0.5 flex items-center gap-2 font-mono text-caption text-fg-muted">
                  <span>{s.run_id ? "workbench run" : s.managed_by_workbench ? "workbench" : "external"}</span>
                  {s.run_id && (
                    <AppLink tab="runs" params={{ view: "runs", run: s.run_id }} className="hit-target inline-flex items-center text-accent hover:underline">
                      view run
                    </AppLink>
                  )}
                  {s.turn !== null && s.turn !== undefined && <span>turn {s.turn}</span>}
                </div>
              </div>

              <IconButton label={`Kill terminal ${s.id}`} tone="danger" onClick={() => void closePty(s)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
            </div>
          );
        })}
        {tabPtySessions.length === 0 && (
          <EmptyState
            title="No terminals started from Workbench"
            body={
              <>
                {runOwnedPtyCount > 0 ? `${runOwnedPtyCount} belong to runs: open a run's Raw view. ` : ""}
                Start one with New terminal above, or{" "}
                <AppLink tab="runs" params={{ view: "runs" }} className="text-accent underline">
                  go to the Runs list
                </AppLink>
                .
              </>
            }
          />
        )}
      </div>
    </div>
  );

  const ptyDetail = (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2 sm:p-3">
      {activePtyId ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised/60 px-3 py-1.5 text-caption">
            <div className="flex min-w-0 flex-1 items-center gap-2 font-mono">
              <span className="shrink-0 font-semibold text-accent">{activePtyId}</span>
              <span className="min-w-0 truncate text-fg-muted" title={activePty?.cwd}>
                {activePty?.cwd}
              </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <Tooltip content="Pin this terminal to the persistent bottom dock">
                <button
                  type="button"
                  onClick={() =>
                    pinToDock({ kind: "pty", targetId: activePtyId, title: activePty?.name || activePtyId })
                  }
                  className={`${smallBtn} border-accent/30 bg-accent/10 text-accent hover:bg-accent/20`}
                >
                  <Pin className="h-3.5 w-3.5" aria-hidden /> Pin to dock
                </button>
              </Tooltip>
              <Tooltip content="Interrupt the current turn">
                <button
                  type="button"
                  onClick={handleInterruptPty}
                  className={`${smallBtn} border-warning/30 bg-warning/10 text-warning hover:bg-warning/20`}
                >
                  <Hand className="h-3.5 w-3.5" aria-hidden /> Interrupt
                </button>
              </Tooltip>
              <Tooltip content="Detach the viewer without killing the terminal">
                <button
                  type="button"
                  onClick={() => setActivePtyId(null)}
                  className={`${smallBtn} border-line bg-raised text-fg hover:bg-line`}
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden /> Detach
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="min-h-[200px] flex-1 lg:min-h-[240px]">
            <PtyTerminal key={activePtyId} sessionId={activePtyId} />
          </div>

          <div className="shrink-0 space-y-1">
            {ptyError && (
              <div className="flex items-center gap-1.5 text-caption text-danger">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{ptyError}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={ptySendText}
                onChange={(e) => setPtySendText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSendToPty()}
                aria-label="Text to send to the terminal"
                placeholder="Send text + Enter (great on mobile)…"
                className="control min-w-0 flex-1 basis-full rounded-lg border border-line bg-raised px-3 text-caption text-fg placeholder:text-fg-muted focus:border-accent sm:basis-auto"
              />
              <label className="hit-target inline-flex items-center gap-1 text-caption text-fg-muted">
                <input
                  type="checkbox"
                  checked={ptyForceSend}
                  onChange={(e) => setPtyForceSend(e.target.checked)}
                  className="accent-warning"
                />
                --force
              </label>
              <button
                type="button"
                disabled={!ptySendText.trim()}
                onClick={handleSendToPty}
                className="control inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden /> Send
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line p-6 text-center text-caption text-fg-muted">
          <span>Select a terminal to attach, or start a new one.</span>
          {ptyError && <span className="text-danger">{ptyError}</span>}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PageHeader title="Runs" hideTitle />
      <Tabs
        label="Runs views"
        value={view}
        onChange={(v) => setViewParam(v)}
        className="flex min-h-0 flex-1 flex-col [&>[role=tablist]]:px-3 [&>[role=tablist]]:pt-1.5 sm:[&>[role=tablist]]:px-5 [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1"
        tabs={[
          {
            id: "runs",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5" aria-hidden />
                <span className="lg:hidden">Runs</span>
                <span className="hidden lg:inline">Workbench Runs</span> ({filterCounts.active} active)
              </span>
            ),
          },
          {
            id: "coordinator",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Radio className="h-3.5 w-3.5" aria-hidden />
                <span className="lg:hidden">Monitor</span>
                <span className="hidden lg:inline">Coordinator-Plus Monitor</span> ({coordRuns.filter((c) => c.is_live).length} live)
              </span>
            ),
          },
          {
            id: "terminal",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <TerminalIcon className="h-3.5 w-3.5" aria-hidden />
                Terminal ({tabPtySessions.length})
                {blockedPtyCount > 0 && (
                  <span className="rounded-full bg-warning/20 px-1.5 py-0.5 text-caption font-semibold text-warning">
                    {blockedPtyCount} blocked
                  </span>
                )}
              </span>
            ),
          },
        ]}
      >
        <div className="h-full min-h-0">
          {view === "runs" && (
            <ListDetail
              listLabel="runs"
              hasSelection={Boolean(selectedRunId)}
              onBack={() => closeView("run")}
              list={runsList}
              detail={runsDetail}
            />
          )}
          {view === "coordinator" && (
            <ListDetail
              listLabel="coordinator runs"
              hasSelection={coordKey !== null}
              onBack={() => setCoordKey(null)}
              list={coordList}
              detail={coordDetail}
            />
          )}
          {view === "terminal" && (
            <ListDetail
              listLabel="terminals"
              hasSelection={activePtyId !== null}
              onBack={() => setActivePtyId(null)}
              list={ptyList}
              detail={ptyDetail}
            />
          )}
        </div>
      </Tabs>

      {showEndDone && <EndDoneModal onClose={() => setShowEndDone(false)} onEnded={onRunsChanged} />}
      {showNewCoord && (
        <NewCoordinatorModal
          projects={projects}
          defaultProjectId={selectedProjectId}
          onClose={() => setShowNewCoord(false)}
          onCreated={() => {
            setCoordKey(null);
            refetchCoordRuns();
          }}
        />
      )}
    </div>
  );
}
