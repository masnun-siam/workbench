import { useEffect, useState } from "react";
import Select from "../components/Select";
import { useFollow } from "../lib/useFollow";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  ChevronLeft,
  Eye,
  EyeOff,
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
import { RunDetailView } from "../components/RunDetailView";
import { CoordinatorRunView } from "../components/CoordinatorRunView";
import { CoordinatorRunControls, NewCoordinatorModal } from "../components/CoordinatorControls";
import { EngineBadge, StatusBadge } from "../components/StatusBadge";
import { EndDoneModal } from "../components/EndDoneModal";
import { RunHealthBadge } from "../components/RunHealthBadge";
import type { ProjectRecord, PtySessionInfo, RunRecord } from "../types";
import SearchableSelect from "../components/SearchableSelect";

type RunFilter = "all" | "attention" | "active" | "queued" | "failed" | "done";

const RUN_FILTERS: { value: RunFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "attention", label: "Needs you" },
  { value: "active", label: "Active" },
  { value: "queued", label: "Queued" },
  { value: "failed", label: "Failed" },
  { value: "done", label: "Done" },
];

/** Priority bucket of a run: lower sorts first (what needs you, then what is moving). */
function runPriority(r: RunRecord): { rank: number; group: Exclude<RunFilter, "all"> } {
  const inTerminal = r.status === "interactive" || r.status === "handed_off";
  if (r.status === "waiting_for_input" || r.pending_question_json || (inTerminal && r.activity === "blocked"))
    return { rank: 0, group: "attention" };
  if (r.status === "running" || (inTerminal && (!r.activity || r.activity === "working")))
    return { rank: 1, group: "active" };
  if (r.status === "queued") return { rank: 2, group: "queued" };
  if (r.status === "failed") return { rank: 3, group: "failed" };
  if (inTerminal) return { rank: 4, group: "active" }; // idle / done in a terminal
  return { rank: 5, group: "done" }; // completed, cancelled
}

interface RunsPageProps {
  runs: RunRecord[];
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); local selectors write back to it. */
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
  onSelectProjectId,
  selectedRunId,
  onSelectRunId,
  onRunsChanged,
  focusPty,
  focusCoordinatorNonce,
  onOpenMarkdownFile,
}: RunsPageProps) {
  const [subTab, setSubTab] = useState<"runs" | "coordinator" | "pty">("runs");
  const [runFilter, setRunFilter] = useState<RunFilter>("all");
  const [showFinished, setShowFinished] = useState(
    () => localStorage.getItem("workbench.runs.showFinished") === "1"
  );
  const toggleShowFinished = () =>
    setShowFinished((v) => {
      localStorage.setItem("workbench.runs.showFinished", v ? "0" : "1");
      return !v;
    });
  const [mobileRunsPane, setMobileRunsPane] = useState<"list" | "detail">("list");
  const [mobileCoordPane, setMobileCoordPane] = useState<"list" | "detail">("list");
  const [mobilePtyPane, setMobilePtyPane] = useState<"pool" | "terminal">("pool");
  const [activePtyId, setActivePtyId] = useState<string | null>(null);
  // Terminal folder follows the global project; "Home Directory" is a local-only override.
  const globalPath = projects.find((p) => p.id === selectedProjectId)?.path ?? "";
  const [ptyCwd, setPtyCwd] = useFollow(globalPath);
  const [ptyCmd, setPtyCmd] = useState<"shell" | "claude" | "agy">("shell");
  const [ptySendText, setPtySendText] = useState("");
  const [ptyForceSend, setPtyForceSend] = useState(false);
  const [ptyError, setPtyError] = useState("");
  const [openingPty, setOpeningPty] = useState(false);

  useEffect(() => {
    if (focusPty) {
      setActivePtyId(focusPty.id);
      setSubTab("pty");
      setMobilePtyPane("terminal");
    }
  }, [focusPty]);

  useEffect(() => {
    if (focusCoordinatorNonce) {
      setSubTab("coordinator");
      setMobileCoordPane("list");
    }
  }, [focusCoordinatorNonce]);

  useEffect(() => {
    if (selectedRunId) {
      setSubTab("runs");
      setMobileRunsPane("detail");
    }
  }, [selectedRunId]);

  const [showNewCoord, setShowNewCoord] = useState(false);
  const [showEndDone, setShowEndDone] = useState(false);
  const { data: coordRuns = [], refetch: refetchCoordRuns } = useQuery({
    queryKey: ["coordinator-runs"],
    queryFn: api.listCoordinatorRuns,
    refetchInterval: subTab === "coordinator" ? 5000 : false,
  });

  const { data: ptySessions = [], refetch: refetchPty } = useQuery({
    queryKey: ["pty-sessions"],
    queryFn: api.listPtySessions,
    refetchInterval: subTab === "pty" ? 4000 : 15000,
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
      setCoordError(
        `Session ${sessionId} is not a live Herdr terminal (the run may use another terminal backend, or the pane closed).`
      );
      return;
    }
    setActivePtyId(sessionId);
    setSubTab("pty");
    setMobilePtyPane("terminal");
  };

  // The Terminal tab lists only terminals started from Workbench's terminal pool.
  // Run terminals live in their run's Raw view; external Herdr panes stay hidden
  // unless one is attached right now (e.g. opened from the Coordinator monitor).
  const tabPtySessions = ptySessions.filter(
    (s) => (s.managed_by_workbench && !s.run_id) || s.id === activePtyId
  );
  const hiddenPtyCount = ptySessions.length - tabPtySessions.length;
  const blockedPtyCount = tabPtySessions.filter((s) => s.status === "blocked").length;

  const openPty = async (cwdOverride?: string, cmdOverride?: "shell" | "claude" | "agy") => {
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
      setSubTab("pty");
      setMobilePtyPane("terminal");
    } catch (e) {
      setPtyError(e instanceof Error ? e.message : "Failed to start terminal");
      setSubTab("pty");
    } finally {
      setOpeningPty(false);
    }
  };

  const closePty = async (s: PtySessionInfo) => {
    if (s.role === "proxy") {
      if (!window.confirm("Disconnect proxy and close its terminal?")) return;
    } else if (!s.managed_by_workbench) {
      const ok = window.confirm(
        `Kill external Herdr terminal ${s.id} (${s.where_label || s.command})?`
      );
      if (!ok) return;
    }
    setPtyError("");
    try {
      await api.deletePtySession(s.id);
      await refetchPty();
      if (activePtyId === s.id) {
        setActivePtyId(null);
        setMobilePtyPane("pool");
      }
    } catch (e) {
      setPtyError(e instanceof Error ? e.message : "Failed to kill terminal");
    }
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

  const prioritizedRuns = runs
    .map((r) => ({ run: r, ...runPriority(r) }))
    .sort((a, b) => a.rank - b.rank || b.run.created_at.localeCompare(a.run.created_at));
  const filterCounts = prioritizedRuns.reduce<Record<string, number>>(
    (acc, p) => ({ ...acc, [p.group]: (acc[p.group] ?? 0) + 1 }),
    {}
  );
  const isFinished = (group: string) => group === "done" || group === "failed";
  filterCounts.all =
    runs.length - (showFinished ? 0 : (filterCounts.done ?? 0) + (filterCounts.failed ?? 0));
  // Completed/cancelled/failed runs are hidden unless toggled on (or their own filter is picked).
  const visibleRuns = prioritizedRuns
    .filter((p) => showFinished || !isFinished(p.group) || runFilter === p.group)
    .filter((p) => runFilter === "all" || p.group === runFilter)
    .map((p) => p.run);

  const endableCount = runs.filter(
    (r) =>
      r.status === "interactive" &&
      (r.activity === "done" || r.activity === "idle") &&
      !r.pending_question_json &&
      r.mode !== "coordinator" &&
      r.mode !== "proxy"
  ).length;

  const activeRunId = selectedRunId || visibleRuns[0]?.id || null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-navigation bar */}
      <div className="flex shrink-0 items-center overflow-x-auto scrollbar-none border-b border-zinc-800 bg-zinc-950/60 px-3 sm:px-5 py-2">
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <button
            onClick={() => setSubTab("runs")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 md:py-1.5 text-xs font-medium ${
              subTab === "runs"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Activity className="h-3.5 w-3.5" /> <span className="sm:hidden">Runs</span><span className="hidden sm:inline">Workbench Runs</span> ({runs.length})
          </button>
          <button
            onClick={() => setSubTab("coordinator")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 md:py-1.5 text-xs font-medium ${
              subTab === "coordinator"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Radio className="h-3.5 w-3.5" /> <span className="sm:hidden">Coord</span><span className="hidden sm:inline">Coordinator-Plus Monitor</span> (
            {coordRuns.filter((c) => c.is_live).length} live)
          </button>
          <button
            onClick={() => setSubTab("pty")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 md:py-1.5 text-xs font-medium ${
              subTab === "pty"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <TerminalIcon className="h-3.5 w-3.5" /> Terminal ({tabPtySessions.length})
            {blockedPtyCount > 0 && (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                {blockedPtyCount} blocked
              </span>
            )}
          </button>
        </div>
      </div>

      {subTab === "runs" && (
        <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
          <div
            className={`${
              mobileRunsPane === "list" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
            } w-full md:w-80 md:shrink-0 min-h-0 flex-col overflow-y-auto md:border-r border-zinc-800 bg-zinc-950/40 p-2 space-y-1`}
          >
            <div className="flex flex-wrap gap-1 px-0.5 pb-1">
              {RUN_FILTERS.map((f) => (
                <button
                  key={f.value}
                  onClick={() => setRunFilter(f.value)}
                  className={`inline-flex min-h-8 md:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                    runFilter === f.value
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300"
                  }`}
                >
                  {f.label}
                  <span className={f.value === "attention" && filterCounts.attention ? "text-amber-300" : "text-zinc-600"}>
                    {filterCounts[f.value] ?? 0}
                  </span>
                </button>
              ))}
              <button
                onClick={toggleShowFinished}
                className={`inline-flex min-h-8 md:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                  showFinished ? "text-zinc-300 hover:bg-zinc-900" : "text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300"
                }`}
                title={showFinished ? "Hide completed/cancelled/failed runs" : "Show completed/cancelled/failed runs"}
              >
                {showFinished ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                Finished
              </button>
              {endableCount > 0 && (
                <button
                  onClick={() => setShowEndDone(true)}
                  className="ml-auto inline-flex min-h-8 md:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300"
                  title={`Ask jev which of the ${endableCount} idle/done terminal sessions are really finished, then end them`}
                >
                  <LogOut className="h-3 w-3" /> Clean up
                  <span className="text-zinc-600">{endableCount}</span>
                </button>
              )}
            </div>
            {visibleRuns.map((r) => (
              <button
                key={r.id}
                onClick={() => {
                  onSelectRunId(r.id);
                  setMobileRunsPane("detail");
                }}
                className={`w-full rounded-lg border px-3 py-3 md:py-2.5 text-left transition-colors ${
                  activeRunId === r.id
                    ? "border-indigo-500/40 bg-indigo-500/15"
                    : "border-transparent hover:bg-zinc-900"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <EngineBadge engine={r.engine} />
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      status={r.status}
                      activity={r.activity}
                      hasPendingQuestion={Boolean(r.pending_question_json)}
                    />
                    <RunHealthBadge run={r} />
                  </div>
                </div>
                <div className="mt-1.5 truncate text-xs font-medium text-zinc-100">
                  {r.title}
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                  {r.repo_path}
                </div>
              </button>
            ))}
            {runs.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-500">
                No Workbench runs yet.
              </div>
            ) : (
              visibleRuns.length === 0 && (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No runs match this filter.
                </div>
              )
            )}
          </div>

          <div
            className={`${
              mobileRunsPane === "detail" ? "flex" : "hidden md:flex"
            } flex-1 min-w-0 min-h-0 flex-col overflow-hidden`}
          >
            <div className="flex shrink-0 items-center border-b border-zinc-800 bg-zinc-950/80 px-2 py-1 md:hidden">
              <button
                onClick={() => setMobileRunsPane("list")}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                <ChevronLeft className="h-4 w-4" /> Back
              </button>
            </div>
            {activeRunId ? (
              <RunDetailView
                runId={activeRunId}
                onOpenPty={(cwd) => openPty(cwd, "shell")}
                onAttachPty={(sid) => {
                  refetchPty();
                  setActivePtyId(sid);
                  setSubTab("pty");
                  setMobilePtyPane("terminal");
                }}
                onRunUpdated={onRunsChanged}
                onOpenMarkdownFile={onOpenMarkdownFile}
              />
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-xs text-zinc-500">
                Select a run to view live output.
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "coordinator" && (
        <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
          <div
            className={`${
              mobileCoordPane === "list" ? "block flex-1 md:flex-initial" : "hidden md:block"
            } w-full md:w-72 md:shrink-0 min-h-0 overflow-y-auto md:border-r border-zinc-800 bg-zinc-950/40 p-2 space-y-1`}
          >
            <div className="flex items-center justify-between gap-2 px-1 pb-1">
              <span className="text-[10px] text-zinc-500">
                From <code className="text-zinc-400">~/.claude/project-coordinator/runs</code>
              </span>
              <button
                onClick={() => setShowNewCoord(true)}
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2 text-[11px] font-medium text-white hover:bg-indigo-500"
              >
                <Plus className="h-3.5 w-3.5" /> New
              </button>
            </div>
            {sortedCoordRuns.map((cr) => {
              const key = `${cr.repo_dir}/${cr.id}`;
              const needs = cr.issues.filter((i) => i.needs_you).length;
              const working = cr.issues.filter((i) => i.holds_slot).length;
              return (
                <button
                  key={key}
                  onClick={() => {
                    setCoordKey(key);
                    setMobileCoordPane("detail");
                  }}
                  className={`w-full rounded-lg border px-2.5 py-3 md:py-2 text-left ${
                    activeCoordRun && `${activeCoordRun.repo_dir}/${activeCoordRun.id}` === key
                      ? "border-indigo-500/40 bg-indigo-500/15"
                      : "border-transparent hover:bg-zinc-900"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-zinc-100">{cr.repo || cr.repo_dir}</span>
                    <span
                      className={`text-[10px] ${
                        cr.is_live ? "text-emerald-300" : cr.loop_state === "paused" ? "text-amber-300/80" : "text-zinc-500"
                      }`}
                    >
                      {cr.is_live ? "● live" : cr.loop_state === "paused" ? "⏸ paused" : "✓ drained"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex gap-2 font-mono text-[10px] text-zinc-500">
                    <span>{cr.id}</span>
                    <span>{working}/{cr.max_slots ?? "?"} slots</span>
                    {needs > 0 && <span className="text-amber-300">{needs} need you</span>}
                  </div>
                </button>
              );
            })}
            {coordRuns.length === 0 && (
              <div className="p-4 text-xs text-zinc-500">No coordinator-plus runs found on disk.</div>
            )}
          </div>
          <div
            className={`${
              mobileCoordPane === "detail" ? "block" : "hidden md:block"
            } flex-1 min-w-0 min-h-0 overflow-y-auto p-3 sm:p-4 md:p-5`}
          >
            <button
              onClick={() => setMobileCoordPane("list")}
              className="mb-2 inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 md:hidden"
            >
              <ChevronLeft className="h-4 w-4" /> Back
            </button>
            {coordError && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                <span>{coordError}</span>
                <button onClick={() => setCoordError("")}>
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
            {activeCoordRun ? (
              <CoordinatorRunView
                run={activeCoordRun}
                onOpenSession={openCoordinatorSession}
                onOpenPty={openCoordinatorSession}
                controls={<CoordinatorRunControls run={activeCoordRun} onChanged={() => refetchCoordRuns()} />}
              />
            ) : (
              <div className="text-xs text-zinc-500">Select a run.</div>
            )}
          </div>
        </div>
      )}

      {showEndDone && (
        <EndDoneModal
          onClose={() => setShowEndDone(false)}
          onEnded={onRunsChanged}
        />
      )}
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

      {subTab === "pty" && (
        <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
          {/* Terminal Pool Sidebar (Herdr Core + Local) */}
          <div
            className={`${
              mobilePtyPane === "pool" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
            } w-full md:w-80 md:shrink-0 min-h-0 flex-col md:border-r border-zinc-800 bg-zinc-950/50 overflow-hidden`}
          >
            <div className="space-y-2 border-b border-zinc-800 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Terminals ({tabPtySessions.length})
                  {hiddenPtyCount > 0 && (
                    <span
                      className="ml-1.5 font-normal normal-case tracking-normal text-zinc-600"
                      title="Run terminals are in each run's Raw view"
                    >
                      · {hiddenPtyCount} run/herdr hidden
                    </span>
                  )}
                </span>
                <button
                  onClick={() => refetchPty()}
                  className="rounded p-2.5 md:p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  title="Refresh terminals"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex gap-1.5">
                <SearchableSelect
                  value={ptyCwd}
                  onChange={(v) => {
                    setPtyCwd(v);
                    const proj = projects.find((p) => p.path === v);
                    if (proj) onSelectProjectId(proj.id);
                  }}
                  searchPlaceholder="Search folders…"
                  className="flex-1 !bg-zinc-900 !px-2 !py-1"
                  options={[
                    { value: "", label: "Home Directory" },
                    ...projects.map((p) => ({ value: p.path, label: p.name, hint: p.path })),
                  ]}
                />
                <Select
                  value={ptyCmd}
                  onChange={(e) =>
                    setPtyCmd(e.target.value as "shell" | "claude" | "agy")
                  }
                  className="min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
                >
                  <option value="shell">Shell</option>
                  <option value="claude">Claude</option>
                  <option value="agy">AGY</option>
                </Select>
                <button
                  disabled={openingPty}
                  onClick={() => openPty()}
                  className="inline-flex min-h-10 min-w-10 md:min-h-0 md:min-w-0 shrink-0 items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                  title="Start persistent terminal"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
              {ptyError && !activePtyId && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{ptyError}</span>
                  </span>
                  <button onClick={() => setPtyError("")} className="shrink-0">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {tabPtySessions.map((s) => {
                const active = activePtyId === s.id;
                const statusTone =
                  s.status === "blocked"
                    ? "bg-amber-500/20 text-amber-300 border-amber-500/30"
                    : s.status === "working"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      : s.status === "error"
                        ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                        : "bg-zinc-800 text-zinc-400 border-zinc-700";

                return (
                  <div
                    key={s.id}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                      active
                        ? "border-indigo-500/40 bg-indigo-500/15"
                        : "border-transparent hover:bg-zinc-900"
                    }`}
                  >
                    <button
                      onClick={() => {
                        setPtyError("");
                        setActivePtyId(s.id);
                        setMobilePtyPane("terminal");
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-indigo-300">
                          {s.id}
                        </span>
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                          {s.command}
                        </span>
                        {s.role && (
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              s.role === "proxy"
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                : "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-300"
                            }`}
                          >
                            {s.role}
                          </span>
                        )}
                        {s.status && (
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusTone}`}
                          >
                            {s.status}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 truncate text-xs font-medium text-zinc-200">
                        {(s.run_id && runs.find((r) => r.id === s.run_id)?.title) ||
                          s.where_label ||
                          s.name ||
                          s.cwd.split("/").pop() ||
                          s.cwd}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                        <span>{s.run_id ? "workbench run" : s.managed_by_workbench ? "workbench" : "herdr"}</span>
                        {s.run_id && (
                          <span
                            role="link"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectRunId(s.run_id!);
                            }}
                            className="cursor-pointer text-indigo-400 hover:underline"
                          >
                            view run
                          </span>
                        )}
                        {s.turn !== null && s.turn !== undefined && (
                          <span>turn {s.turn}</span>
                        )}
                      </div>
                    </button>

                    <button
                      onClick={() => closePty(s)}
                      className="mt-0.5 shrink-0 rounded p-2.5 md:p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                      title="Kill terminal"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
              {tabPtySessions.length === 0 && (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No live terminals. Click + above to launch one.
                </div>
              )}
            </div>
          </div>

          {/* Attached Terminal Viewport + Quick Mobile Send Bar */}
          <div
            className={`${
              mobilePtyPane === "terminal" ? "flex" : "hidden md:flex"
            } flex-1 min-w-0 min-h-0 flex-col overflow-hidden p-2 sm:p-3 gap-2`}
          >
            {activePtyId ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 flex-1 items-center gap-2 font-mono">
                    <button
                      onClick={() => setMobilePtyPane("pool")}
                      className="inline-flex min-h-10 shrink-0 items-center gap-0.5 rounded-lg pr-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 md:hidden"
                    >
                      <ChevronLeft className="h-4 w-4" /> Back
                    </button>
                    <span className="shrink-0 font-semibold text-indigo-300">
                      {activePtyId}
                    </span>
                    <span
                      className="min-w-0 truncate text-zinc-400"
                      title={ptySessions.find((s) => s.id === activePtyId)?.cwd}
                    >
                      {ptySessions.find((s) => s.id === activePtyId)?.cwd}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() => {
                        const s = ptySessions.find((x) => x.id === activePtyId);
                        pinToDock({
                          kind: "pty",
                          targetId: activePtyId,
                          title: s?.name || activePtyId,
                        });
                      }}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 md:px-2 py-1 text-[11px] text-indigo-300 hover:bg-indigo-500/20"
                      title="Pin this terminal to the persistent bottom dock"
                    >
                      <Pin className="h-3 w-3" /> Dock
                    </button>
                    <button
                      onClick={handleInterruptPty}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 md:px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20"
                      title="Interrupt current turn (hc interrupt)"
                    >
                      <Hand className="h-3 w-3" /> Interrupt
                    </button>
                    <button
                      onClick={() => {
                        setActivePtyId(null);
                        setMobilePtyPane("pool");
                      }}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 md:px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-700"
                      title="Detach viewer without killing terminal"
                    >
                      <LogOut className="h-3 w-3" /> Detach
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-[200px] md:min-h-[240px]">
                  <PtyTerminal key={activePtyId} sessionId={activePtyId} />
                </div>

                <div className="shrink-0 space-y-1">
                  {ptyError && (
                    <div className="flex items-center gap-1.5 text-xs text-rose-400">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 truncate">{ptyError}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={ptySendText}
                      onChange={(e) => setPtySendText(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSendToPty()}
                      placeholder="Send text + Enter via hc send (great on mobile)..."
                      className="min-w-0 flex-1 basis-full sm:basis-auto rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 md:py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
                    />
                    <label className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
                      <input
                        type="checkbox"
                        checked={ptyForceSend}
                        onChange={(e) => setPtyForceSend(e.target.checked)}
                        className="accent-amber-500"
                      />
                      --force
                    </label>
                    <button
                      disabled={!ptySendText.trim()}
                      onClick={handleSendToPty}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Send className="h-3 w-3" /> Send
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
                <span>
                  Select any live Herdr terminal to attach, or click + to start a new one.
                </span>
                {ptyError && (
                  <span className="text-rose-400">{ptyError}</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
