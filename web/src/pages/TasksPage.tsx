// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useFollow } from "../lib/useFollow";
import { useTab, useUrlParam } from "../lib/urlState";
import { useListNav } from "../lib/shortcuts/useListNav";
import { onTaskDraft, takeTaskDraft } from "../lib/taskDraft";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Eye,
  Inbox,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Send,
  SlidersHorizontal,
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
import { PageHeader } from "../components/ui/PageHeader";
import { ProjectScopeToggle, type ProjectScopeValue } from "../components/ui/ProjectScope";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { Switch } from "../components/ui/Switch";
import { Time } from "../components/ui/Time";
import { EmptyState, ErrorState } from "../components/ui/ListState";
import { ListSkeleton } from "../components/ui/Skeleton";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { useConfirm } from "../lib/confirm";
import { useAgentLaunch } from "../lib/agentLaunch";
import { ReminderBadge, TaskReminders, nextReminderByTask, useTskReminders } from "../components/TaskReminders";
import type { TskReminder } from "../types";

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

function atMs(t?: TskTime) {
  return t ? t[0] * 1000 : null;
}

function localToday() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "status_changed" with from/to becomes "Status changed from review to started". */
function humanizeActivity(kind: string, detail?: Record<string, unknown> | null) {
  const base = kind.replace(/_/g, " ");
  const text = base.charAt(0).toUpperCase() + base.slice(1);
  if (detail && "from" in detail && "to" in detail) {
    return `${text} from ${String(detail.from)} to ${String(detail.to)}`;
  }
  return text;
}

const INPUT = "control w-full rounded-lg border border-line bg-surface px-2.5 text-caption text-fg outline-none focus:border-accent";
const BTN_PRIMARY =
  "control inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50";
const BTN_SECONDARY =
  "control inline-flex items-center gap-1 rounded-lg border border-line bg-raised px-2.5 text-caption text-fg hover:bg-line disabled:opacity-50";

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
  { key: "needs", label: "Needs me", icon: AlertTriangle, tone: "text-warning" },
  { key: "motion", label: "In motion", icon: Play, tone: "text-success" },
  { key: "deck", label: "On deck", icon: ListChecks, tone: "text-accent" },
  { key: "inbox", label: "Inbox", icon: Inbox, tone: "text-fg-muted" },
];

const STATUS_TONE: Record<string, string> = {
  open: "border-line bg-raised text-fg-muted",
  ready: "border-accent/30 bg-accent/10 text-accent",
  started: "border-success/30 bg-success/10 text-success",
  blocked: "border-warning/30 bg-warning/10 text-warning",
  review: "border-accent/30 bg-accent/10 text-accent",
  done: "border-line bg-raised/60 text-fg-muted",
};

const STATUS_ICON: Record<string, typeof Circle> = {
  open: Circle,
  ready: ListChecks,
  started: Play,
  blocked: AlertTriangle,
  review: Eye,
  done: CheckCircle2,
};

function StatusPill({ status }: { status: string }) {
  const Icon = STATUS_ICON[status] ?? Circle;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption font-medium ${STATUS_TONE[status] ?? STATUS_TONE.open}`}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

function projectLabel(p?: string | null) {
  if (!p) return "desk";
  return p.split("/").pop() || p;
}

function TaskRow({ t, active, onClick, reminder, rowProps }: { t: TskTask; active: boolean; onClick: () => void; reminder?: TskReminder; rowProps?: Record<string, string | undefined> }) {
  const summary =
    t.status === "blocked"
      ? t.block?.why || t.block?.needs
      : t.status === "review"
        ? t.review?.done
        : t.notes?.split("\n")[0];
  const w = t.status === "blocked" ? waitsOn(t.block?.on) : t.status === "review" ? waitsOn(t.review?.on) : null;
  const overdue = Boolean(t.due) && t.status !== "done" && /^\d{4}-\d{2}-\d{2}/.test(t.due!) && t.due!.slice(0, 10) < localToday();
  return (
    <button
      {...rowProps}
      onClick={onClick}
      className={`hit-target w-full rounded-lg border px-3 py-2 text-left transition-colors ${
        active ? "border-accent/40 bg-accent/10" : "border-line bg-raised/50 hover:bg-raised"
      }`}
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-caption font-semibold text-accent">T{t.number}</span>
        <span className="min-w-0 flex-1 truncate text-caption font-medium text-fg" title={t.title}>
          {t.title}
        </span>
        <StatusPill status={t.status} />
      </div>
      {summary && <div className="mt-1 truncate text-caption text-fg-muted">{summary}</div>}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-caption text-fg-muted">
        <span>{projectLabel(t.project)}</span>
        {t.thread && <span>#{t.thread}</span>}
        {t.assignee && <span>@{t.assignee}</span>}
        {(t.steps_total ?? 0) > 0 && (
          <span>
            steps {t.steps_done ?? 0}/{t.steps_total}
          </span>
        )}
        {t.due && (
          <span className={overdue ? "inline-flex items-center gap-1 font-semibold text-warning" : ""}>
            {overdue && <AlertTriangle className="h-3 w-3" aria-hidden />}
            {overdue ? "overdue " : "due "}
            {t.due}
          </span>
        )}
        {reminder && <ReminderBadge r={reminder} />}
        {w && w.kind !== "you" && <span>waits on {w.kind === "task" ? `T${w.name}` : w.name}</span>}
        {t.dispatch && <span className="text-success">dispatched{t.dispatch.host ? ` · ${t.dispatch.host}` : ""}</span>}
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
  permissionMode,
}: {
  taskId: number;
  onClose: () => void;
  onChanged: () => void;
  ptySessions: PtySessionInfo[];
  onOpenTerminal: (sid: string) => void;
  onRunInWorkbench: (t: TskTask) => Promise<void>;
  permissionMode: PermissionMode;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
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
      <div className="p-4 sm:p-5 text-caption text-fg-muted">
        {error ? (error as Error).message : "Loading task…"}
      </div>
    );
  }

  const block = t.status === "blocked" ? t.block : null;
  const review = t.status === "review" ? t.review : null;
  const dispatchSession = t.dispatch?.session ? String(t.dispatch.session) : null;
  const attachable = dispatchSession && ptySessions.find((s) => s.id === dispatchSession || s.name === dispatchSession);
  const dispatchReason = !t.assignee
    ? "Assign an agent profile to dispatch this task."
    : !t.project
      ? "Dispatch needs a Git project; desk tasks can't be dispatched."
      : t.status === "done"
        ? "This task is done."
        : "";

  const dispatch = async () => {
    const who = t.assignee ?? "the assignee";
    const ok = await confirm({
      title: `Dispatch T${t.number}`,
      target: t.title,
      body: `Starts ${who}'s agent in its own worktree. Its permission mode comes from the ${who} tsk profile.`,
      confirmLabel: t.dispatch ? "Relaunch" : "Dispatch",
      onConfirm: () => api.dispatchTskTask(t.number, { again: Boolean(t.dispatch) }),
    });
    if (ok) await act(async () => undefined);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div className="lg:hidden">
          <IconButton label="Back to list" onClick={onClose} className="border border-line bg-raised">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-caption font-semibold text-accent">T{t.number}</span>
            <StatusPill status={t.status} />
            <span className="font-mono text-caption text-fg-muted">{projectLabel(t.project)}</span>
            {t.thread && <span className="font-mono text-caption text-fg-muted">#{t.thread}</span>}
          </div>
          <h3 className="mt-1 break-words text-body font-semibold text-fg">{t.title}</h3>
        </div>
        <div className="hidden lg:block">
          <IconButton label="Close task" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
        {err && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> <span className="break-words">{err}</span>
          </div>
        )}

        {/* Open block: the agent's question */}
        {block && (
          <div className="rounded-xl border border-warning/40 bg-warning/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-caption text-warning">
              <span className="font-semibold">Blocked · waits on {waitsOn(block.on).name}</span>
              <span className="text-fg-muted">
                {block.by ? `by ${block.by} ` : ""}
                {atMs(block.at) != null && <Time value={atMs(block.at)} />}
              </span>
            </div>
            {block.why && <div className="text-body text-fg">{block.why}</div>}
            {block.needs && <div className="text-caption text-fg-muted">Needs: {block.needs}</div>}
            {(block.replies ?? []).map((r, i) => (
              <div key={i} className="rounded border border-line bg-surface/60 px-2 py-1 text-caption text-fg">
                <span className="text-fg-muted">{r.by}:</span> {r.text}
              </div>
            ))}
            {(block.options ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {block.options!.map((o) => (
                  <button
                    key={o}
                    disabled={busy}
                    onClick={() => act(() => api.replyTskTask(t.number, { text: o, send, resume: true }))}
                    className="control rounded-lg border border-warning/40 bg-warning/10 px-2.5 text-caption text-warning hover:bg-warning/20 disabled:opacity-50"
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
          <div className="rounded-xl border border-accent/40 bg-accent/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-caption text-accent">
              <span className="font-semibold">
                Review round {review.round ?? 1} · on {waitsOn(review.on).name}
              </span>
              <span className="text-fg-muted">{atMs(review.at) != null && <Time value={atMs(review.at)} />}</span>
            </div>
            {review.done && <div className="text-body text-fg">{review.done}</div>}
            {(review.checks ?? []).length > 0 && (
              <div className="space-y-1">
                {review.checks!.map((c, i) => (
                  <div key={i} className="flex items-center gap-2 text-caption">
                    {c.state === "passed" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden />
                    ) : c.state === "failed" ? (
                      <XCircle className="h-3.5 w-3.5 text-danger" aria-hidden />
                    ) : (
                      <Circle className="h-3.5 w-3.5 text-fg-muted" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 text-fg">{c.text}</span>
                    {(["passed", "failed", "open"] as const).map((st) => (
                      <button
                        key={st}
                        disabled={busy || c.state === st}
                        onClick={() => act(() => api.setTskCheck(t.number, i + 1, st))}
                        className="control rounded border border-line px-2 text-caption text-fg hover:bg-line disabled:opacity-40"
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {review.next && <div className="text-caption text-fg-muted">Next: {review.next}</div>}
            {(review.feedback ?? []).map((r, i) => (
              <div key={i} className="rounded border border-line bg-surface/60 px-2 py-1 text-caption text-fg">
                <span className="text-fg-muted">{r.by}:</span> {r.text}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} onClick={() => act(() => api.updateTskStatus(t.number, "done"))} className={BTN_PRIMARY}>
                <ThumbsUp className="h-3 w-3" aria-hidden /> Approve (done)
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
              aria-label={block ? "Answer" : "Feedback"}
              placeholder={block ? "Answer the question…" : "Feedback for the agent…"}
              className={INPUT}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Switch
                checked={send}
                onChange={setSend}
                label="Send to agent"
                description="Also type it into the running agent (tsk reply --send)"
              />
              <div className="flex-1" />
              <button
                disabled={busy || !reply.trim()}
                onClick={() => act(async () => {
                  await api.replyTskTask(t.number, { text: reply, send });
                  setReply("");
                })}
                className={BTN_SECONDARY}
                title="Add a reply; the status stays"
              >
                <Send className="h-3 w-3" aria-hidden /> Reply
              </button>
              <button
                disabled={busy || !reply.trim()}
                onClick={() => act(async () => {
                  await api.replyTskTask(t.number, { text: reply, send, resume: true });
                  setReply("");
                })}
                className={BTN_PRIMARY}
              >
                {block ? (
                  <>
                    <Play className="h-3 w-3" aria-hidden /> Answer & unblock
                  </>
                ) : (
                  <>
                    <Undo2 className="h-3 w-3" aria-hidden /> Send back
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Status & dispatch */}
        <div className="rounded-xl border border-line bg-raised/50 p-3 space-y-2.5">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Status">
              <Select
                value={t.status}
                disabled={busy}
                onChange={(e) => act(() => api.updateTskStatus(t.number, e.target.value))}
                className="rounded border border-line bg-surface px-1.5 text-caption text-fg"
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Assignee" className="min-w-0 flex-1 basis-56">
              <input
                value={assignee ?? t.assignee ?? ""}
                onChange={(e) => setAssignee(e.target.value)}
                onBlur={() => {
                  if (assignee === null || assignee === (t.assignee ?? "")) return;
                  const v = assignee.trim();
                  act(() => api.editTskTask(t.number, v ? { assignee: v } : { unassign: true })).then(() => setAssignee(null));
                }}
                placeholder="agent profile, me, or a name"
                className="control w-full rounded border border-line bg-surface px-1.5 text-caption text-fg"
              />
            </Field>
            {t.assignee_kind && <span className="pb-2 font-mono text-caption text-fg-muted">{t.assignee_kind}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button disabled={busy || Boolean(dispatchReason)} onClick={dispatch} className={BTN_PRIMARY}>
              <Rocket className="h-3 w-3" aria-hidden /> {t.dispatch ? "Relaunch agent" : "Dispatch agent"}
            </button>
            <button
              disabled={busy}
              onClick={() => act(() => onRunInWorkbench(t))}
              className={BTN_SECONDARY}
              title="Start a Workbench run on this task instead of tsk dispatch"
            >
              <Play className="h-3 w-3" aria-hidden /> Workbench run
            </button>
            <PermissionModeChip mode={permissionMode} />
          </div>
          {dispatchReason && <p className="text-caption text-fg-muted">{dispatchReason}</p>}
          {t.dispatch && (
            <div className="flex flex-wrap items-center gap-2 font-mono text-caption text-fg-muted">
              <span>
                dispatched on {t.dispatch.host || "?"}
                {dispatchSession ? ` · ${dispatchSession}` : ""}
              </span>
              {attachable ? (
                <button onClick={() => onOpenTerminal(attachable.id)} className="control inline-flex items-center gap-1 rounded border border-line bg-raised px-1.5 text-caption text-fg hover:bg-line">
                  <TerminalIcon className="h-3 w-3" aria-hidden /> Open session
                </button>
              ) : (
                dispatchSession && (
                  <span>{t.dispatch.host === "rex" ? "Rex tab (open it in Rex)" : "not a live Herdr terminal"}</span>
                )
              )}
            </div>
          )}
        </div>

        <TaskReminders taskNumber={t.number} disabled={t.status === "done"} />

        {t.notes && (
          <div>
            <div className="mb-1 text-caption font-semibold text-fg-muted">Notes</div>
            <div className="border-l-2 border-line pl-3 text-caption">
              <MarkdownContent content={t.notes} />
            </div>
          </div>
        )}

        <div>
          <div className="mb-1 text-caption font-semibold text-fg-muted">
            Steps {t.steps_total ? `(${t.steps_done ?? 0}/${t.steps_total})` : ""}
          </div>
          <div className="space-y-1">
            {(t.steps ?? []).map((s) => (
              <button
                key={s.short_id}
                disabled={busy}
                onClick={() => act(() => api.updateTskStep(t.number, "toggle", s.short_id))}
                className="hit-target flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-caption hover:bg-raised"
              >
                {s.done ? <CheckSquare className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden /> : <Square className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />}
                <span className={s.done ? "text-fg-muted line-through" : "text-fg"}>{s.text}</span>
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
                aria-label="Add step"
                placeholder="+ Add step"
                className="control min-w-0 flex-1 rounded border border-line bg-surface px-2 text-caption text-fg"
              />
            </div>
          </div>
        </div>

        {(t.activity ?? []).length > 0 && (
          <div>
            <div className="mb-1 text-caption font-semibold text-fg-muted">Activity</div>
            <div className="space-y-0.5 text-caption text-fg-muted">
              {t.activity!.slice(0, 25).map((a, i) => (
                <div key={i} className="flex flex-wrap gap-x-2">
                  <span className="shrink-0">{atMs(a.at) != null && <Time value={atMs(a.at)} />}</span>
                  <span className="shrink-0 text-fg">{a.by}</span>
                  <span>{humanizeActivity(a.kind, a.detail)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TasksPage({ projects, selectedProjectId, defaultEngine, defaultPermissionMode, onOpenTerminal }: TasksPageProps) {
  const qc = useQueryClient();
  const launch = useAgentLaunch();
  // "This project" is the global project when it is a code repo; "All projects" (every project and the desk)
  // is a local choice that never writes back to the global project.
  const globalRepo = projects.find((p) => p.id === selectedProjectId && p.kind === "repo");
  const [scopeChoice, setScopeChoice] = useState<ProjectScopeValue>("project");
  const effectiveScope: ProjectScopeValue = globalRepo ? scopeChoice : "all";
  const scope = effectiveScope === "project" && globalRepo ? globalRepo.path : "";
  const scopeReason = "This project is unavailable: the selected project is not a code repository.";
  const [showFilters, setShowFilters] = useState(false);
  const [thread, setThread] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [taskParam, setTaskParam] = useUrlParam("task");
  const selected = useMemo(() => {
    if (!taskParam) return null;
    const n = Number(taskParam);
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [taskParam]);
  const setSelected = (next: number | null) => setTaskParam(next === null ? null : String(next));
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
  });
  const { data: reminders } = useTskReminders();
  const reminderByTask = useMemo(() => nextReminderByTask(reminders), [reminders]);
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
    const prompt =
      `Work on tsk task T${t.number}: ${t.title}\n\n${t.notes || ""}\n\n` +
      `Follow the tsk workflow: read it with \`tsk list T${t.number} --json\`, start it with \`tsk status T${t.number} started --no-dispatch\`, ` +
      `and hand back with \`tsk status T${t.number} review --done … --check …\` or block with \`tsk status T${t.number} blocked --why …\`.`;
    const title = `tsk T${t.number}: ${t.title}`;
    await launch({
      title,
      mode: defaultPermissionMode,
      skillOrPrompt: prompt,
      engine: defaultEngine,
      repo: proj?.path ?? t.project ?? undefined,
      start: async () => {
        const run = await api.createRun({
          project_id: proj?.id ?? null,
          prompt,
          engine: defaultEngine,
          permission_mode: defaultPermissionMode,
          title,
        });
        qc.invalidateQueries({ queryKey: ["runs"] });
        return run;
      },
    });
  };

  const sortByNumber = (list: TskTask[]) => [...list].sort((a, b) => a.number - b.number);
  const emptyBoard = !live.isLoading && !live.isError && tasks.filter((t) => t.status !== "done").length === 0;
  // Visual order: each shown group by task number, then the Done list when expanded.
  // Uncontrolled: j/k only move the cursor; Enter / o opens the detail pane like a click.
  const isActive = useTab() === "tasks";
  const navTasks = useMemo(() => {
    const out: TskTask[] = [];
    if (!emptyBoard && !live.isLoading && !live.isError) for (const { key } of GROUPS) out.push(...sortByNumber(grouped[key]));
    if (showDone) out.push(...sortByNumber(done.data ?? []).slice(0, 50));
    return out;
  }, [emptyBoard, live.isLoading, live.isError, grouped, showDone, done.data]);
  const { rowProps } = useListNav({
    listKey: "tasks",
    items: navTasks,
    getId: (t) => String(t.number),
    enabled: isActive,
    onOpen: (id) => setSelected(Number(id)),
    onBack: () => {
      if (selected === null) return false;
      setSelected(null);
    },
  });
  const listCls = (n: number) => `grid gap-1.5 ${n > 1 ? "xl:grid-cols-2" : ""}`;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 border-b border-line px-3 py-3 sm:px-6 md:pb-4 md:pt-6">
        <PageHeader
          title="Tasks"
          subtitle={
            <>
              Your <code className="text-fg">tsk</code> board: answer blocks, review hand-backs, dispatch agents.
            </>
          }
          actions={
            <>
              <button
                type="button"
                aria-expanded={showFilters}
                onClick={() => setShowFilters((v) => !v)}
                className="control inline-flex items-center gap-1 rounded-lg border border-line bg-raised px-2.5 text-caption text-fg sm:hidden"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden /> Filters
              </button>
              <div className={`${showFilters ? "flex" : "hidden"} w-full items-center gap-2 sm:flex sm:w-auto`}>
                <label htmlFor="tasks-thread-filter" className="visually-hidden">
                  Thread
                </label>
                <Select
                  id="tasks-thread-filter"
                  value={thread}
                  onChange={(e) => setThread(e.target.value)}
                  className="min-w-0 flex-1 sm:flex-none rounded-lg border border-line bg-raised px-2 text-caption text-fg"
                >
                  <option value="">All threads</option>
                  {threads.map((t) => (
                    <option key={t} value={t}>
                      #{t}
                    </option>
                  ))}
                </Select>
                <IconButton label="Refresh" onClick={() => live.refetch()} className="border border-line bg-raised">
                  <RefreshCw className={`h-3.5 w-3.5 ${live.isFetching ? "animate-spin" : ""}`} aria-hidden />
                </IconButton>
              </div>
              <button
                type="button"
                aria-expanded={showAdd}
                onClick={() => setShowAdd((v) => !v)}
                className={`${showAdd ? BTN_SECONDARY : BTN_PRIMARY} !px-2.5`}
              >
                {showAdd ? <X className="h-3.5 w-3.5" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
                {showAdd ? "Close form" : "Task"}
              </button>
            </>
          }
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <fieldset disabled={!globalRepo} title={globalRepo ? undefined : scopeReason} className="min-w-0 border-0 p-0">
            <ProjectScopeToggle value={effectiveScope} onChange={setScopeChoice} />
          </fieldset>
          {!globalRepo && <p className="text-caption text-fg-muted">{scopeReason}</p>}
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className={`${selected ? "hidden lg:block" : ""} flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 md:p-6 space-y-5`}>
          {showAdd && (
            <div
              className="rounded-xl border border-line bg-raised/60 p-3 space-y-2"
              onKeyDown={(e) => {
                if (e.key === "Escape") setShowAdd(false);
              }}
            >
              <Field label="Title" required>
                <input
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAdd()}
                  placeholder="Task title"
                  className={INPUT}
                />
              </Field>
              <Field label="Notes">
                <VoiceTextarea
                  value={newNotes}
                  onValueChange={(next) => {
                    touched.current.notes = true;
                    setNewNotes(next);
                  }}
                  rows={2}
                  placeholder="Optional"
                  className={INPUT}
                />
              </Field>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <div className="text-caption font-medium text-fg">Project</div>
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
                </div>
                <Field label="Thread" help="Group related tasks, e.g. a ticket or topic" className="w-full sm:w-56">
                  <input
                    value={newThread}
                    onChange={(e) => {
                      touched.current.thread = true;
                      setSuggested((x) => ({ ...x, thread: undefined }));
                      setNewThread(e.target.value);
                    }}
                    placeholder="Optional"
                    className={INPUT}
                  />
                </Field>
                {(suggested.project !== undefined || suggested.thread !== undefined) && (
                  <span
                    className="pb-2 text-caption italic text-fg-muted"
                    title={`jev ${[suggested.project, suggested.thread].filter((x) => x !== undefined).map((x) => (x as number).toFixed(2)).join(" / ")}`}
                  >
                    suggested {[suggested.project !== undefined && "project", suggested.thread !== undefined && "thread"].filter(Boolean).join(" + ")}
                  </span>
                )}
                <div className="flex-1" />
                <button type="button" onClick={() => setShowAdd(false)} className={BTN_SECONDARY}>
                  Cancel
                </button>
                <button disabled={adding || !newTitle.trim()} onClick={handleAdd} className={BTN_PRIMARY}>
                  {adding ? "Adding…" : "Add"}
                </button>
              </div>
              {addError && <div className="text-caption text-danger">{addError}</div>}
            </div>
          )}

          {live.isLoading && <ListSkeleton label="Loading tasks…" />}
          {live.isError && <ErrorState message={(live.error as Error).message} onRetry={() => live.refetch()} />}

          {emptyBoard && (
            <EmptyState
              title={effectiveScope === "project" ? "No tasks for this project" : "No tasks yet"}
              body="Tasks you add here, or that agents hand back, show up on this board."
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button type="button" onClick={() => setShowAdd(true)} className={BTN_PRIMARY}>
                    <Plus className="h-3.5 w-3.5" aria-hidden /> Add task
                  </button>
                  {effectiveScope === "project" && (
                    <button type="button" onClick={() => setScopeChoice("all")} className={BTN_SECONDARY}>
                      Show all projects
                    </button>
                  )}
                </div>
              }
            />
          )}

          {!emptyBoard && !live.isLoading && !live.isError && (
            <>
              <p className="text-caption text-fg-muted">Sorted by task number within each group.</p>
              {GROUPS.filter(({ key }) => grouped[key].length > 0 || key === "needs").map(({ key, label, icon: Icon, tone }) => (
                <div key={key} className="space-y-1.5">
                  <div className={`flex items-center gap-1.5 text-caption font-semibold ${tone}`}>
                    <Icon className="h-3.5 w-3.5" aria-hidden /> {label} ({grouped[key].length})
                  </div>
                  {grouped[key].length === 0 ? (
                    <div className="px-1 text-caption text-fg-muted">Nothing waits on you.</div>
                  ) : (
                    <div className={listCls(grouped[key].length)}>
                      {sortByNumber(grouped[key]).map((t) => (
                        <TaskRow key={t.id} rowProps={rowProps(String(t.number))} t={t} active={selected === t.number} onClick={() => setSelected(t.number)} reminder={reminderByTask.get(t.number)} />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </>
          )}

          <div className="space-y-1.5">
            <button
              type="button"
              aria-expanded={showDone}
              onClick={() => setShowDone((v) => !v)}
              className="hit-target inline-flex items-center gap-1 text-caption font-semibold text-fg-muted hover:text-fg"
            >
              {showDone ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
              Done ({done.data ? done.data.length : "…"})
            </button>
            {showDone && (
              <div className={listCls((done.data ?? []).length)}>
                {sortByNumber(done.data ?? []).slice(0, 50).map((t) => (
                  <TaskRow key={t.id} rowProps={rowProps(String(t.number))} t={t} active={selected === t.number} onClick={() => setSelected(t.number)} reminder={reminderByTask.get(t.number)} />
                ))}
              </div>
            )}
          </div>
        </div>

        {selected != null && (
          <div className="w-full lg:w-[28rem] min-w-0 shrink-0 lg:border-l border-line bg-surface/60">
            <TaskDetail
              key={selected}
              taskId={selected}
              onClose={() => setSelected(null)}
              onChanged={() => live.refetch()}
              ptySessions={ptySessions}
              onOpenTerminal={onOpenTerminal}
              onRunInWorkbench={runInWorkbench}
              permissionMode={defaultPermissionMode}
            />
          </div>
        )}
      </div>
    </div>
  );
}
