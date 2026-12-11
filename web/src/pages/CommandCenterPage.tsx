import { useEffect, useRef, useState } from "react";
import Select from "../components/Select";
import { useFollow } from "../lib/useFollow";
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  MessageSquare,
  Pin,
  Play,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  Engine,
  PermissionMode,
  PinnedAction,
  ProjectRecord,
  RunRecord,
  SlackTemplate,
} from "../types";
import { EngineBadge, StatusBadge } from "../components/StatusBadge";
import SearchableSelect from "../components/SearchableSelect";
import { QuickNotesHomeWidget } from "../components/quick-notes/QuickNotesHomeWidget";

interface CommandCenterPageProps {
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); local selectors write back to it. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  pinnedActions: PinnedAction[];
  runs: RunRecord[];
  slackTemplates: SlackTemplate[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onQuickRun: (params: {
    project_id?: string | null;
    skill_id?: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title?: string;
  }) => Promise<void>;
  onDeletePin: (id: string) => Promise<void>;
  onSelectRun: (runId: string) => void;
  onTriggerSlack: (tpl: SlackTemplate) => void;
  onNavigate: (tab: string) => void;
  onOpenQuickNote?: (noteId?: string) => void;
}

/** Recurring runs from PLAYBOOK flows 8 and 10 plus the personal monthly update. */
const ROUTINES: { title: string; when: string; skill_id: string; prompt: string; desc: string; docsRepo?: boolean }[] = [
  { title: "Day-End Reconcile", when: "Every day", skill_id: "blubird:day-end-reconcile", prompt: "", desc: "Slack + GitHub activity into your worklog and board." },
  { title: "Weekly Review", when: "Every week", skill_id: "blubird:weekly-review", prompt: "", desc: "Last week's deliveries and next week's plan ticket." },
  { title: "Security Sweep", when: "Every week", skill_id: "blubird:security-sweep", prompt: "", desc: "Scan every repo of the product; one security issue per fix.", docsRepo: true },
  { title: "Monthly Update", when: "Every month", skill_id: "workflow:monthly-update", prompt: "", desc: "Merged-to-master features as the all-hands update.", docsRepo: true },
  { title: "Mine PR Learnings", when: "Periodically", skill_id: "blubird:skill-feedback", prompt: "reconcile", desc: "Recurring lessons from closed PRs into skill edits." },
];

export function CommandCenterPage({
  projects,
  selectedProjectId,
  onSelectProjectId,
  pinnedActions,
  runs,
  slackTemplates,
  defaultEngine,
  defaultPermissionMode,
  onQuickRun,
  onDeletePin,
  onSelectRun,
  onTriggerSlack,
  onNavigate,
  onOpenQuickNote,
}: CommandCenterPageProps) {
  const [prompt, setPrompt] = useState("");
  const [routineError, setRoutineError] = useState("");
  // Follows the global project; "Home directory" is a local-only override.
  const [projectId, setProjectId] = useFollow(selectedProjectId);
  const [engine, setEngine] = useState<Engine>(defaultEngine);
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>(defaultPermissionMode);
  // Docs-repo routines run in the product's Documentation Repo: the selected project if it is one,
  // otherwise the product the selected repo belongs to.
  const selectedProject = projects.find((p) => p.id === projectId);
  const docsProject =
    selectedProject?.kind === "product_docs"
      ? selectedProject
      : projects.find((p) => p.kind === "product_docs" && p.id === selectedProject?.parent_product_id) ?? null;
  const [launching, setLaunching] = useState(false);
  const [actionError, setActionError] = useState("");
  const userTouchedEngineRef = useRef(false);
  const userTouchedPermRef = useRef(false);

  useEffect(() => {
    if (!userTouchedEngineRef.current) {
      setEngine(defaultEngine);
    }
  }, [defaultEngine]);

  useEffect(() => {
    if (!userTouchedPermRef.current) {
      setPermissionMode(defaultPermissionMode);
    }
  }, [defaultPermissionMode]);

  const waitingRuns = runs.filter((r) => r.status === "waiting_for_input");
  const activeRuns = runs.filter(
    (r) => r.status === "running" || r.status === "queued"
  );

  const handleLaunchPrompt = async () => {
    if (!prompt.trim() || launching) return;
    setLaunching(true);
    setActionError("");
    try {
      await onQuickRun({
        project_id: projectId || null,
        prompt: prompt.trim(),
        engine,
        permission_mode: permissionMode,
      });
      setPrompt("");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to launch run");
    } finally {
      setLaunching(false);
    }
  };

  const handleRunPinned = async (act: PinnedAction) => {
    setActionError("");
    try {
      await onQuickRun({
        project_id: act.project_id,
        skill_id: act.skill_id,
        prompt: act.default_args || "",
        engine: act.engine,
        permission_mode: act.permission_mode,
        title: act.title,
      });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to run pinned action");
    }
  };

  const handleDeletePinned = async (id: string) => {
    setActionError("");
    try {
      await onDeletePin(id);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to remove pinned action");
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-3 sm:space-y-6 sm:p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Command Center
          </h1>
          <p className="text-xs text-zinc-400">
            Dispatch agents, answer waiting prompts, and fire daily workflows without leaving one surface.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onNavigate("projects")}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 md:min-h-0 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Browse Issues <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => onNavigate("skills")}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 md:min-h-0 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Sparkles className="h-3.5 w-3.5" /> All Skills
          </button>
        </div>
      </div>

      {/* Quick Prompt Bar */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 sm:p-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-zinc-400">
          <span>Quick Agent Prompt / Slash Command</span>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <SearchableSelect
              value={projectId}
              onChange={(v) => {
                setProjectId(v);
                if (v) onSelectProjectId(v);
              }}
              searchPlaceholder="Search projects…"
              className="w-full max-w-full sm:w-auto !rounded-md !px-2 !py-1"
              options={[
                { value: "", label: "Home directory" },
                ...projects.map((p) => ({ value: p.id, label: p.name, hint: p.github_repo || p.path })),
              ]}
            />
            <Select
              value={engine}
              onChange={(e) => {
                userTouchedEngineRef.current = true;
                setEngine(e.target.value as Engine);
              }}
              className="min-h-10 min-w-0 basis-[calc(50%-0.25rem)] grow rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none sm:basis-auto sm:grow-0 md:min-h-0"
            >
              <option value="claude">Claude Code</option>
              <option value="agy">Antigravity</option>
            </Select>
            <Select
              value={permissionMode}
              onChange={(e) => {
                userTouchedPermRef.current = true;
                setPermissionMode(e.target.value as PermissionMode);
              }}
              className="min-h-10 min-w-0 basis-[calc(50%-0.25rem)] grow rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none sm:basis-auto sm:grow-0 md:min-h-0"
            >
              <option value="accept-edits">Accept Edits</option>
              <option value="auto">Auto</option>
              <option value="plan">Plan</option>
            </Select>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleLaunchPrompt()}
            placeholder="e.g. /blubird:implement-issue 142, or /blubird:day-end-reconcile, or ask anything..."
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
          />
          <button
            disabled={launching || !prompt.trim()}
            onClick={handleLaunchPrompt}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {launching ? "Running..." : "Launch"}
          </button>
        </div>
        {actionError && (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{actionError}</span>
          </div>
        )}
      </div>

      {/* Waiting For Input Banner */}
      {waitingRuns.length > 0 && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 sm:p-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
            <AlertCircle className="h-4 w-4" />
            {waitingRuns.length} Run{waitingRuns.length > 1 ? "s" : ""} Waiting for Your Input
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {waitingRuns.map((r) => (
              <button
                key={r.id}
                onClick={() => onSelectRun(r.id)}
                className="flex min-h-12 min-w-0 items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-zinc-950/70 px-3.5 py-2.5 text-left hover:bg-zinc-900"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <EngineBadge engine={r.engine} />
                    <span className="min-w-0 truncate text-xs font-medium text-zinc-100">
                      {r.title}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[11px] text-amber-200/80">
                    Click to answer & resume
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-amber-300" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Routines (PLAYBOOK flow 10 + recurring) */}
      <div className="space-y-3">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <CalendarClock className="h-3.5 w-3.5" /> Routines
        </h2>
        {routineError && <div className="text-xs text-rose-400">{routineError}</div>}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {ROUTINES.map((r) => {
            const target = r.docsRepo ? docsProject : null;
            const disabled = r.docsRepo && !docsProject;
            return (
              <button
                key={r.skill_id + r.prompt}
                disabled={disabled}
                onClick={async () => {
                  setRoutineError("");
                  try {
                    await onQuickRun({
                      project_id: target?.id ?? null,
                      skill_id: r.skill_id,
                      prompt: r.prompt,
                      engine,
                      permission_mode: permissionMode,
                      title: `${r.title}${target ? ` · ${target.name}` : ""}`,
                    });
                  } catch (e) {
                    setRoutineError(e instanceof Error ? e.message : "Failed to launch");
                  }
                }}
                title={disabled ? "Select a product docs repo in the project picker above" : r.desc}
                className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-left hover:border-indigo-500/40 hover:bg-zinc-900 disabled:opacity-40"
              >
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">{r.when}</div>
                <div className="mt-0.5 text-sm font-medium text-zinc-100">{r.title}</div>
                <div className="mt-1 line-clamp-2 text-[11px] text-zinc-400">{r.desc}</div>
                <div className="mt-1.5 truncate font-mono text-[10px] text-indigo-300">
                  /{r.skill_id} {r.prompt}
                  {r.docsRepo && <span className="text-zinc-500"> · docs repo</span>}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-5 sm:gap-6 lg:grid-cols-3">
        {/* Pinned Actions */}
        <div className="min-w-0 space-y-3 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Pin className="h-3.5 w-3.5" /> Pinned Workflow Actions
            </h2>
            <button
              onClick={() => onNavigate("skills")}
              className="inline-flex min-h-10 items-center text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
            >
              + Pin from Skills
            </button>
          </div>
          {pinnedActions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
              No pinned actions yet. Open <span className="text-zinc-300">Skills Catalog</span> and pin your daily workflows (e.g.{" "}
              <code className="text-zinc-300">/blubird:day-end-reconcile</code>,{" "}
              <code className="text-zinc-300">/blubird:weekly-review</code>).
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {pinnedActions.map((act) => (
                <div
                  key={act.id}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <EngineBadge engine={act.engine} />
                      <span className="truncate text-sm font-medium text-zinc-100">
                        {act.title}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-zinc-500">
                      {act.skill_id} {act.default_args || ""}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() => handleRunPinned(act)}
                      className="rounded-lg bg-indigo-600 p-3 text-white md:p-2 hover:bg-indigo-500"
                      title="Run action"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeletePinned(act.id)}
                      className="rounded-lg p-3 text-zinc-500 md:p-2 hover:bg-zinc-800 hover:text-rose-400"
                      title="Unpin"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Active & Recent Runs */}
          <div className="pt-2">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Active & Recent Runs ({activeRuns.length} live)
              </h2>
              <button
                onClick={() => onNavigate("runs")}
                className="inline-flex min-h-10 items-center text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
              >
                View all
              </button>
            </div>
            <div className="divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/50">
              {runs.slice(0, 6).map((r) => (
                <button
                  key={r.id}
                  onClick={() => onSelectRun(r.id)}
                  className="flex min-h-12 w-full items-center justify-between px-3 py-3 text-left sm:px-4 hover:bg-zinc-800/50"
                >
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <EngineBadge engine={r.engine} />
                      <StatusBadge status={r.status} activity={r.activity} hasPendingQuestion={Boolean(r.pending_question_json)} />
                      <span className="truncate text-sm font-medium text-zinc-100">
                        {r.title}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                      {r.repo_path}
                    </div>
                  </div>
                  <ArrowRight className="ml-3 h-4 w-4 shrink-0 text-zinc-500" />
                </button>
              ))}
              {runs.length === 0 && (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No runs yet. Launch a prompt above or dispatch issues from Projects.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Quick Slack Actions */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <MessageSquare className="h-3.5 w-3.5" /> Quick Slack
            </h2>
            <button
              onClick={() => onNavigate("slack")}
              className="inline-flex min-h-10 items-center text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
            >
              Manage
            </button>
          </div>
          <div className="space-y-2.5">
            {slackTemplates.map((tpl) => (
              <button
                key={tpl.id}
                onClick={() => onTriggerSlack(tpl)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 text-left hover:border-emerald-500/40 hover:bg-zinc-900 transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-zinc-100">
                    {tpl.name}
                  </span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    {tpl.recipient_label || "Pick target"}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                  {tpl.body_template}
                </p>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Quick Notes Widget */}
      <QuickNotesHomeWidget
        onOpenNote={(noteId) => {
          if (onOpenQuickNote) onOpenQuickNote(noteId);
          else onNavigate("quick-notes");
        }}
      />
    </div>
  );
}
