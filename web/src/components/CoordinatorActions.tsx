// @ui-tokens
import { useState } from "react";
import { AlertTriangle, Loader2, Send, Settings2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { agentLabel, useAgents } from "../lib/agents";
import { useConfirm } from "../lib/confirm";
import {
  ISSUE_ACTION_LABELS,
  issueActions,
  issueLabel,
  issueRef,
  MAX_SESSIONS,
  roleAgents,
  SAME_AGENT,
  settingsForm,
  settingsPatch,
  validSessions,
  type RunSettingsForm,
} from "../lib/coordinatorActions";
import type {
  CoordinatorBlockedAgent,
  CoordinatorGate,
  CoordinatorIssue,
  CoordinatorIssueAction,
  CoordinatorRunSummary,
} from "../types";
import Select from "./Select";
import { Dialog } from "./ui/Dialog";

const inputCls =
  "w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-caption text-fg placeholder:text-fg-muted focus:border-accent";
const btnCls =
  "inline-flex control items-center gap-1 rounded-md border border-line bg-surface px-2.5 md:px-2 text-caption font-medium text-fg hover:bg-line disabled:opacity-50";

const GATES: { value: CoordinatorGate; label: string }[] = [
  { value: "both", label: "Gate both" },
  { value: "approval", label: "Gate approval" },
  { value: "either", label: "Gate either" },
  { value: "grind", label: "Gate grind" },
  { value: "none", label: "No gate" },
];

/** The agents the installed skill can run, from the daemon. */
export function useCoordinatorEngines(): string[] {
  const { data } = useQuery({ queryKey: ["coordinator-defaults"], queryFn: api.coordinatorDefaults, staleTime: 60_000 });
  return data?.engines?.length ? data.engines : ["claude"];
}

/** Runs one call at a time and keeps its result text. */
function useAct(onChanged?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const act = async (fn: () => Promise<{ message?: string }>): Promise<boolean> => {
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const r = await fn();
      setInfo(r.message?.trim() || "Done");
      onChanged?.();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, info, act };
}

function ActResult({ error, info }: { error: string; info: string }) {
  if (error) return <div role="alert" className="whitespace-pre-wrap text-caption text-danger">{error}</div>;
  if (info) return <div role="status" className="whitespace-pre-wrap text-caption text-fg-muted">{info}</div>;
  return null;
}

/** Free-typed number of parallel sessions. `onChange` gets NaN while the field holds no number. */
export function SessionsInput({
  label,
  value,
  min,
  invalid,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  invalid: boolean;
  onChange: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const range = `Enter a whole number from ${min} to ${MAX_SESSIONS}.`;
  return (
    <label className="block space-y-1">
      <span className="text-fg-muted">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={MAX_SESSIONS}
        step={1}
        value={text}
        aria-invalid={invalid}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value.trim() ? Number(e.target.value) : NaN);
        }}
        className={inputCls}
      />
      {invalid ? (
        <span role="alert" className="block text-danger">{range}</span>
      ) : (
        min === 0 && <span className="block text-fg-muted">0 pauses new launches.</span>
      )}
    </label>
  );
}

/** Sends the owner's answer into a session that asked a question; `issue` as `issueRef` names it. */
export function AnswerBox({ run, issue, onChanged }: { run: CoordinatorRunSummary; issue: string; onChanged?: () => void }) {
  const [text, setText] = useState("");
  const { busy, error, info, act } = useAct(onChanged);
  const send = async () => {
    if (await act(() => api.answerCoordinatorIssue(run.repo_dir, run.id, issue, text.trim()))) setText("");
  };
  return (
    <div className="space-y-1.5">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        aria-label={`Answer for ${issue.includes("#") ? issue : `#${issue}`}`}
        placeholder="Your answer, e.g. 1: a; 2: b, but keep the old flag"
        className={inputCls}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={send} disabled={busy || !text.trim()} className={btnCls}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />} Send answer
        </button>
        <ActResult error={error} info={info} />
      </div>
    </div>
  );
}

const CONFIRM_BODY: Partial<Record<CoordinatorIssueAction, string>> = {
  "merge-anyway": "Skips the merge gate for this PR. It still needs green CI and no conflict, and auto-merge must be on.",
  leave: "Releases its slot. A stopped issue's pane closes; a PR stays watched but is not auto-merged.",
};

/** The owner decisions for one issue; nothing when its state allows none. */
export function IssueActions({ run, issue, onChanged }: { run: CoordinatorRunSummary; issue: CoordinatorIssue; onChanged?: () => void }) {
  const { busy, error, info, act } = useAct(onChanged);
  const confirm = useConfirm();
  const actions = issueActions(issue);
  if (!actions.length) return null;

  const call = (a: CoordinatorIssueAction, gate?: CoordinatorGate) =>
    act(() => api.coordinatorIssueAction(run.repo_dir, run.id, issueRef(issue), a, gate));
  const start = (a: CoordinatorIssueAction) => {
    const body = CONFIRM_BODY[a];
    if (!body) return void call(a);
    void confirm({
      title: ISSUE_ACTION_LABELS[a],
      target: `${issueLabel(issue)} ${issue.title ?? ""}`,
      body,
      confirmLabel: ISSUE_ACTION_LABELS[a],
      focusCancel: true,
      onConfirm: () => call(a),
    });
  };
  return (
    <div className="space-y-1 pl-5">
      <div className="flex flex-wrap items-center gap-1.5">
        {actions.map((a) =>
          a === "merge-gate" ? (
            <Select
              key={a}
              value={issue.gate ?? "both"}
              disabled={busy}
              onChange={(e) => void call(a, e.target.value as CoordinatorGate)}
              title="Merge gate of this PR"
              className={btnCls}
            >
              {GATES.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </Select>
          ) : (
            <button key={a} onClick={() => start(a)} disabled={busy} className={btnCls}>
              {ISSUE_ACTION_LABELS[a]}
            </button>
          ),
        )}
      </div>
      <ActResult error={error} info={info} />
    </div>
  );
}

/** An agent that hit its limit or lost its login: continue on another one, stop, or try again. */
export function BlockedAgentBanner({
  run,
  blocked,
  onChanged,
}: {
  run: CoordinatorRunSummary;
  blocked: CoordinatorBlockedAgent;
  onChanged?: () => void;
}) {
  const agents = useAgents();
  const engines = useCoordinatorEngines();
  const confirm = useConfirm();
  const { busy, error, info, act } = useAct(onChanged);
  const label = agentLabel(agents, blocked.agent);
  const taken = new Set((run.blocked_agents ?? []).map((b) => b.agent));
  // Grind or refine on the blocked agent rules out an implement-only agent.
  const c = run.config;
  const role = [c.grind_engine, c.refine_engine].includes(blocked.agent) ? "grind" : "implement";
  const others = roleAgents(agents, engines, role).filter((a) => !taken.has(a.id));
  const resolve = (decision: "switch" | "stop" | "retry", to?: string) =>
    act(() => api.resolveCoordinatorAgent(run.repo_dir, run.id, blocked.agent, decision, to));

  return (
    <div role="alert" className="space-y-2 rounded-lg border border-danger/30 bg-danger/10 p-2.5">
      <div className="flex items-start gap-2 text-caption text-danger">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 break-words">
          <strong>{label} is blocked.</strong> {blocked.reason}
          <span className="block text-fg-muted">Nothing new launches on it until you decide.</span>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {others.map((a) => (
          <button
            key={a.id}
            disabled={busy}
            className={btnCls}
            onClick={() =>
              void confirm({
                title: `Continue on ${a.label}`,
                target: `Run ${run.id}`,
                body: `Every role on ${label} moves to ${a.label}. Blocked sessions restart there as new conversations and pick up their branch and PR.`,
                confirmLabel: "Continue",
                focusCancel: true,
                onConfirm: () => resolve("switch", a.id),
              })
            }
          >
            Continue on {a.label}
          </button>
        ))}
        <button
          disabled={busy}
          className={btnCls}
          onClick={() =>
            void confirm({
              title: `Stop sessions on ${label}`,
              target: `Run ${run.id}`,
              body: "Closes its blocked sessions. Nothing launches on it until you try again or continue on another agent.",
              confirmLabel: "Stop",
              danger: true,
              onConfirm: () => resolve("stop"),
            })
          }
        >
          Stop
        </button>
        <button disabled={busy} className={btnCls} onClick={() => void resolve("retry")} title="After /login, or once the limit has reset">
          {busy && <Loader2 className="h-3 w-3 animate-spin" />} Try again
        </button>
      </div>
      <ActResult error={error} info={info} />
    </div>
  );
}

/** One agent select; every role but the coordinator can follow it. */
export function RoleAgentSelect({
  role,
  label,
  value,
  onChange,
}: {
  role: "parent" | "implement" | "grind" | "refine";
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const agents = roleAgents(useAgents(), useCoordinatorEngines(), role);
  return (
    <label className="block space-y-1">
      <span className="text-fg-muted">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {role !== "parent" && <option value={SAME_AGENT}>Same as coordinator</option>}
        {value !== SAME_AGENT && !agents.some((a) => a.id === value) && <option value={value}>{value}</option>}
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </Select>
    </label>
  );
}

export function RunSettingsButton({ run, onChanged }: { run: CoordinatorRunSummary; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex hit-target items-center gap-1 rounded-lg border border-line px-2.5 text-caption font-medium text-fg hover:bg-line"
      >
        <Settings2 className="h-3.5 w-3.5" /> Settings
      </button>
      {open && <RunSettingsModal run={run} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  );
}

/** Mid-run settings. Only what changed is sent. */
export function RunSettingsModal({ run, onClose, onChanged }: { run: CoordinatorRunSummary; onClose: () => void; onChanged: () => void }) {
  // Frozen at open: the 5 s refetch must not overwrite what is being edited.
  const [before] = useState(() => settingsForm(run.config, run.max_slots));
  const [form, setForm] = useState(before);
  const set = <K extends keyof RunSettingsForm>(k: K, v: RunSettingsForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { busy, error, info, act } = useAct(onChanged);
  const confirm = useConfirm();
  const patch = settingsPatch(before, form);
  // An untouched limit set elsewhere (the skill has no upper bound) must not block other changes.
  const badMax = form.max !== before.max && !validSessions(form.max, 0);
  const needsGrind = form.grind === "off" && !["off", "approval", "none"].includes(form.auto_merge);

  const save = async () => {
    if (!patch) return;
    const apply = () => act(() => api.updateCoordinatorSettings(run.repo_dir, run.id, patch));
    if (patch.auto_merge && patch.auto_merge !== "off" && before.auto_merge === "off") {
      let ok = false;
      await confirm({
        title: "Turn on auto-merge",
        target: run.repo || run.repo_dir,
        body: "PRs of this run merge without asking once their gate is met, CI is green and there is no conflict.",
        confirmLabel: "Turn on",
        focusCancel: true,
        onConfirm: async () => {
          ok = await apply();
        },
      });
      if (ok) onClose();
    } else if (await apply()) onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      label="Run settings"
      variant="sheet"
      className="sm:max-w-xl"
      footer={
        <button
          onClick={() => void save()}
          disabled={busy || !patch || needsGrind || badMax}
          className="hit-target inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-medium text-surface hover:bg-accent/90 disabled:opacity-50"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Apply changes
        </button>
      }
    >
      <div className="space-y-3 px-4 py-3 text-caption">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <SessionsInput
            label={`Parallel sessions${run.children?.length || run.config.product ? " (all repos)" : ""}`}
            value={form.max}
            min={0}
            invalid={badMax}
            onChange={(n) => set("max", n)}
          />
          <label className="block space-y-1">
            <span className="text-fg-muted">pr-grind</span>
            <Select value={form.grind} onChange={(e) => set("grind", e.target.value)} className={inputCls}>
              <option value="off">Off</option>
              <option value="simple">Simple</option>
              <option value="full">Full</option>
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-fg-muted">Auto-merge</span>
            <Select value={form.auto_merge} onChange={(e) => set("auto_merge", e.target.value)} className={inputCls}>
              <option value="off">Off</option>
              {GATES.map((g) => (
                <option key={g.value} value={g.value}>
                  On · {g.label.toLowerCase()}
                </option>
              ))}
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-fg-muted">Push queue</span>
            <Select value={form.push_queue} onChange={(e) => set("push_queue", e.target.value)} className={inputCls}>
              <option value="off">Off</option>
              <option value="on">On</option>
              <option value="rr">On · round-robin</option>
            </Select>
          </label>
        </div>
        {needsGrind && <div className="text-warning">This merge gate needs pr-grind. Turn pr-grind on, or pick approval or no gate.</div>}
        <label className="flex items-center gap-2 text-fg">
          <input type="checkbox" checked={form.refine} onChange={(e) => set("refine", e.target.checked)} />
          Refine issues without the refined label in their own pane
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <RoleAgentSelect role="parent" label="Default agent" value={form.parent_engine} onChange={(v) => set("parent_engine", v)} />
          <RoleAgentSelect role="implement" label="Implement" value={form.implement_engine} onChange={(v) => set("implement_engine", v)} />
          <RoleAgentSelect role="grind" label="pr-grind" value={form.grind_engine} onChange={(v) => set("grind_engine", v)} />
          <RoleAgentSelect role="refine" label="Refine" value={form.refine_engine} onChange={(v) => set("refine_engine", v)} />
          <label className="block space-y-1">
            <span className="text-fg-muted">Implement model</span>
            <input value={form.engine_model} onChange={(e) => set("engine_model", e.target.value)} placeholder="Agent default" className={inputCls} />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-fg-muted">Destination</span>
          <input value={form.destination} onChange={(e) => set("destination", e.target.value)} className={inputCls} />
        </label>
        <label className="block space-y-1">
          <span className="text-fg-muted">Owner rules (replaces all current rules)</span>
          <textarea value={form.note} onChange={(e) => set("note", e.target.value)} rows={3} placeholder="e.g. No Docker. Test only the code you change." className={inputCls} />
        </label>
        <div className="text-fg-muted">
          Agents and rules reach sessions opened from now on. Open sessions, the coordinator&apos;s included, keep what they started with.
        </div>
        <ActResult error={error} info={info} />
      </div>
    </Dialog>
  );
}
