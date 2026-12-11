import { type ReactNode, useEffect, useMemo, useState } from "react";
import Select from "./Select";
import { MarkdownContent } from "./MarkdownContent";
import { CoordinatorProxyPanel, heldIssueNumbers, useCoordinatorProxy } from "./CoordinatorProxyPanel";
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

function fmtClock(t: number) {
  return new Date(t * 1000).toLocaleString();
}

const SECTION_ORDER: { key: CoordinatorSection; label: string; tone: string }[] = [
  { key: "needs_you", label: "Needs you", tone: "text-amber-300" },
  { key: "working", label: "Working (slot)", tone: "text-emerald-300" },
  { key: "grinding", label: "Grinding (slot)", tone: "text-fuchsia-300" },
  { key: "held", label: "Grind failed / stopped (slot held)", tone: "text-amber-300" },
  { key: "merge", label: "Waiting for merge (pane open, no slot)", tone: "text-cyan-300" },
  { key: "no_pane", label: "No pane (waiting for merge)", tone: "text-zinc-300" },
  { key: "done", label: "Done", tone: "text-emerald-300" },
  { key: "stopped", label: "Stopped", tone: "text-rose-300" },
];

const STAGES = ["implement", "PR open", "grind", "merge wait", "done"];

const EVENT_TONE: Record<string, string> = {
  ERROR: "text-rose-300",
  MERGE_FAILED: "text-rose-300",
  GRIND_FAILED: "text-rose-300",
  STOPPED: "text-rose-300",
  LOST: "text-rose-300",
  QUESTION: "text-amber-300",
  MERGED: "text-emerald-300",
  DONE: "text-emerald-300",
  FINISHED: "text-emerald-300",
  GRIND_DONE: "text-emerald-300",
  PR_READY: "text-cyan-300",
  PR_FOUND: "text-cyan-300",
  LAUNCHED: "text-indigo-300",
  PICKED: "text-indigo-300",
  POLL_OK: "text-zinc-500",
  PULL_OK: "text-zinc-500",
};

function Pill({ children, tone = "zinc" }: { children: React.ReactNode; tone?: string }) {
  const tones: Record<string, string> = {
    zinc: "border-zinc-700 bg-zinc-800/80 text-zinc-300",
    green: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    red: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    amber: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    cyan: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
    violet: "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-300",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${tones[tone] ?? tones.zinc}`}>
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
  if (i.needs_you) return <AlertTriangle className="h-3.5 w-3.5 text-amber-300" />;
  if (i.merge_failed) return <XCircle className="h-3.5 w-3.5 text-rose-300" />;
  switch (i.section) {
    case "working":
      return i.state === "busy" ? (
        <CircleDot className="h-3.5 w-3.5 animate-pulse text-emerald-300" />
      ) : (
        <PauseCircle className="h-3.5 w-3.5 text-zinc-400" />
      );
    case "grinding":
      return <Wrench className="h-3.5 w-3.5 text-fuchsia-300" />;
    case "merge":
      return i.status === "post_merge" || i.status === "after_merge" ? (
        <GitMerge className="h-3.5 w-3.5 text-emerald-300" />
      ) : (
        <Hourglass className="h-3.5 w-3.5 text-cyan-300" />
      );
    case "no_pane":
      return <Eye className="h-3.5 w-3.5 text-zinc-400" />;
    case "done":
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" />;
    case "stopped":
      return <StopCircle className="h-3.5 w-3.5 text-rose-300" />;
    default:
      return <CircleDot className="h-3.5 w-3.5 text-zinc-400" />;
  }
}

function StageBar({ stage }: { stage: number }) {
  return (
    <div className="flex gap-0.5" title={`Stage: ${STAGES[stage - 1] ?? "?"}`}>
      {STAGES.map((s, idx) => (
        <span
          key={s}
          className={`h-1.5 w-4 rounded-sm ${idx < stage ? (stage === 5 ? "bg-emerald-400" : "bg-indigo-400") : "bg-zinc-800"}`}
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
}: {
  issue: CoordinatorIssue;
  run: CoordinatorRunSummary;
  held?: boolean;
  onOpenSession?: (sessionId: string, issue: CoordinatorIssue) => void;
}) {
  const repo = issue.repo || run.repo;
  const ref = `${issue.tag ? `${issue.tag}` : ""}#${issue.number}`;
  const ticking =
    run.is_live && issue.started != null && issue.ended == null && !TERMINAL_SECTIONS.includes(issue.section);
  const now = useServerNow(run.now, ticking);
  const runtime = issueRuntime(issue, now);
  const pr = issue.pr_info;
  const g = issue.grind;
  const liveSession =
    issue.section !== "done" && issue.section !== "stopped" && issue.section !== "no_pane";
  const msg = issue.section === "grinding" || issue.status === "grind_hold" ? g?.last_message : issue.last_message;
  const [msgOpen, setMsgOpen] = useState(false);
  const isDone = issue.section === "done";

  return (
    <div
      className={`rounded-lg border p-2.5 space-y-1.5 ${
        issue.needs_you || held ? "border-amber-500/40 bg-amber-500/5" : "border-zinc-800 bg-zinc-950/60"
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
                className="font-mono text-xs font-semibold text-indigo-300 hover:underline"
              >
                {ref}
              </a>
            ) : (
              <span className="font-mono text-xs font-semibold text-zinc-200">{ref}</span>
            )}
            <span className="min-w-0 break-words text-xs text-zinc-200">{issue.title || ""}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <StageBar stage={issue.stage} />
            {runtime && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${
                  runtime.running
                    ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-200"
                    : "border-zinc-700 bg-zinc-800/80 text-zinc-300"
                }`}
                title={`Runtime · started ${fmtClock(issue.started!)}${issue.ended != null ? ` · ended ${fmtClock(issue.ended)}` : ""}`}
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
          </div>
        </div>
        {onOpenSession && issue.session_id && liveSession && (
          <button
            onClick={() => onOpenSession(issue.session_id!, issue)}
            className="inline-flex min-h-10 md:min-h-0 shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 md:px-2 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
            title={`Attach to session ${issue.session_id}`}
          >
            <TerminalIcon className="h-3 w-3" /> Open
          </button>
        )}
      </div>

      {issue.needs_you_reason && (
        <div className="pl-5 text-[11px] text-amber-300/90" title={issue.jev_waiting != null ? `jev ${issue.jev_waiting.toFixed(2)}` : undefined}>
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
              className="inline-flex items-center gap-1 font-mono text-[11px] text-cyan-300 hover:underline"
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
          className="ml-5 inline-flex items-center gap-1 text-[11px] md:text-[10px] text-zinc-500 hover:text-zinc-300"
        >
          <ChevronRight className="h-3 w-3" /> Summary
        </button>
      )}
      {msg && !(isDone && !msgOpen) && (
        <div className="ml-5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[11px] md:text-[10px] text-zinc-400">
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
            className="mt-0.5 block w-full text-right text-[10px] text-zinc-500 hover:text-zinc-300"
          >
            {msgOpen ? (isDone ? "hide summary" : "show less") : "show more"}
          </button>
        </div>
      )}
    </div>
  );
}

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
}: {
  run: CoordinatorRunSummary;
  onOpenSession?: (sessionId: string, issue: CoordinatorIssue) => void;
  /** Opens a terminal by its pty id (coordinator or proxy session). */
  onOpenPty?: (ptyId: string) => void;
  /** Pause / resume buttons, shown beside the loop status. */
  controls?: ReactNode;
}) {
  const [issueFilter, setIssueFilter] = useState<string>("");
  const [showPolls, setShowPolls] = useState(false);
  const now = run.now;
  const { data: proxyView } = useCoordinatorProxy(run);
  const heldNumbers = useMemo(() => heldIssueNumbers(proxyView), [proxyView]);
  const isHeld = (i: CoordinatorIssue) => heldNumbers.has(String(i.number));
  const coordSession = run.coordinator_session;

  const issueDirs = useMemo(() => new Set(run.issues.map((i) => `${i.tag}#${i.number}`)), [run.issues]);
  const queued = run.queue.filter((q) => q.verdict === "ok" && !issueDirs.has(`${q.tag}#${q.number}`));
  const blocked = run.queue.filter((q) => q.verdict !== "ok" && !issueDirs.has(`${q.tag}#${q.number}`));
  const used = run.issues.filter((i) => i.holds_slot).length;
  const needs = run.issues.filter((i) => i.needs_you || isHeld(i)).length;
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
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 max-w-full">
            <div className="break-words md:truncate text-sm font-semibold text-zinc-100">
              {run.repo || run.repo_dir}
              {run.children.length > 0 && (
                <span className="ml-2 text-xs font-normal text-zinc-400">
                  product run · {run.children.map((c) => c.name).join(", ")}
                </span>
              )}
            </div>
            <div className="break-all md:truncate font-mono text-[11px] text-zinc-500">
              Run {run.id} · started {run.started || "-"}
              {run.launch_path ? ` · ${run.launch_path}` : ""}
            </div>
            {epicPrefix && <div className="mt-0.5 text-xs text-zinc-300">Epic: {epicPrefix}</div>}
          </div>
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
              run.is_live
                ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                : "border-zinc-700 bg-zinc-800 text-zinc-400"
            }`}
          >
            {run.is_live
              ? `● live (PID ${run.loop_pid})`
              : run.loop_state === "drained"
                ? "✓ drained"
                : "⏸ paused"}
          </span>
          {controls}
        </div>

        {coordSession && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <Pill tone={coordSession.alive ? "green" : "zinc"}>
              Coordinator session · {coordSession.alive ? "live" : "gone"}
            </Pill>
            {onOpenPty && coordSession.pty_id && coordSession.alive && (
              <button
                onClick={() => onOpenPty(coordSession.pty_id!)}
                className="inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
              >
                <TerminalIcon className="h-3 w-3" /> Open terminal
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span>Slots</span>
            <span className="flex gap-0.5">
              {Array.from({ length: Math.max(max, used) }).map((_, idx) => (
                <span key={idx} className={`h-2.5 w-2.5 rounded-full ${idx < used ? "bg-emerald-400" : "bg-zinc-700"}`} />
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
                <span className={run.poll.result === "ok" ? "text-emerald-300" : "text-rose-300"}>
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
          {run.config.implement_skill && <Pill>/{run.config.implement_skill}</Pill>}
        </div>

        <div className="flex flex-wrap gap-2 text-[11px]">
          <span className={needs > 0 ? "font-semibold text-amber-300" : "text-zinc-400"}>{needs} need you</span>
          <span className="text-zinc-600">·</span>
          <span className="text-zinc-400">{queued.length} queued</span>
          <span className="text-zinc-600">·</span>
          <span className="text-zinc-400">{blocked.length} blocked</span>
          <span className="text-zinc-600">·</span>
          <span className="text-zinc-400">{done.length} done</span>
          {run.config.source && (
            <>
              <span className="text-zinc-600">·</span>
              <span className="min-w-0 break-all md:truncate font-mono text-zinc-500" title={run.config.destination || ""}>
                source {run.config.source}
              </span>
            </>
          )}
        </div>

        {run.pull_held && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
            <Lock className="h-3.5 w-3.5" /> LAUNCHES HELD: git pull failed · {run.pull_held}
          </div>
        )}
      </div>

      <CoordinatorProxyPanel run={run} onOpenPty={onOpenPty} />

      {/* Issue sections in sidebar order; proxy-held issues move to needs_you */}
      {SECTION_ORDER.map(({ key, label, tone }) => {
        let list = run.issues.filter((i) =>
          key === "needs_you" ? i.section === "needs_you" || isHeld(i) : i.section === key && !isHeld(i)
        );
        if (key === "done") list = [...list].sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0));
        if (list.length === 0) return null;
        return (
          <div key={key} className="space-y-1.5">
            <div className={`text-[11px] font-semibold uppercase tracking-wider ${tone}`}>
              {label} ({list.length})
            </div>
            <div className="grid gap-2 xl:grid-cols-2">
              {list.map((i) => (
                <IssueCard key={`${i.tag}#${i.number}`} issue={i} run={run} onOpenSession={onOpenSession} held={isHeld(i)} />
              ))}
            </div>
          </div>
        );
      })}

      {(queued.length > 0 || run.relaunch.length > 0) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            <ListOrdered className="h-3.5 w-3.5" /> Queued ({queued.length + run.relaunch.length})
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 divide-y divide-zinc-800/60">
            {run.relaunch.map((n) => (
              <div key={`r-${n}`} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                <Rocket className="h-3 w-3 text-cyan-300" />
                <span className="font-mono text-zinc-200">#{n}</span>
                <span className="text-zinc-500">(relaunch)</span>
              </div>
            ))}
            {queued.map((q) => (
              <div key={`${q.tag}#${q.number}`} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                <span className="font-mono text-zinc-300">
                  {q.tag}#{q.number}
                </span>
                <span className="truncate text-zinc-400">{q.title}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {blocked.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Blocked / not ready ({blocked.length})
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 divide-y divide-zinc-800/60">
            {blocked.map((q) => (
              <div key={`${q.tag}#${q.number}`} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                <span className="font-mono text-zinc-300">
                  {q.tag}#{q.number}
                </span>
                <span className="min-w-0 flex-1 truncate text-zinc-400">{q.title}</span>
                <Pill tone={q.verdict.startsWith("blocked") ? "amber" : "zinc"}>{verdictLabel(q.verdict)}</Pill>
              </div>
            ))}
          </div>
        </div>
      )}

      {run.push && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Push queue ({run.config.round_robin ? "round-robin" : "arrival order"})
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 break-words font-mono text-[11px] text-zinc-400 space-y-0.5">
            <div>
              pushing{" "}
              {run.push.owner_issue
                ? `#${run.push.owner_issue}${run.push.owner_other_run ? " (another run)" : ""}${
                    run.push.owner_since ? ` for ${fmtDur(now - run.push.owner_since)}` : ""
                  }`
                : "nobody"}
            </div>
            <div>
              waiting{" "}
              {run.push.waiting.length
                ? run.push.waiting.map(([n, t]) => `#${n} ${fmtDur(now - t)}`).join(" · ")
                : "none"}
            </div>
            {run.push.recent.length > 0 && (
              <div>
                last{" "}
                {run.push.recent.map(([t, n, r]) => `${new Date(t * 1000).toLocaleTimeString()} #${n} ${r}`).join(" · ")}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Timeline */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Timeline</div>
          <div className="flex items-center gap-2 text-[11px]">
            <Select
              value={issueFilter}
              onChange={(e) => setIssueFilter(e.target.value)}
              className="min-h-10 md:min-h-0 max-w-[60vw] rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-300"
            >
              <option value="">All issues</option>
              {[...new Set(run.events.filter((e) => e.issue).map((e) => `${e.tag}#${e.issue}`))].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-1 text-zinc-400">
              <input type="checkbox" checked={showPolls} onChange={(e) => setShowPolls(e.target.checked)} />
              polls
            </label>
          </div>
        </div>
        <div className="max-h-96 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10.5px]">
          {events.map((e, idx) => (
            <div key={idx} className="flex flex-wrap gap-x-2 py-0.5 sm:flex-nowrap">
              <span className="shrink-0 text-zinc-600">{e.time.slice(11) || e.time}</span>
              <span className={`w-24 sm:w-28 shrink-0 truncate ${EVENT_TONE[e.kind] ?? "text-zinc-300"}`}>{e.kind}</span>
              <span className="w-14 shrink-0 text-zinc-500">{e.issue ? `${e.tag}#${e.issue}` : ""}</span>
              <span className="min-w-0 basis-full break-words text-zinc-400 sm:basis-auto">{e.message}</span>
            </div>
          ))}
          {events.length === 0 && <div className="text-zinc-600">No events.</div>}
        </div>
      </div>
    </div>
  );
}
