// @ui-tokens
import { Tooltip } from "../components/ui/Tooltip";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  MessageSquare,
  Pin,
  Play,
  PinOff,
  Send,
  Sparkles,
} from "lucide-react";
import { api } from "../api";
import type {
  SkillSummary,
  Engine,
  PermissionMode,
  PinnedAction,
  ProjectRecord,
  RunRecord,
  SlackTemplate,
} from "../types";
import { useAgentLaunch } from "../lib/agentLaunch";
import { mentionsFrontdoor } from "../lib/mentions";
import { AgentPicker } from "../components/AgentPicker";
import { HostPicker } from "../components/HostPicker";
import { useLaunchHost } from "../lib/hosts";
import { choiceFields, type AgentChoice } from "../lib/agents";
import { useQuickPromptLaunch } from "../lib/useQuickPromptLaunch";
import { ShortcutKbd } from "../components/ui/Kbd";
import { formatDuration, formatFullTime, formatTime } from "../lib/format";
import { permissionModeInfo } from "../lib/permissionMode";
import { runDisplayState } from "../lib/runDisplayState";
import { isPinnedRun, sortRuns } from "../lib/runList";
import { fillDate } from "../lib/slackText";
import { formatFollowUpLabel, isTemplateFollowUp, isTemplateVisible } from "../lib/slackTemplates";
import { useToast } from "../lib/toast";
import { EngineBadge, StatusBadge } from "../components/StatusBadge";
import { HomePulseStrip } from "../components/HomePulseStrip";
import { QuickNotesHomeWidget } from "../components/quick-notes/QuickNotesHomeWidget";
import { ScheduledRoutinesSection } from "../components/ScheduledRoutinesSection";
import { SkillPromptInput, composeSkillPrompt } from "../components/SkillPromptInput";
import { SlackMrkdwnPreview } from "../components/SlackMrkdwnPreview";
import { AgentUsageCard } from "../components/AgentUsageCard";
import { AppLink } from "../components/ui/AppLink";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { PermissionModeSelect } from "../components/ui/PermissionModeSelect";
import { ProjectLabel, useGlobalProject } from "../components/ui/ProjectScope";
import { Switch } from "../components/ui/Switch";
import { ErrorState } from "../components/ui/ListState";

interface CommandCenterPageProps {
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); this page only reads it, through `useGlobalProject`. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  pinnedActions: PinnedAction[];
  runs: RunRecord[];
  slackTemplates: SlackTemplate[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  /** Kept so App.tsx compiles; launches go through `useAgentLaunch` and `api.createRun` (D13). */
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

const SLACK_SHOWN = 4;
const RUNS_SHOWN = 6;
const EXAMPLE_SKILLS = ["/blubird:day-end-reconcile", "/blubird:weekly-review"];

/** A title that is an absolute path or URL reads as its last segment. */
function shortTitle(title: string): string {
  const t = title.trim();
  if (/^(\/|~\/|[A-Za-z]:[\\/]|https?:\/\/)/.test(t)) {
    const last = t.split(/[\\/]/).filter(Boolean).pop();
    if (last) return last;
  }
  return title;
}

function runDuration(r: RunRecord): string | null {
  if (!r.started_at || !r.finished_at) return null;
  const ms = new Date(r.finished_at).getTime() - new Date(r.started_at).getTime();
  return Number.isFinite(ms) && ms >= 0 ? formatDuration(ms) : null;
}

const sectionTitle = "flex items-center gap-2 text-body font-semibold text-fg";
const sectionLink = "hit-target inline-flex items-center text-caption text-accent hover:underline";

export function CommandCenterPage({
  projects,
  pinnedActions,
  runs,
  slackTemplates,
  defaultEngine,
  defaultPermissionMode,
  onDeletePin,
  onSelectRun,
  onTriggerSlack,
  onNavigate,
  onOpenQuickNote,
}: CommandCenterPageProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const launch = useAgentLaunch();
  const { projectId } = useGlobalProject();
  // Observes App's ["runs"] query (no fetch of its own) so a failed list shows here with Retry.
  const runsQuery = useQuery({ queryKey: ["runs"], queryFn: () => api.listRuns(), enabled: false });
  const [prompt, setPrompt] = useState("");
  const [promptSkill, setPromptSkill] = useState<SkillSummary | null>(null);
  const composedPrompt = composeSkillPrompt(promptSkill, prompt);
  const [homeDir, setHomeDir] = useState(false);
  const toFrontdoor = mentionsFrontdoor(composedPrompt);
  const mentionProject = homeDir ? null : projectId || null;
  const mentionScope = useMemo(() => ({ projectId: mentionProject }), [mentionProject]);
  const [agent, setAgent] = useState<AgentChoice>({ engine: defaultEngine });
  const engine = agent.engine;
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>(defaultPermissionMode);
  const { launching, launchError, launchPrompt } = useQuickPromptLaunch(projects);
  const launchHost = useLaunchHost(homeDir ? null : projects.find((p) => p.id === projectId), engine);
  const userTouchedEngineRef = useRef(false);
  const userTouchedPermRef = useRef(false);

  useEffect(() => {
    if (!userTouchedEngineRef.current) {
      setAgent({ engine: defaultEngine });
    }
  }, [defaultEngine]);

  useEffect(() => {
    if (!userTouchedPermRef.current) {
      setPermissionMode(defaultPermissionMode);
    }
  }, [defaultPermissionMode]);

  const waitingRuns = runs.filter((r) => runDisplayState(r) === "needs_you");
  const liveCount = runs.filter((r) => runDisplayState(r) === "live").length;
  const isActive = (r: RunRecord) => {
    const st = runDisplayState(r);
    return st === "live" || st === "needs_you";
  };
  const pinnedShown = sortRuns(runs.filter(isPinnedRun));
  const unpinnedRuns = runs.filter((r) => !isPinnedRun(r));
  const shownRuns = [...unpinnedRuns.filter(isActive), ...unpinnedRuns.filter((r) => !isActive(r))].slice(0, RUNS_SHOWN);
  const activeShown = shownRuns.filter(isActive);
  const recentShown = shownRuns.filter((r) => !isActive(r));
  const projectName = (id?: string | null) => projects.find((p) => p.id === id)?.name;

  const handleLaunchPrompt = async () => {
    const res = await launchPrompt({
      prompt,
      skill: promptSkill,
      projectId: projectId || null,
      homeDir,
      host: launchHost.host,
      engine,
      ...choiceFields(agent),
      permissionMode,
    });
    if (res.ok) {
      setPrompt("");
      setPromptSkill(null);
    }
  };

  const handleRunPinned = (act: PinnedAction) =>
    launch({
      title: act.title,
      mode: act.permission_mode,
      skillOrPrompt: act.skill_id,
      args: act.default_args || undefined,
      repo: projectName(act.project_id),
      engine: act.engine,
      start: async (override) => {
        const created = await api.createRun({
          project_id: act.project_id,
          skill_id: act.skill_id,
          prompt: act.default_args || "",
          engine: override ? override.engine : act.engine,
          ...(override ? { model: override.model } : choiceFields(act)),
          permission_mode: act.permission_mode,
          title: act.title,
        });
        await qc.invalidateQueries({ queryKey: ["runs"] });
        return created;
      },
    });

  const handleUnpin = async (act: PinnedAction) => {
    try {
      await onDeletePin(act.id);
    } catch (e) {
      toast.error(`Could not unpin ${act.title}: ${e instanceof Error ? e.message : String(e)}`, () => handleUnpin(act));
      return;
    }
    toast.undo({
      message: `Unpinned ${act.title}`,
      onUndo: async () => {
        await api.createPinnedAction({
          title: act.title,
          skill_id: act.skill_id,
          engine: act.engine,
          ...choiceFields(act),
          project_id: act.project_id,
          permission_mode: act.permission_mode,
          default_args: act.default_args ?? undefined,
        });
        await qc.invalidateQueries({ queryKey: ["pinned-actions"] });
      },
    });
  };

  const renderRun = (r: RunRecord) => {
    const dur = runDuration(r);
    const proj = projectName(r.project_id);
    return (
      <button
        key={r.id}
        type="button"
        onClick={() => onSelectRun(r.id)}
        className="hit-target flex min-h-12 w-full items-center justify-between px-3 py-3 text-left hover:bg-line/50 sm:px-4"
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {isPinnedRun(r) && <Pin className="h-3 w-3 shrink-0 fill-current text-warning" aria-label="Pinned" />}
            <EngineBadge engine={r.engine} />
            <StatusBadge status={r.status} activity={r.activity} hasPendingQuestion={Boolean(r.pending_question_json)} />
            <span className="truncate text-body font-medium text-fg">{shortTitle(r.title)}</span>
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-caption text-fg-muted">
            {proj && <span className="truncate">{proj}</span>}
            {proj && <span aria-hidden>·</span>}
            {/* Not focusable (no <Time> tabIndex): a focusable tooltip here would be a 16px touch target inside the row (A-33). */}
            <Tooltip content={formatFullTime(r.started_at ?? r.created_at)}>
              <time dateTime={r.started_at ?? r.created_at}>{formatTime(r.started_at ?? r.created_at)}</time>
            </Tooltip>
            {dur && (
              <>
                <span aria-hidden>·</span>
                <span>{dur}</span>
              </>
            )}
          </div>
        </div>
        <ArrowRight className="ml-3 h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
      </button>
    );
  };

  const [showAllSlack, setShowAllSlack] = useState(false);
  const [dismissingSlackId, setDismissingSlackId] = useState<string | null>(null);
  const visibleSlackTemplates = useMemo(
    () => slackTemplates.filter(isTemplateVisible),
    [slackTemplates]
  );
  const hiddenSlackCount = slackTemplates.length - visibleSlackTemplates.length;
  const activeSlackList = showAllSlack ? slackTemplates : visibleSlackTemplates;
  const slackShown = activeSlackList.slice(0, SLACK_SHOWN);

  const dismissSlackFollowup = async (tplId: string) => {
    setDismissingSlackId(tplId);
    try {
      await api.dismissSlackFollowup(tplId);
      await qc.invalidateQueries({ queryKey: ["slack-templates"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to dismiss follow-up");
    } finally {
      setDismissingSlackId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-3 sm:space-y-6 sm:p-4 md:p-6">
      <PageHeader
        title="Home"
        subtitle="Dispatch agents, answer waiting prompts, and fire daily workflows from one place."
        actions={
          <>
            <button
              type="button"
              onClick={() => onNavigate("projects")}
              className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line"
            >
              Browse issues <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onNavigate("skills")}
              className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden /> All skills
            </button>
          </>
        }
      />

      {/* Cross-Project Today / Pulse Strip */}
      <HomePulseStrip runs={runs} onSelectRun={onSelectRun} />

      {/* Quick Prompt Bar */}
      <div className="rounded-xl border border-line bg-raised p-3 sm:p-4">
        <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2 text-caption font-medium text-fg-muted">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span id="home-prompt-label" className="text-body font-semibold text-fg">Ask an agent or run a skill</span>
              <span className="hidden items-center gap-1 text-caption font-normal text-fg-muted sm:inline-flex">
                <ShortcutKbd id="quickprompt.open" /> anywhere
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span className={`min-w-0 ${homeDir ? "opacity-50" : ""}`}>
                <ProjectLabel />
              </span>
              <Switch checked={homeDir} onChange={setHomeDir} label="Run in home directory" />
            </div>
          </div>
          <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
            <Field label="Agent" className="min-w-0 basis-full sm:basis-auto sm:w-[28rem]">
              <AgentPicker
                value={agent}
                onChange={(c) => {
                  userTouchedEngineRef.current = true;
                  setAgent(c);
                }}
              />
            </Field>
            <HostPicker launch={launchHost} className="min-w-0 basis-[calc(50%-0.25rem)] sm:basis-auto" />
            <Field label="Permission mode" className="min-w-0 basis-[calc(50%-0.25rem)] sm:basis-auto">
              <PermissionModeSelect
                aria-label={`Permission mode: ${permissionModeInfo(permissionMode)?.label ?? permissionMode}`}
                value={permissionMode}
                onChange={(m) => {
                  userTouchedPermRef.current = true;
                  setPermissionMode(m);
                }}
                className="w-full min-w-0 rounded-md border border-line bg-surface px-2 text-caption text-fg outline-none sm:min-w-44"
              />
            </Field>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <SkillPromptInput
            value={prompt}
            onValueChange={setPrompt}
            skill={promptSkill}
            onSkillChange={setPromptSkill}
            mentionScope={mentionScope}
            rows={1}
            autoGrow
            maxAutoGrowHeight={160}
            wrapperClassName="min-w-0 flex-1"
            aria-labelledby="home-prompt-label"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleLaunchPrompt();
              }
            }}
            placeholder="Ask, type / for a skill or @ for files and @frontdoor"
            className="min-h-11 w-full resize-none rounded-lg border border-line bg-surface px-3.5 py-2.5 text-body text-fg placeholder-fg-muted outline-none focus:border-accent"
          />
          <div className="flex shrink-0 items-center gap-2">
            <PermissionModeChip mode={permissionMode} />
            <button
              type="button"
              disabled={launching || !composedPrompt}
              onClick={() => void handleLaunchPrompt()}
              className="control-lg inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden />
              {launching ? (toFrontdoor ? "Sending…" : "Starting…") : toFrontdoor ? "Send to frontdoor" : "Launch"}
            </button>
          </div>
        </div>
        {launchError && (
          <div role="alert" className="mt-2.5 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">Could not start the run: {launchError}. Your text is kept.</span>
            <button
              type="button"
              onClick={() => void handleLaunchPrompt()}
              disabled={launching || !composedPrompt}
              className="control shrink-0 rounded-md border border-danger/40 px-2 text-caption font-medium hover:bg-danger/10 disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        )}
      </div>

      {/* Agent plan usage (Claude / Antigravity, 5h + 7d) */}
      <AgentUsageCard />

      {/* Waiting For Input Banner */}
      {waitingRuns.length > 0 && (
        <div className="rounded-xl border border-warning/35 bg-warning/10 p-3 sm:p-4">
          <div className="flex items-center gap-2 text-caption font-semibold text-warning">
            <AlertCircle className="h-4 w-4" aria-hidden />
            {waitingRuns.length} run{waitingRuns.length > 1 ? "s" : ""} waiting for your input
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {waitingRuns.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onSelectRun(r.id)}
                className="hit-target flex min-h-12 min-w-0 items-center justify-between gap-2 rounded-lg border border-warning/30 bg-surface px-3.5 py-2.5 text-left hover:bg-raised"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <EngineBadge engine={r.engine} />
                    <span className="min-w-0 truncate text-caption font-medium text-fg">
                      {shortTitle(r.title)}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-caption text-warning">
                    Click to answer & resume
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-warning" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Scheduled routines */}
      <ScheduledRoutinesSection
        projects={projects}
        defaultEngine={defaultEngine}
        defaultPermissionMode={defaultPermissionMode}
        onSelectRun={onSelectRun}
        onNavigate={onNavigate}
      />

      {/* Pinned Actions */}
      <div className="min-w-0 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className={sectionTitle}>
            <Pin className="h-3.5 w-3.5" aria-hidden /> Pinned workflow actions
          </h2>
          <button type="button" onClick={() => onNavigate("skills")} className={sectionLink}>
            + Pin from Skills
          </button>
        </div>
        {pinnedActions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line p-6 text-center text-caption text-fg-muted">
            No pinned actions yet. Open the Skills catalog and pin your daily workflows, for example{" "}
            {EXAMPLE_SKILLS.map((sk, i) => (
              <span key={sk}>
                {i > 0 && ", "}
                <button
                  type="button"
                  onClick={() => onNavigate("skills")}
                  className="hit-target inline-flex items-center font-mono text-fg underline decoration-dotted hover:text-accent"
                >
                  {sk}
                </button>
              </span>
            ))}
            .
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pinnedActions.map((act) => (
              <div
                key={act.id}
                className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-line bg-raised p-3.5"
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <EngineBadge engine={act.engine} />
                    <span className="truncate text-body font-medium text-fg">{act.title}</span>
                  </div>
                  <div className="mt-1 flex min-w-0 items-center gap-2">
                    <PermissionModeChip mode={act.permission_mode} />
                    <span className="truncate font-mono text-caption text-fg-muted">
                      {act.skill_id} {act.default_args || ""}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <IconButton label={`Run ${act.title}`} onClick={() => void handleRunPinned(act)} className="bg-accent !text-surface hover:!bg-accent/90">
                    <Play className="h-3.5 w-3.5" aria-hidden />
                  </IconButton>
                  <IconButton label={`Unpin ${act.title}`} onClick={() => void handleUnpin(act)}>
                    <PinOff className="h-3.5 w-3.5" aria-hidden />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active and recent runs */}
      <div className="min-w-0 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className={sectionTitle}>Active and recent runs ({liveCount} live)</h2>
          <AppLink tab="runs" className={sectionLink}>
            View all
          </AppLink>
        </div>
        <div className="overflow-hidden rounded-xl border border-line bg-raised">
          {pinnedShown.length > 0 && (
            <div>
              <div className="border-b border-line px-3 py-1.5 text-caption font-medium text-fg-muted sm:px-4">Pinned</div>
              <div className="divide-y divide-line">{pinnedShown.map(renderRun)}</div>
            </div>
          )}
          {activeShown.length > 0 && (
            <div className={pinnedShown.length > 0 ? "border-t border-line" : ""}>
              <div className="border-b border-line px-3 py-1.5 text-caption font-medium text-fg-muted sm:px-4">Active</div>
              <div className="divide-y divide-line">{activeShown.map(renderRun)}</div>
            </div>
          )}
          {recentShown.length > 0 && (
            <div className={pinnedShown.length > 0 || activeShown.length > 0 ? "border-t border-line" : ""}>
              <div className="border-b border-line px-3 py-1.5 text-caption font-medium text-fg-muted sm:px-4">Recent</div>
              <div className="divide-y divide-line">{recentShown.map(renderRun)}</div>
            </div>
          )}
          {runsQuery.isError && (
            <ErrorState
              message={`Could not load runs: ${runsQuery.error instanceof Error ? runsQuery.error.message : String(runsQuery.error)}`}
              onRetry={() => void runsQuery.refetch()}
            />
          )}
          {runs.length === 0 && !runsQuery.isError && (
            <div className="p-6 text-center text-caption text-fg-muted">
              No runs yet. Launch a prompt above or dispatch issues from Projects.
            </div>
          )}
        </div>
      </div>

      {/* Quick Notes Widget */}
      <QuickNotesHomeWidget
        onOpenNote={(noteId) => {
          if (onOpenQuickNote) onOpenQuickNote(noteId);
          else onNavigate("quick-notes");
        }}
      />

      {/* Quick Slack Actions */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className={sectionTitle}>
            <MessageSquare className="h-3.5 w-3.5" aria-hidden /> Quick Slack
          </h2>
          <div className="flex items-center gap-3">
            {hiddenSlackCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllSlack((v) => !v)}
                className={sectionLink}
              >
                {showAllSlack ? "Suggested only" : `Show all (${slackTemplates.length})`}
              </button>
            )}
            <button type="button" onClick={() => onNavigate("slack")} className={sectionLink}>
              Manage{activeSlackList.length > SLACK_SHOWN ? ` (${activeSlackList.length - SLACK_SHOWN} more)` : ""}
            </button>
          </div>
        </div>
        {slackShown.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-raised px-4 py-3 text-caption text-fg-muted">
            <span>No templates suggested right now.</span>
            {slackTemplates.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllSlack(true)}
                className="control rounded-lg border border-line px-2.5 text-caption font-medium text-fg hover:bg-line"
              >
                Show all ({slackTemplates.length})
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {slackShown.map((tpl) => {
              const followUp = isTemplateFollowUp(tpl);
              const followUpLabel = formatFollowUpLabel(tpl);
              const hidden = !isTemplateVisible(tpl);
              return (
                <div
                  key={tpl.id}
                  className={`flex min-w-0 flex-col gap-2 rounded-xl border p-3.5 ${
                    followUp
                      ? "border-accent/50 bg-accent/5"
                      : hidden
                        ? "border-line bg-raised opacity-75"
                        : "border-line bg-raised"
                  }`}
                >
                  {followUpLabel && (
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-caption font-medium text-accent">
                        {followUpLabel}
                      </span>
                      <button
                        type="button"
                        disabled={dismissingSlackId === tpl.id}
                        onClick={() => dismissSlackFollowup(tpl.id)}
                        className="shrink-0 rounded px-1.5 py-0.5 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-50"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-body font-medium text-fg">{tpl.name}</span>
                    {!tpl.recipient_label && (
                      <span className="shrink-0 rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-caption text-warning">
                        No target
                      </span>
                    )}
                  </div>
                  {hidden && tpl.suggestion?.reason && (
                    <span className="text-caption text-fg-muted">{tpl.suggestion.reason}</span>
                  )}
                  <SlackMrkdwnPreview text={fillDate(tpl.body_template)} className="line-clamp-3 flex-1 !text-caption" />
                  <button
                    type="button"
                    onClick={() => onTriggerSlack(tpl)}
                    className={`control inline-flex items-center justify-center gap-1.5 self-start rounded-lg px-3 text-caption font-medium ${
                      followUp
                        ? "bg-accent font-semibold text-surface hover:bg-accent/90"
                        : "border border-line text-fg hover:bg-line"
                    }`}
                  >
                    Send to {tpl.recipient_label || "a target"}…
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
