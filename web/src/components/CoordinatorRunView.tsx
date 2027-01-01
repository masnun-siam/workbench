// @ui-tokens
import { type ReactNode, useEffect, useMemo, useState } from "react";
import Select from "./Select";
import { MarkdownContent } from "./MarkdownContent";
import { AnswerBox, BlockedAgentBanner, IssueActions } from "./CoordinatorActions";
import { RefineSection } from "./CoordinatorRefines";
import { engineLabel } from "./StatusBadge";
import { issueLabel, issueRef } from "../lib/coordinatorActions";
import { CoordinatorProxyPanel, heldIssues, useCoordinatorProxy } from "./CoordinatorProxyPanel";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock,
  Eye,
  GitMerge,
  GitPullRequest,
  Hourglass,
  ListOrdered,
  Lock,
  PauseCircle,
  Rocket,
  ShieldCheck,
  StopCircle,
  Terminal as TerminalIcon,
  Wrench,
  XCircle,
} from "lucide-react";
import { coordinatorDisplayStatus, type CoordinatorTone } from "../lib/coordinatorStatus";
import { formatFullTime, formatTime } from "../lib/format";
import { Time } from "./ui/Time";
import type {
  CoordinatorEvent,
  CoordinatorIssue,
  CoordinatorRunSummary,
  CoordinatorSection,
} from "../types";

export function fmtDur(secs?: number | null): string {
  if (secs == null || secs < 0) return "-";
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Runtime with seconds while it is short, so a live counter visibly ticks. */
function fmtRuntime(secs: number): string {
  if (secs < 3600) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
  }
  return fmtDur(secs);
}

/** Server-clock seconds, ticking every second between the 5 s refetches. */
function useServerNow(serverNow: number, live: boolean): number {
  const [tick, setTick] = useState(() => Date.now());
  const [skew, setSkew] = useState(() => serverNow - Math.floor(Date.now() / 1000));
  useEffect(() => {
    setSkew(serverNow - Math.floor(Date.now() / 1000));
    setTick(Date.now());
  }, [serverNow]);
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live]);
  return live ? Math.floor(tick / 1000) + skew : serverNow;
}

const TERMINAL_SECTIONS: CoordinatorSection[] = ["done", "stopped"];

/** Seconds since the issue was launched; frozen at `ended` once it is done or stopped. */
function issueRuntime(i: CoordinatorIssue, now: number): { secs: number; running: boolean } | null {
  if (i.started == null) return null;
  const terminal = TERMINAL_SECTIONS.includes(i.section);
  if (terminal && i.ended == null) return null;
  const end = i.ended ?? now;
  return { secs: Math.max(0, end - i.started), running: !terminal && i.ended == null };
}

const STATUS_TONE: Record<CoordinatorTone, string> = {
  live: "border-success/30 bg-success/15 text-success",
  paused: "border-warning/30 bg-warning/10 text-warning",
  done: "border-line bg-raised text-fg-muted",
};

/** The one status a coordinator run shows, in the Monitor header and list and on its Workbench Runs row (FR-10). */
export function CoordinatorStatusBadge({ run }: { run: CoordinatorRunSummary }) {
  const status = coordinatorDisplayStatus(run);
  return (
    <span
      title={run.is_live && run.loop_pid ? `Loop PID ${run.loop_pid}` : undefined}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-caption font-medium ${STATUS_TONE[status.tone]}`}
    >
      {status.label}
    </span>
  );
}

const SECTION_ORDER: { key: CoordinatorSection; label: string; tone: string }[] = [
  { key: "needs_you", label: "Needs you", tone: "text-warning" },
  { key: "working", label: "Working (slot)", tone: "text-success" },
  { key: "grinding", label: "Grinding (slot)", tone: "text-accent" },
  { key: "held", label: "Grind failed / stopped (slot held)", tone: "text-warning" },
  { key: "merge", label: "Waiting for merge (pane open, no slot)", tone: "text-accent" },
  { key: "no_pane", label: "No pane (waiting for merge)", tone: "text-fg" },
  { key: "done", label: "Done", tone: "text-success" },
  { key: "stopped", label: "Stopped", tone: "text-danger" },
];

const STAGES = ["implement", "PR open", "grind", "merge wait", "done"];

const EVENT_TONE: Record<string, string> = {
  ERROR: "text-danger",
  MERGE_FAILED: "text-danger",
  GRIND_FAILED: "text-danger",
  STOPPED: "text-danger",
  LOST: "text-danger",
  QUESTION: "text-warning",
  AGENT_BLOCKED: "text-danger",
  REFINE_FAILED: "text-danger",
  AGENT_OK: "text-success",
  REFINE_DONE: "text-success",
  MERGED: "text-success",
  DONE: "text-success",
  FINISHED: "text-success",
  GRIND_DONE: "text-success",
  PR_READY: "text-accent",
  PR_FOUND: "text-accent",
  LAUNCHED: "text-accent",
  PICKED: "text-accent",
  POLL_OK: "text-fg-muted",
  PULL_OK: "text-fg-muted",
};

function Pill({ children, tone = "zinc" }: { children: React.ReactNode; tone?: string }) {
  const tones: Record<string, string> = {
    zinc: "border-line bg-raised/80 text-fg",
    green: "border-success/30 bg-success/10 text-success",
    red: "border-danger/30 bg-danger/10 text-danger",
    amber: "border-warning/30 bg-warning/10 text-warning",
    cyan: "border-accent/30 bg-accent/10 text-accent",
    violet: "border-accent/30 bg-accent/10 text-accent",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-caption font-medium ${tones[tone] ?? tones.zinc}`}>
      {children}
    </span>
  );
}

function checksTone(c?: string | null) {
  if (!c) return "zinc";
  if (c === "SUCCESS") return "green";
  if (c === "FAILURE" || c === "ERROR") return "red";
  if (c === "PENDING" || c === "EXPECTED") return "amber";
  return "zinc";
}

function issueIcon(i: CoordinatorIssue) {
  if (i.needs_you) return <AlertTriangle className="h-3.5 w-3.5 text-warning" />;
  if (i.merge_failed) return <XCircle className="h-3.5 w-3.5 text-danger" />;
  switch (i.section) {
    case "working":
      return i.state === "busy" ? (
        <CircleDot className="h-3.5 w-3.5 animate-pulse text-success" />
      ) : (
        <PauseCircle className="h-3.5 w-3.5 text-fg-muted" />
      );
    case "grinding":
      return <Wrench className="h-3.5 w-3.5 text-accent" />;
    case "merge":
      return i.status === "post_merge" || i.status === "after_merge" ? (
        <GitMerge className="h-3.5 w-3.5 text-success" />
      ) : (
        <Hourglass className="h-3.5 w-3.5 text-accent" />
      );
    case "no_pane":
      return <Eye className="h-3.5 w-3.5 text-fg-muted" />;
    case "done":
      return <CheckCircle2 className="h-3.5 w-3.5 text-success" />;
    case "stopped":
      return <StopCircle className="h-3.5 w-3.5 text-danger" />;
    default:
      return <CircleDot className="h-3.5 w-3.5 text-fg-muted" />;
  }
}

function StageBar({ stage }: { stage: number }) {
  return (
    <div className="flex gap-0.5" title={`Stage: ${STAGES[stage - 1] ?? "?"}`}>
      {STAGES.map((s, idx) => (
        <span
          key={s}
          className={`h-1.5 w-4 rounded-sm ${idx < stage ? (stage === 5 ? "bg-success" : "bg-accent") : "bg-raised"}`}
        />
      ))}
    </div>
  );
}

function IssueCard({
  issue,
  run,
  onOpenSession,
  held,
  onChanged,
}: {
  issue: CoordinatorIssue;
  run: CoordinatorRunSummary;
  onChanged?: () => void;
  held?: boolean;
  onOpenSession?: (sessionId: string, issue: CoordinatorIssue) => void;
}) {
  const repo = issue.repo || run.repo;
  const ref = issueLabel(issue);
  const ticking =
    run.is_live && issue.started != null && issue.ended == null && !TERMINAL_SECTIONS.includes(issue.section);
  const now = useServerNow(run.now, ticking);
  const runtime = issueRuntime(issue, now);
  const pr = issue.pr_info;
  const g = issue.grind;
  const liveSession =
    issue.section !== "done" && issue.section !== "stopped" && issue.section !== "no_pane";
  const msg = issue.section === "grinding" || issue.status === "grind_hold" ? g?.last_message : issue.last_message;
  const asks = !!issue.asks_owner;
  const [msgOpen, setMsgOpen] = useState(asks);
  // A question that arrives while the card is on screen opens in full.
  useEffect(() => {
    if (asks) setMsgOpen(true);
  }, [asks]);
  const agent = issue.section === "grinding" ? g?.engine : issue.engine;
  const isDone = issue.section === "done";

  return (
    <div
      className={`rounded-lg border p-2.5 space-y-1.5 ${
        issue.needs_you || held ? "border-warning/40 bg-warning/5" : "border-line bg-surface/60"
      }`}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">{issueIcon(issue)}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {repo ? (
              <a
                href={`https://github.com/${repo}/issues/${issue.number}`}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-caption font-semibold text-accent hover:underline"
              >
                {ref}
              </a>
            ) : (
              <span className="font-mono text-caption font-semibold text-fg">{ref}</span>
            )}
            <span className="min-w-0 break-words text-caption text-fg">{issue.title || ""}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <StageBar stage={issue.stage} />
            {runtime && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-caption ${
                  runtime.running
                    ? "border-accent/30 bg-accent/10 text-accent"
                    : "border-line bg-raised/80 text-fg"
                }`}
                title={`Runtime · started ${formatFullTime(issue.started! * 1000)}${issue.ended != null ? ` · ended ${formatFullTime(issue.ended * 1000)}` : ""}`}
              >
                <Clock className="h-3 w-3" />
                {fmtRuntime(runtime.secs)}
              </span>
            )}
            {held && (
              <Pill tone="amber">
                <ShieldCheck className="h-3 w-3" /> held by proxy
              </Pill>
            )}
            <Pill>{issue.status || "?"}</Pill>
            {issue.state && issue.state !== "ended" && (
              <Pill tone={issue.state === "waiting" ? "amber" : issue.state === "busy" ? "green" : "zinc"}>
                {issue.state}
                {issue.state === "idle" && issue.state_age_secs != null ? ` ${fmtDur(issue.state_age_secs)}` : ""}
              </Pill>
            )}
            {issue.hold_left_secs != null && (
              <Pill tone="amber">{fmtDur(issue.hold_left_secs)} left</Pill>
            )}
            {issue.turns != null && <Pill>{issue.turns} turns</Pill>}
            {agent && agent !== (run.config.parent_engine ?? "claude") && <Pill tone="cyan">{engineLabel(agent)}</Pill>}
          </div>
        </div>
        {onOpenSession && issue.session_id && liveSession && (
          <button
            onClick={() => onOpenSession(issue.session_id!, issue)}
            className="inline-flex control shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 md:px-2 text-caption font-medium text-fg hover:bg-line"
            title={`Attach to session ${issue.session_id}`}
          >
            <TerminalIcon className="h-3 w-3" /> Open
          </button>
        )}
      </div>

      {issue.needs_you_reason && (
        <div className="pl-5 text-caption text-warning/90" title={issue.jev_waiting != null ? `jev ${issue.jev_waiting.toFixed(2)}` : undefined}>
          {issue.needs_you_reason}
        </div>
      )}

      {(issue.pr || g) && (
        <div className="flex flex-wrap items-center gap-1.5 pl-5">
          {issue.pr && repo && (
            <a
              href={`https://github.com/${repo}/pull/${issue.pr}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-caption text-accent hover:underline"
            >
              <GitPullRequest className="h-3 w-3" />#{issue.pr}
            </a>
          )}
          {pr?.merged && <Pill tone="green">merged</Pill>}
          {pr?.state && !pr.merged && <Pill>{pr.state.toLowerCase()}</Pill>}
          {pr?.checks && <Pill tone={checksTone(pr.checks)}>CI {pr.checks.toLowerCase()}</Pill>}
          {pr?.review && pr.review !== "NONE" && (
            <Pill tone={pr.review === "APPROVED" ? "green" : pr.review === "CHANGES_REQUESTED" ? "red" : "zinc"}>
              {pr.review.toLowerCase().replace(/_/g, " ")}
            </Pill>
          )}
          {pr?.mergeable && pr.mergeable !== "MERGEABLE" && (
            <Pill tone={pr.mergeable === "CONFLICTING" ? "red" : "zinc"}>{pr.mergeable.toLowerCase()}</Pill>
          )}
          {pr?.reviews != null && pr.reviews > 0 && <Pill>{pr.reviews} reviews</Pill>}
          {issue.gate && issue.gate_met != null && (
            <Pill tone={issue.gate_met ? "green" : "zinc"}>
              gate {issue.gate}: {issue.gate_met ? "met" : "not met"}
            </Pill>
          )}
          {issue.grind_ok && <Pill tone="green">grind ok</Pill>}
          {issue.merge_anyway && <Pill tone="amber">gate skipped</Pill>}
          {issue.no_automerge && <Pill>no auto-merge</Pill>}
          {issue.merge_failed && <Pill tone="red">merge refused</Pill>}
          {issue.merged_by_coordinator && <Pill tone="green">merged by coordinator</Pill>}
          {g && (
            <Pill tone="violet">
              grind {g.state || "?"}
              {g.attempts ? ` · try ${g.attempts}` : ""}
              {g.started ? ` · ${fmtDur(now - g.started)}` : ""}
              {issue.grind_left != null ? ` · ${issue.grind_left} left` : ""}
            </Pill>
          )}
        </div>
      )}

      {msg && isDone && !msgOpen && (
        <button
          type="button"
          onClick={() => setMsgOpen(true)}
          aria-expanded={false}
          className="ml-5 inline-flex items-center gap-1 text-caption md:text-caption text-fg-muted hover:text-fg"
        >
          <ChevronRight className="h-3 w-3" /> Summary
        </button>
      )}
      {msg && !(isDone && !msgOpen) && (
        <div className="ml-5 rounded border border-line bg-surface/60 px-2 py-1 text-caption md:text-caption text-fg-muted">
          {msgOpen ? (
            <div className="max-h-80 overflow-y-auto">
              <MarkdownContent content={msg} compact />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setMsgOpen(true)}
              title="Show full summary"
              className="block w-full text-left font-mono break-words whitespace-pre-wrap line-clamp-3"
            >
              {msg.slice(0, 400)}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMsgOpen((o) => !o)}
            aria-expanded={msgOpen}
            className="mt-0.5 block w-full text-right text-caption text-fg-muted hover:text-fg"
          >
            {msgOpen ? (isDone ? "hide summary" : "show less") : "show more"}
          </button>
        </div>
      )}
      {asks && (
        <div className="pl-5">
          <AnswerBox run={run} issue={issueRef(issue)} onChanged={onChanged} />
        </div>
      )}
      <IssueActions run={run} issue={issue} onChanged={onChanged} />
    </div>
  );
}

/** "12" → "#12"; a product run's "backend#12" stays as is. */
const withHash = (n: string) => (n.includes("#") ? n : `#${n}`);

function verdictLabel(v: string) {
  if (v.startsWith("blocked:")) return `blocked by ${v.slice(8)}`;
  if (v.startsWith("not-ready:")) return v.slice(10);
  return v.replace(/:/g, " ");
}

export function CoordinatorRunView({
  run,
  onOpenSession,
  onOpenPty,
  controls,
  onChanged,
}: {
  run: CoordinatorRunSummary;
  onOpenSession?: (sessionId: string, issue: CoordinatorIssue) => void;
  /** Opens a terminal by its pty id (coordinator or proxy session). */
  onOpenPty?: (ptyId: string) => void;
  /** Pause / resume buttons, shown beside the loop status. */
  controls?: ReactNode;
  /** Called after an answer, action or decision was applied. */
  onChanged?: () => void;
}) {
  const [issueFilter, setIssueFilter] = useState<string>("");
  const [showPolls, setShowPolls] = useState(false);
  const now = run.now;
  const { data: proxyView } = useCoordinatorProxy(run);
  const held = useMemo(() => heldIssues(proxyView, run.issues), [proxyView, run.issues]);
  const isHeld = (i: CoordinatorIssue) => held.has(issueLabel(i));
  const coordSession = run.coordinator_session;

  const issueDirs = useMemo(() => new Set(run.issues.map((i) => `${i.tag}#${i.number}`)), [run.issues]);
  const queued = run.queue.filter((q) => q.verdict === "ok" && !issueDirs.has(`${q.tag}#${q.number}`));
  const blocked = run.queue.filter((q) => q.verdict !== "ok" && !issueDirs.has(`${q.tag}#${q.number}`));
  const used = run.issues.filter((i) => i.holds_slot).length;
  const refines = run.refines ?? [];
  const needs = run.issues.filter((i) => i.needs_you || isHeld(i)).length + refines.filter((r) => r.needs_you).length;
  const done = run.issues.filter((i) => i.section === "done");
  const max = run.max_slots ?? 0;

  const pollAge = run.poll.last ? now - run.poll.last : null;
  const nextIn = run.poll.last && run.poll.every ? run.poll.every - (now - run.poll.last) : null;

  const events: CoordinatorEvent[] = useMemo(() => {
    let ev = run.events;
    if (!showPolls) ev = ev.filter((e) => e.kind !== "POLL_OK" && e.kind !== "PULL_OK");
    if (issueFilter) ev = ev.filter((e) => `${e.tag}#${e.issue}` === issueFilter);
    return ev.slice(-80).reverse();
  }, [run.events, showPolls, issueFilter]);

  const titles = run.issues.map((i) => i.title || "").filter(Boolean);
  const epicPrefix = (() => {
    if (titles.length < 2) return "";
    const first = titles[0].split(":")[0];
    return titles.every((t) => t.startsWith(`${first}:`)) ? first : "";
  })();

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl border border-line bg-surface/60 p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 max-w-full">
            <div className="break-words md:truncate text-body font-semibold text-fg">
              {run.repo || run.repo_dir}
              {run.children.length > 0 && (
                <span className="ml-2 text-caption font-normal text-fg-muted">
                  product run · {run.children.map((c) => c.name).join(", ")}
                </span>
              )}
            </div>
            <div className="break-all md:truncate font-mono text-caption text-fg-muted">
              Run {run.id} · started <Time value={run.started} />
              {run.launch_path ? ` · ${run.launch_path}` : ""}
            </div>
            {epicPrefix && <div className="mt-0.5 text-caption text-fg">Epic: {epicPrefix}</div>}
          </div>
          <CoordinatorStatusBadge run={run} />
          {controls}
        </div>

        {coordSession && (
          <div className="flex flex-wrap items-center gap-2 text-caption">
            {onOpenPty && coordSession.pty_id && coordSession.alive && (
              <button
                onClick={() => onOpenPty(coordSession.pty_id!)}
                className="inline-flex control items-center gap-1 rounded-md border border-line bg-surface px-2 text-caption font-medium text-fg hover:bg-line"
              >
                <TerminalIcon className="h-3 w-3" /> Open terminal
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-caption text-fg-muted">
          <span className="flex items-center gap-1.5">
            <span>Slots</span>
            <span className="flex gap-0.5">
              {Array.from({ length: Math.max(max, used) }).map((_, idx) => (
                <span key={idx} className={`h-2.5 w-2.5 rounded-full ${idx < used ? "bg-success" : "bg-raised"}`} />
              ))}
            </span>
            <span className="font-mono">
              {used}/{max || "?"}
            </span>
          </span>
          <span className="font-mono">
            {run.poll.last ? (
              <>
                poll #{run.poll.calls ?? 0}{" "}
                <span className={run.poll.result === "ok" ? "text-success" : "text-danger"}>
                  {run.poll.result === "ok" ? "ok" : "FAILED"}
                </span>{" "}
                · {fmtDur(pollAge)} ago
                {run.is_live && nextIn != null && ` · next in ${fmtDur(Math.max(0, nextIn))}`}
              </>
            ) : (
              "waiting for the first poll"
            )}
          </span>
          <Pill tone={run.config.auto_merge ? "green" : "zinc"}>
            merge {run.config.auto_merge ? `on (gate ${run.config.merge_gate || "both"})` : "off"}
          </Pill>
          <Pill tone={run.config.grind ? "violet" : "zinc"}>
            grind {run.config.grind ? `on (${run.config.grind_mode || "simple"})` : "off"}
          </Pill>
          {run.config.push_queue && <Pill>push queue{run.config.round_robin ? " · round-robin" : ""}</Pill>}
          {run.config.refine && <Pill>refine on</Pill>}
          {run.config.parent_engine && run.config.parent_engine !== "claude" && (
            <Pill tone="cyan">{engineLabel(run.config.parent_engine)}</Pill>
          )}
          {max === 0 && <Pill tone="amber">launches paused</Pill>}
          {run.config.implement_skill && <Pill>/{run.config.implement_skill}</Pill>}
        </div>

        <div className="flex flex-wrap gap-2 text-caption">
          <span className={needs > 0 ? "font-semibold text-warning" : "text-fg-muted"}>{needs} need you</span>
          <span className="text-fg-muted">·</span>
          <span className="text-fg-muted">{queued.length} queued</span>
          <span className="text-fg-muted">·</span>
          <span className="text-fg-muted">{blocked.length} blocked</span>
          <span className="text-fg-muted">·</span>
          <span className="text-fg-muted">{done.length} done</span>
          {run.config.source && (
            <>
              <span className="text-fg-muted">·</span>
              <span className="min-w-0 break-all md:truncate font-mono text-fg-muted" title={run.config.destination || ""}>
                source {run.config.source}
              </span>
            </>
          )}
        </div>

        {run.pull_held && (
          <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-caption text-danger">
            <Lock className="h-3.5 w-3.5" /> LAUNCHES HELD: git pull failed · {run.pull_held}
          </div>
        )}
      </div>

      {(run.blocked_agents ?? []).map((b) => (
        <BlockedAgentBanner key={`${b.tag}:${b.agent}`} run={run} blocked={b} onChanged={onChanged} />
      ))}

      <CoordinatorProxyPanel run={run} onOpenPty={onOpenPty} />

      <RefineSection run={run} onOpenPty={onOpenPty} onChanged={onChanged} />

      {/* Issue sections in sidebar order; proxy-held issues move to needs_you */}
      {SECTION_ORDER.map(({ key, label, tone }) => {
        let list = run.issues.filter((i) =>
          key === "needs_you" ? i.section === "needs_you" || isHeld(i) : i.section === key && !isHeld(i)
        );
        if (key === "done") list = [...list].sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0));
        if (list.length === 0) return null;
        return (
          <div key={key} className="space-y-1.5">
            <div className={`text-caption font-semibold ${tone}`}>
              {label} ({list.length})
            </div>
            <div className="grid gap-2 xl:grid-cols-2">
              {list.map((i) => (
                <IssueCard key={`${i.tag}#${i.number}`} issue={i} run={run} onChanged={onChanged} onOpenSession={onOpenSession} held={isHeld(i)} />
              ))}
            </div>
          </div>
        );
      })}

      {(queued.length > 0 || run.relaunch.length > 0) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-caption font-semibold text-accent">
            <ListOrdered className="h-3.5 w-3.5" /> Queued ({queued.length + run.relaunch.length})
          </div>
          <div className="rounded-lg border border-line bg-surface/60 divide-y divide-line/60">
            {run.relaunch.map((n) => (
              <div key={`r-${n}`} className="flex items-center gap-2 px-2.5 py-1.5 text-caption">
                <Rocket className="h-3 w-3 text-accent" />
                <span className="font-mono text-fg">{withHash(n)}</span>
                <span className="text-fg-muted">(relaunch)</span>
              </div>
            ))}
            {queued.map((q) => (
              <div key={`${q.tag}#${q.number}`} className="flex items-center gap-2 px-2.5 py-1.5 text-caption">
                <span className="font-mono text-fg">
                  {q.tag}#{q.number}
                </span>
                <span className="truncate text-fg-muted">{q.title}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {blocked.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-caption font-semibold text-fg-muted">
            Blocked / not ready ({blocked.length})
          </div>
          <div className="rounded-lg border border-line bg-surface/60 divide-y divide-line/60">
            {blocked.map((q) => (
              <div key={`${q.tag}#${q.number}`} className="flex items-center gap-2 px-2.5 py-1.5 text-caption">
                <span className="font-mono text-fg">
                  {q.tag}#{q.number}
                </span>
                <span className="min-w-0 flex-1 truncate text-fg-muted">{q.title}</span>
                <Pill tone={q.verdict.startsWith("blocked") ? "amber" : "zinc"}>{verdictLabel(q.verdict)}</Pill>
              </div>
            ))}
          </div>
        </div>
      )}

      {run.push && (
        <div className="space-y-1.5">
          <div className="text-caption font-semibold text-fg-muted">
            Push queue ({run.config.round_robin ? "round-robin" : "arrival order"})
          </div>
          <div className="rounded-lg border border-line bg-surface/60 p-2.5 break-words font-mono text-caption text-fg-muted space-y-0.5">
            <div>
              pushing{" "}
              {run.push.owner_issue
                ? `${withHash(run.push.owner_issue)}${run.push.owner_other_run ? " (another run)" : ""}${
                    run.push.owner_since ? ` for ${fmtDur(now - run.push.owner_since)}` : ""
                  }`
                : "nobody"}
            </div>
            <div>
              waiting{" "}
              {run.push.waiting.length
                ? run.push.waiting.map(([n, t]) => `${withHash(n)} ${fmtDur(now - t)}`).join(" · ")
                : "none"}
            </div>
            {run.push.recent.length > 0 && (
              <div>
                last{" "}
                {run.push.recent.map(([t, n, r]) => `${formatTime(t * 1000)} ${withHash(n)} ${r}`).join(" · ")}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Timeline */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-caption font-semibold text-fg-muted">Timeline</div>
          <div className="flex items-center gap-2 text-caption">
            <Select
              value={issueFilter}
              onChange={(e) => setIssueFilter(e.target.value)}
              aria-label="Filter timeline by issue"
              className="max-w-[60vw] rounded border border-line bg-surface px-1.5 text-fg"
            >
              <option value="">All issues</option>
              {[...new Set(run.events.filter((e) => e.issue).map((e) => `${e.tag}#${e.issue}`))].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-1 text-fg-muted">
              <input type="checkbox" checked={showPolls} onChange={(e) => setShowPolls(e.target.checked)} />
              polls
            </label>
          </div>
        </div>
        <div className="max-h-96 overflow-y-auto rounded-lg border border-line bg-surface p-2 font-mono text-caption">
          {events.map((e, idx) => (
            <div key={idx} className="flex flex-wrap gap-x-2 py-0.5 sm:flex-nowrap">
              <span className="shrink-0 text-fg-muted">
                <Time value={e.time} />
              </span>
              <span className={`w-24 sm:w-28 shrink-0 truncate ${EVENT_TONE[e.kind] ?? "text-fg"}`}>{e.kind}</span>
              <span className={`${run.children.length ? "w-32 truncate" : "w-14"} shrink-0 text-fg-muted`}>{e.issue ? `${e.tag}#${e.issue}` : ""}</span>
              <span className="min-w-0 basis-full break-words text-fg-muted sm:basis-auto">{e.message}</span>
            </div>
          ))}
          {events.length === 0 && <div className="text-fg-muted">No events.</div>}
        </div>
      </div>
    </div>
  );
}
