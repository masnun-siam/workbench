import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useFollow } from "../lib/useFollow";
import { onTaskDraft, takeTaskDraft } from "../lib/taskDraft";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  Circle,
  Inbox,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Send,
  Square,
  Terminal as TerminalIcon,
  ThumbsUp,
  Undo2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { Engine, PermissionMode, ProjectRecord, PtySessionInfo, TskStatus, TskTask, TskTime } from "../types";
import SearchableSelect from "../components/SearchableSelect";
import { MarkdownContent } from "../components/MarkdownContent";

interface TasksPageProps {
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); local selectors write back to it. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onLaunchRun: (params: {
    project_id?: string | null;
    repo_path?: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title: string;
  }) => Promise<void>;
  onOpenTerminal: (sessionId: string) => void;
}

const STATUSES: TskStatus[] = ["open", "ready", "started", "blocked", "review", "done"];

function fmtAt(t?: TskTime) {
  if (!t) return "";
  return new Date(t[0] * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Who an open block / review waits on, normalised to {kind, name}. */
function waitsOn(on?: string | null): { kind: "you" | "task" | "agent" | "other"; name: string } {
  if (!on || on === "you" || on === "me") return { kind: "you", name: "you" };
  const [k, ...rest] = on.split(":");
  const v = rest.join(":");
  if (k === "task") return { kind: "task", name: v };
  if (k === "agent") return { kind: "agent", name: v };
  if (k === "other") return { kind: "other", name: v };
  if (/^T?\d+$/i.test(on)) return { kind: "task", name: on.replace(/^T/i, "") };
  return { kind: "agent", name: on };
}

type Group = "needs" | "motion" | "deck" | "inbox";

/** Board language from the tsk guide: what needs the user, in motion, on deck, inbox. */
function groupOf(t: TskTask, liveNumbers: Set<number>): Group {
  if (t.status === "blocked" || t.status === "review") {
    const round = t.status === "blocked" ? t.block : t.review;
    const w = waitsOn(round?.on);
    if (w.kind === "you") return "needs";
    if (w.kind === "task") return liveNumbers.has(Number(w.name)) ? "motion" : "needs";
    return "motion";
  }
  if (t.status === "started") return "motion";
  if (t.status === "ready") return "deck";
  return "inbox";
}

const GROUPS: { key: Group; label: string; icon: typeof Inbox; tone: string }[] = [
  { key: "needs", label: "Needs me", icon: AlertTriangle, tone: "text-amber-300" },
  { key: "motion", label: "In motion", icon: Play, tone: "text-emerald-300" },
  { key: "deck", label: "On deck", icon: ListChecks, tone: "text-indigo-300" },
  { key: "inbox", label: "Inbox", icon: Inbox, tone: "text-zinc-300" },
];

const STATUS_TONE: Record<string, string> = {
  open: "border-zinc-700 bg-zinc-800 text-zinc-300",
  ready: "border-indigo-500/30 bg-indigo-500/10 text-indigo-300",
  started: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  blocked: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  review: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  done: "border-zinc-700 bg-zinc-800/60 text-zinc-500",
};

function StatusPill({ status }: { status: string }) {
  return (
    <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_TONE[status] ?? STATUS_TONE.open}`}>
      {status}
    </span>
  );
}

function projectLabel(p?: string | null) {
  if (!p) return "desk";
  return p.split("/").pop() || p;
}

function TaskRow({ t, active, onClick }: { t: TskTask; active: boolean; onClick: () => void }) {
  const summary =
    t.status === "blocked"
      ? t.block?.why || t.block?.needs
      : t.status === "review"
        ? t.review?.done
        : t.notes?.split("\n")[0];
  const w = t.status === "blocked" ? waitsOn(t.block?.on) : t.status === "review" ? waitsOn(t.review?.on) : null;
  return (
    <button
      onClick={onClick}
      className={`w-full min-h-11 md:min-h-0 rounded-lg border px-3 py-2 text-left transition-colors ${
        active ? "border-indigo-500/40 bg-indigo-500/10" : "border-zinc-800 bg-zinc-900/50 hover:bg-zinc-900"
      }`}
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-[11px] font-semibold text-indigo-300">T{t.number}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-100">{t.title}</span>
        <StatusPill status={t.status} />
      </div>
      {summary && <div className="mt-1 truncate text-[11px] text-zinc-400">{summary}</div>}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-500">
        <span>{projectLabel(t.project)}</span>
        {t.thread && <span>#{t.thread}</span>}
        {t.assignee && <span>@{t.assignee}</span>}
        {(t.steps_total ?? 0) > 0 && (
          <span>
            steps {t.steps_done ?? 0}/{t.steps_total}
          </span>
        )}
        {t.due && <span>due {t.due}</span>}
        {w && w.kind !== "you" && <span className="text-zinc-400">waits on {w.kind === "task" ? `T${w.name}` : w.name}</span>}
        {t.dispatch && <span className="text-emerald-400">dispatched{t.dispatch.host ? ` · ${t.dispatch.host}` : ""}</span>}
        {(t.after ?? []).some((a) => !a.done) && (
          <span>after {(t.after ?? []).filter((a) => !a.done).map((a) => `T${a.task}`).join(", ")}</span>
        )}
      </div>
    </button>
  );
}

function TaskDetail({
  taskId,
  onClose,
  onChanged,
  ptySessions,
  onOpenTerminal,
  onRunInWorkbench,
}: {
  taskId: number;
  onClose: () => void;
  onChanged: () => void;
  ptySessions: PtySessionInfo[];
  onOpenTerminal: (sid: string) => void;
  onRunInWorkbench: (t: TskTask) => Promise<void>;
}) {
  const qc = useQueryClient();
  const { data: t, refetch, isLoading, error } = useQuery({
    queryKey: ["tsk-task", taskId],
    queryFn: () => api.getTskTask(taskId),
    refetchInterval: 8000,
  });
  const [reply, setReply] = useState("");
  const [send, setSend] = useState(true);
  const [stepDraft, setStepDraft] = useState("");
  const [assignee, setAssignee] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return; // reply / dispatch / steps are not safe to repeat: never double-submit
    setBusy(true);
    setErr("");
    try {
      await fn();
      await refetch();
      onChanged();
      qc.invalidateQueries({ queryKey: ["tsk-tasks"] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "tsk refused the change");
    } finally {
      setBusy(false);
    }
  };

  if (isLoading || !t) {
    return (
      <div className="p-4 sm:p-5 text-xs text-zinc-500">
        {error ? (error as Error).message : "Loading task…"}
      </div>
    );
  }

  const block = t.status === "blocked" ? t.block : null;
  const review = t.status === "review" ? t.review : null;
  const dispatchSession = t.dispatch?.session ? String(t.dispatch.session) : null;
  const attachable = dispatchSession && ptySessions.find((s) => s.id === dispatchSession || s.name === dispatchSession);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-2 border-b border-zinc-800 px-4 py-3">
        <button onClick={onClose} className="lg:hidden inline-flex min-h-10 shrink-0 items-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-900 pl-1.5 pr-2.5 text-xs text-zinc-300">
          <ChevronLeft className="h-4 w-4" /> Back
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-indigo-300">T{t.number}</span>
            <StatusPill status={t.status} />
            <span className="font-mono text-[10px] text-zinc-500">{projectLabel(t.project)}</span>
            {t.thread && <span className="font-mono text-[10px] text-zinc-500">#{t.thread}</span>}
          </div>
          <h3 className="mt-1 break-words text-sm font-semibold text-zinc-100">{t.title}</h3>
        </div>
        <button onClick={onClose} className="hidden lg:block rounded p-1 text-zinc-400 hover:bg-zinc-800">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
        {err && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span className="break-words">{err}</span>
          </div>
        )}

        {/* Open block: the agent's question */}
        {block && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-amber-300">
              <span className="font-semibold uppercase tracking-wider">Blocked · waits on {waitsOn(block.on).name}</span>
              <span className="text-zinc-500">
                {block.by ? `by ${block.by}` : ""} {fmtAt(block.at)}
              </span>
            </div>
            {block.why && <div className="text-sm text-zinc-100">{block.why}</div>}
            {block.needs && <div className="text-xs text-zinc-400">Needs: {block.needs}</div>}
            {(block.replies ?? []).map((r, i) => (
              <div key={i} className="rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1 text-xs text-zinc-300">
                <span className="text-zinc-500">{r.by}:</span> {r.text}
              </div>
            ))}
            {(block.options ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {block.options!.map((o) => (
                  <button
                    key={o}
                    disabled={busy}
                    onClick={() => act(() => api.replyTskTask(t.number, { text: o, send, resume: true }))}
                    className="min-h-10 md:min-h-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                    title="Answer with this option and unblock"
                  >
                    {o}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Open review: what was done and what to check */}
        {review && (
          <div className="rounded-xl border border-cyan-500/40 bg-cyan-500/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-300">
              <span className="font-semibold uppercase tracking-wider">
                Review round {review.round ?? 1} · on {waitsOn(review.on).name}
              </span>
              <span className="text-zinc-500">{fmtAt(review.at)}</span>
            </div>
            {review.done && <div className="text-sm text-zinc-100">{review.done}</div>}
            {(review.checks ?? []).length > 0 && (
              <div className="space-y-1">
                {review.checks!.map((c, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs">
                    {c.state === "passed" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : c.state === "failed" ? (
                      <XCircle className="h-3.5 w-3.5 text-rose-400" />
                    ) : (
                      <Circle className="h-3.5 w-3.5 text-zinc-500" />
                    )}
                    <span className="min-w-0 flex-1 text-zinc-200">{c.text}</span>
                    {(["passed", "failed", "open"] as const).map((st) => (
                      <button
                        key={st}
                        disabled={busy || c.state === st}
                        onClick={() => act(() => api.setTskCheck(t.number, i + 1, st))}
                        className="min-h-8 md:min-h-0 rounded border border-zinc-700 px-2 md:px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {review.next && <div className="text-xs text-zinc-400">Next: {review.next}</div>}
            {(review.feedback ?? []).map((r, i) => (
              <div key={i} className="rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1 text-xs text-zinc-300">
                <span className="text-zinc-500">{r.by}:</span> {r.text}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                disabled={busy}
                onClick={() => act(() => api.updateTskStatus(t.number, "done"))}
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <ThumbsUp className="h-3 w-3" /> Approve (done)
              </button>
            </div>
          </div>
        )}

        {/* Reply box: block answer or review feedback */}
        {(block || review) && (
          <div className="space-y-1.5">
            <VoiceTextarea
              value={reply}
              onValueChange={setReply}
              rows={2}
              placeholder={block ? "Answer the question…" : "Feedback for the agent…"}
              className="w-full min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-500"
            />
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-[11px] text-zinc-400" title="tsk reply --send: also type it into the running agent">
                <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> send to agent
              </label>
              <div className="flex-1" />
              <button
                disabled={busy || !reply.trim()}
                onClick={() => act(async () => {
                  await api.replyTskTask(t.number, { text: reply, send });
                  setReply("");
                })}
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                title="Add a reply; the status stays"
              >
                <Send className="h-3 w-3" /> Reply
              </button>
              <button
                disabled={busy || !reply.trim()}
                onClick={() => act(async () => {
                  await api.replyTskTask(t.number, { text: reply, send, resume: true });
                  setReply("");
                })}
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {block ? (
                  <>
                    <Play className="h-3 w-3" /> Answer & unblock
                  </>
                ) : (
                  <>
                    <Undo2 className="h-3 w-3" /> Send back
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Status & dispatch */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-zinc-400">Status</span>
            <Select
              value={t.status}
              disabled={busy}
              onChange={(e) => act(() => api.updateTskStatus(t.number, e.target.value))}
              className="min-h-10 md:min-h-0 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-200"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <span className="text-[11px] text-zinc-400">Assignee</span>
            <input
              value={assignee ?? t.assignee ?? ""}
              onChange={(e) => setAssignee(e.target.value)}
              onBlur={() => {
                if (assignee === null || assignee === (t.assignee ?? "")) return;
                const v = assignee.trim();
                act(() => api.editTskTask(t.number, v ? { assignee: v } : { unassign: true })).then(() => setAssignee(null));
              }}
              placeholder="agent profile, me, or a name"
              className="w-full sm:w-40 min-h-10 md:min-h-0 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-200"
            />
            {t.assignee_kind && <span className="font-mono text-[10px] text-zinc-500">{t.assignee_kind}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={busy || !t.assignee || !t.project || t.status === "done"}
              onClick={() => act(() => api.dispatchTskTask(t.number, { again: Boolean(t.dispatch) }))}
              className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              title={
                !t.assignee
                  ? "Assign an agent profile first"
                  : !t.project
                    ? "Dispatch needs a Git project (desk tasks can't be dispatched)"
                    : "tsk dispatch: the assignee's agent in its own worktree (Herdr workspace or Rex tab)"
              }
            >
              <Rocket className="h-3 w-3" /> {t.dispatch ? "Relaunch agent" : "Dispatch agent"}
            </button>
            <button
              disabled={busy}
              onClick={() => act(() => onRunInWorkbench(t))}
              className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
              title="Start a Workbench run on this task instead of tsk dispatch"
            >
              <Play className="h-3 w-3" /> Workbench run
            </button>
          </div>
          {t.dispatch && (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
              <span>
                dispatched on {t.dispatch.host || "?"}
                {dispatchSession ? ` · ${dispatchSession}` : ""}
              </span>
              {attachable ? (
                <button
                  onClick={() => onOpenTerminal(attachable.id)}
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-800"
                >
                  <TerminalIcon className="h-3 w-3" /> Open session
                </button>
              ) : (
                dispatchSession && (
                  <span className="text-zinc-600">
                    {t.dispatch.host === "rex" ? "Rex tab (open it in Rex)" : "not a live Herdr terminal"}
                  </span>
                )
              )}
            </div>
          )}
        </div>

        {t.notes && (
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Notes</div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 text-xs">
              <MarkdownContent content={t.notes} />
            </div>
          </div>
        )}

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Steps {t.steps_total ? `(${t.steps_done ?? 0}/${t.steps_total})` : ""}
          </div>
          <div className="space-y-1">
            {(t.steps ?? []).map((s) => (
              <button
                key={s.short_id}
                disabled={busy}
                onClick={() => act(() => api.updateTskStep(t.number, "toggle", s.short_id))}
                className="flex w-full min-h-10 md:min-h-0 items-center gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-zinc-900"
              >
                {s.done ? <CheckSquare className="h-3.5 w-3.5 text-emerald-400" /> : <Square className="h-3.5 w-3.5 text-zinc-500" />}
                <span className={s.done ? "text-zinc-500 line-through" : "text-zinc-200"}>{s.text}</span>
              </button>
            ))}
            <div className="flex gap-1.5">
              <input
                value={stepDraft}
                onChange={(e) => setStepDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && stepDraft.trim()) {
                    const v = stepDraft.trim();
                    act(async () => {
                      await api.updateTskStep(t.number, "add", v);
                      setStepDraft("");
                    });
                  }
                }}
                placeholder="+ Add step (your plan, not the agent's bookkeeping)"
                className="flex-1 min-w-0 min-h-10 md:min-h-0 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
              />
            </div>
          </div>
        </div>

        {(t.activity ?? []).length > 0 && (
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Activity</div>
            <div className="space-y-0.5 font-mono text-[10.5px] text-zinc-400">
              {t.activity!.slice(0, 25).map((a, i) => (
                <div key={i} className="flex gap-2">
                  <span className="shrink-0 text-zinc-600">{fmtAt(a.at)}</span>
                  <span className="shrink-0 text-zinc-300">{a.by}</span>
                  <span>{a.kind.replace(/_/g, " ")}</span>
                  {a.detail && "from" in a.detail && (
                    <span className="text-zinc-500">
                      {String(a.detail.from)} → {String(a.detail.to)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TasksPage({ projects, selectedProjectId, onSelectProjectId, defaultEngine, defaultPermissionMode, onLaunchRun, onOpenTerminal }: TasksPageProps) {
  const qc = useQueryClient();
  // "" = every project and the desk, "desk", or a project path
  // Follows the global project when it is a code repo; "Everything live" / "Desk" are local overrides.
  const globalRepo = projects.find((p) => p.id === selectedProjectId && p.kind === "repo");
  const [scope, setScope] = useFollow(globalRepo?.path ?? "");
  const [thread, setThread] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [newProject, setNewProject] = useFollow(globalRepo?.path ?? "");
  const [newThread, setNewThread] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const [showAdd, setShowAdd] = useState(false);

  // jev suggestions prefill only fields the user has not touched; `suggested` marks them.
  const touched = useRef({ notes: false, project: false, thread: false });
  const [suggested, setSuggested] = useState<{ project?: number; thread?: number }>({});

  // A task prefilled from another page (a meeting note): open the form with it.
  useEffect(() => {
    const apply = () => {
      const d = takeTaskDraft();
      if (!d) return;
      const proj = d.projectId ? projects.find((p) => p.id === d.projectId && p.kind === "repo") : undefined;
      setNewTitle(d.title);
      setNewNotes(d.notes ?? "");
      touched.current = { notes: Boolean(d.notes), project: Boolean(proj), thread: false };
      if (proj) setNewProject(proj.path);
      setSuggested({});
      setShowAdd(true);
    };
    apply();
    return onTaskDraft(apply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects]);

  // Ask jev for a project/thread once the title stops changing for 600 ms.
  useEffect(() => {
    if (!showAdd || newTitle.trim().length < 4) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await api.suggestTskTask({ title: newTitle.trim(), notes: newNotes.trim() || undefined });
        const sg = res.suggestion;
        if (cancelled || !sg) return;
        const next: { project?: number; thread?: number } = {};
        if (sg.project && !touched.current.project && projects.some((p) => p.path === sg.project)) {
          setNewProject(sg.project);
          next.project = sg.project_confidence ?? 0;
        }
        if (sg.thread && !touched.current.thread) {
          setNewThread(sg.thread);
          next.thread = sg.thread_confidence ?? 0;
        }
        if (next.project !== undefined || next.thread !== undefined) setSuggested((prev) => ({ ...prev, ...next }));
      } catch {
        /* advisory: ignore */
      }
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newTitle, showAdd]);

  const live = useQuery({
    queryKey: ["tsk-tasks", "all", scope, thread],
    queryFn: () => api.listTskTasks("all", scope || undefined, thread || undefined),
    refetchInterval: 10000,
  });
  const done = useQuery({
    queryKey: ["tsk-tasks", "done", scope, thread],
    queryFn: () => api.listTskTasks("done", scope || undefined, thread || undefined),
    enabled: showDone,
  });
  const { data: ptySessions = [] } = useQuery({
    queryKey: ["pty-sessions"],
    queryFn: api.listPtySessions,
    refetchInterval: 15000,
  });

  const tasks = live.data ?? [];
  const liveNumbers = useMemo(() => new Set(tasks.filter((t) => t.status !== "done").map((t) => t.number)), [tasks]);
  const grouped = useMemo(() => {
    const g: Record<Group, TskTask[]> = { needs: [], motion: [], deck: [], inbox: [] };
    for (const t of tasks) if (t.status !== "done") g[groupOf(t, liveNumbers)].push(t);
    return g;
  }, [tasks, liveNumbers]);
  const threads = useMemo(() => [...new Set(tasks.map((t) => t.thread).filter(Boolean) as string[])].sort(), [tasks]);

  const handleAdd = async () => {
    if (!newTitle.trim()) return;
    setAdding(true);
    setAddError("");
    try {
      await api.createTskTask({
        title: newTitle.trim(),
        notes: newNotes.trim() || undefined,
        project: newProject || undefined,
        desk: !newProject,
        thread: newThread.trim() || undefined,
      });
      setNewTitle("");
      setNewNotes("");
      setNewThread("");
      setSuggested({});
      touched.current = { notes: false, project: false, thread: false };
      setShowAdd(false);
      qc.invalidateQueries({ queryKey: ["tsk-tasks"] });
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "Failed to add task");
    } finally {
      setAdding(false);
    }
  };

  const runInWorkbench = async (t: TskTask) => {
    const proj = projects.find((p) => t.project && (p.path === t.project || p.path.endsWith(`/${t.project}`)));
    await onLaunchRun({
      project_id: proj?.id ?? null,
      prompt:
        `Work on tsk task T${t.number}: ${t.title}\n\n${t.notes || ""}\n\n` +
        `Follow the tsk workflow: read it with \`tsk list T${t.number} --json\`, start it with \`tsk status T${t.number} started --no-dispatch\`, ` +
        `and hand back with \`tsk status T${t.number} review --done … --check …\` or block with \`tsk status T${t.number} blocked --why …\`.`,
      engine: defaultEngine,
      permission_mode: defaultPermissionMode,
      title: `tsk T${t.number}: ${t.title}`,
    });
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-3 sm:px-6 py-3">
        <div>
          <h1 className="text-base font-semibold text-zinc-100">Tasks</h1>
          <p className="text-xs text-zinc-400">
            Your <code className="text-zinc-300">tsk</code> board: answer blocks, review hand-backs, dispatch agents.
          </p>
        </div>
        <div className="flex w-full sm:w-auto flex-wrap items-center gap-2">
          <SearchableSelect
            value={scope}
            onChange={(v) => {
              setScope(v);
              const proj = projects.find((p) => p.path === v);
              if (proj) onSelectProjectId(proj.id);
            }}
            size="sm"
            searchPlaceholder="Search projects…"
            className="w-full sm:w-48"
            options={[
              { value: "", label: "Everything live" },
              { value: "desk", label: "Desk" },
              ...projects.filter((p) => p.kind === "repo").map((p) => ({ value: p.path, label: p.name, hint: p.path })),
            ]}
          />
          <Select
            value={thread}
            onChange={(e) => setThread(e.target.value)}
            className="min-h-10 md:min-h-0 min-w-0 flex-1 sm:flex-none rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200"
          >
            <option value="">All threads</option>
            {threads.map((t) => (
              <option key={t} value={t}>
                #{t}
              </option>
            ))}
          </Select>
          <button
            onClick={() => live.refetch()}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 md:p-1.5 text-zinc-400 hover:text-zinc-200"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${live.isFetching ? "animate-spin" : ""}`} />
          </button>
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" /> Task
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className={`${selected ? "hidden lg:block" : ""} flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 md:p-6 space-y-5`}>
          {showAdd && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
              <input
                autoFocus
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleAdd()}
                placeholder="Task title"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
              />
              <VoiceTextarea
                value={newNotes}
                onValueChange={(next) => {
                  touched.current.notes = true;
                  setNewNotes(next);
                }}
                rows={2}
                placeholder="Notes (optional)"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-500"
              />
              <div className="flex flex-wrap items-center gap-2">
                <SearchableSelect
                  value={newProject}
                  onChange={(v) => {
                    touched.current.project = true;
                    setSuggested((x) => ({ ...x, project: undefined }));
                    setNewProject(v);
                  }}
                  size="sm"
                  className="w-full sm:w-56"
                  options={[
                    { value: "", label: "Desk (no project)" },
                    ...projects.filter((p) => p.kind === "repo").map((p) => ({ value: p.path, label: p.name, hint: p.path })),
                  ]}
                />
                <input
                  value={newThread}
                  onChange={(e) => {
                    touched.current.thread = true;
                    setSuggested((x) => ({ ...x, thread: undefined }));
                    setNewThread(e.target.value);
                  }}
                  placeholder="thread (optional)"
                  className="w-full sm:w-36 min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                />
                {(suggested.project !== undefined || suggested.thread !== undefined) && (
                  <span
                    className="text-[10px] italic text-zinc-500"
                    title={`jev ${[suggested.project, suggested.thread].filter((x) => x !== undefined).map((x) => (x as number).toFixed(2)).join(" / ")}`}
                  >
                    suggested {[suggested.project !== undefined && "project", suggested.thread !== undefined && "thread"].filter(Boolean).join(" + ")}
                  </span>
                )}
                <div className="flex-1" />
                <button
                  disabled={adding || !newTitle.trim()}
                  onClick={handleAdd}
                  className="min-h-10 md:min-h-0 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {adding ? "Adding…" : "Add"}
                </button>
              </div>
              {addError && <div className="text-xs text-rose-400">{addError}</div>}
            </div>
          )}

          {live.isError && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4" /> {(live.error as Error).message}
            </div>
          )}

          {GROUPS.map(({ key, label, icon: Icon, tone }) => (
            <div key={key} className="space-y-1.5">
              <div className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${tone}`}>
                <Icon className="h-3.5 w-3.5" /> {label} ({grouped[key].length})
              </div>
              {grouped[key].length === 0 ? (
                <div className="px-1 text-[11px] text-zinc-600">
                  {key === "needs" ? "Nothing waits on you." : "Empty."}
                </div>
              ) : (
                <div className="grid gap-1.5 xl:grid-cols-2">
                  {grouped[key].map((t) => (
                    <TaskRow key={t.id} t={t} active={selected === t.number} onClick={() => setSelected(t.number)} />
                  ))}
                </div>
              )}
            </div>
          ))}

          <div className="space-y-1.5">
            <button
              onClick={() => setShowDone((v) => !v)}
              className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 hover:text-zinc-300"
            >
              {showDone ? "▾" : "▸"} Done {done.data ? `(${done.data.length})` : ""}
            </button>
            {showDone && (
              <div className="grid gap-1.5 xl:grid-cols-2">
                {(done.data ?? []).slice(0, 50).map((t) => (
                  <TaskRow key={t.id} t={t} active={selected === t.number} onClick={() => setSelected(t.number)} />
                ))}
              </div>
            )}
          </div>
        </div>

        {selected != null && (
          <div className="w-full lg:w-[28rem] min-w-0 shrink-0 lg:border-l border-zinc-800 bg-zinc-950/60">
            <TaskDetail
              key={selected}
              taskId={selected}
              onClose={() => setSelected(null)}
              onChanged={() => live.refetch()}
              ptySessions={ptySessions}
              onOpenTerminal={onOpenTerminal}
              onRunInWorkbench={runInWorkbench}
            />
          </div>
        )}
      </div>
    </div>
  );
}
