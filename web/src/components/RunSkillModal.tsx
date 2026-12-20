// @ui-tokens
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderGit2, Pin, Play } from "lucide-react";
import { api } from "../api";
import { AgentPicker } from "./AgentPicker";
import { VoiceTextarea } from "./DictationControls";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { PermissionModeChip } from "./ui/PermissionModeChip";
import { PermissionModeSelect } from "./ui/PermissionModeSelect";
import { Switch } from "./ui/Switch";
import { useAgentLaunch } from "../lib/agentLaunch";
import { ProjectLabel } from "./ui/ProjectScope";
import { choiceFields, type AgentChoice } from "../lib/agents";
import { useLaunchHost } from "../lib/hosts";
import { HostNote, HostPicker } from "./HostPicker";
import type { Engine, PermissionMode, ProjectRecord, SkillSummary } from "../types";

interface RunSkillModalProps {
  skill: SkillSummary | null;
  projects: ProjectRecord[];
  /** Global project: the target each time the modal opens. */
  selectedProjectId: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onClose: () => void;
  /** Kept for `App.tsx`; the run is started through `useAgentLaunch` instead. */
  onLaunch: (params: {
    project_id?: string | null;
    skill_id: string;
    prompt: string;
    engine: Engine;
    model?: string;
    effort?: string;
    permission_mode: PermissionMode;
    title: string;
  }) => Promise<void>;
  onPin?: (params: {
    title: string;
    skill_id: string;
    engine: Engine;
    model?: string;
    effort?: string;
    project_id?: string | null;
    permission_mode: PermissionMode;
    default_args: string;
  }) => Promise<void>;
}

const fieldCls =
  "control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg placeholder:text-fg-muted focus:border-accent";
const textareaCls =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-body text-fg placeholder:text-fg-muted focus:border-accent";

const secondaryBtn =
  "control inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-body font-medium text-fg hover:bg-line disabled:opacity-50 max-sm:flex-1";

export function RunSkillModal({
  skill,
  projects,
  selectedProjectId,
  defaultEngine,
  defaultPermissionMode,
  onClose,
  onPin,
}: RunSkillModalProps) {
  const launch = useAgentLaunch();
  const qc = useQueryClient();
  const [home, setHome] = useState(false);
  const [agent, setAgent] = useState<AgentChoice>({ engine: defaultEngine });
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(defaultPermissionMode);
  const [argsText, setArgsText] = useState("");
  const [pinning, setPinning] = useState(false);
  const [pinTitle, setPinTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (skill) {
      setAgent({ engine: defaultEngine });
      setPermissionMode(defaultPermissionMode);
      setArgsText("");
      setPinTitle(skill.name.replace(/-/g, " "));
      setPinning(false);
      setHome(false);
      setError("");
    }
  }, [skill, defaultEngine, defaultPermissionMode]);

  const project = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null;
  const projectId = home ? null : (project?.id ?? null);
  const launchHost = useLaunchHost(home ? null : project, agent.engine);
  const repo = home || !project ? "Home directory" : project.github_repo || project.path;

  const handleRun = async () => {
    if (!skill || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const run = await launch({
        title: skill.command,
        mode: permissionMode,
        skillOrPrompt: skill.command,
        args: argsText.trim() || undefined,
        repo,
        engine: agent.engine,
        model: agent.model,
        start: async (override) => {
          const created = await api.createRun({
            project_id: projectId,
            skill_id: skill.id,
            prompt: argsText,
            engine: override ? override.engine : agent.engine,
            ...(override ? { model: override.model } : choiceFields(agent)),
            permission_mode: permissionMode,
            ...(launchHost.host ? { host: launchHost.host } : {}),
            title: argsText.trim() ? `${skill.command} ${argsText.trim()}` : skill.command,
          });
          await qc.invalidateQueries({ queryKey: ["runs"] });
          return created;
        },
      });
      if (run) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePin = async () => {
    if (!skill || !onPin) return;
    setSubmitting(true);
    setError("");
    try {
      await onPin({
        title: pinTitle.trim() || skill.name,
        skill_id: skill.id,
        engine: agent.engine,
        ...choiceFields(agent),
        project_id: projectId,
        permission_mode: permissionMode,
        default_args: argsText,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to pin action");
    } finally {
      setSubmitting(false);
    }
  };

  const footer = (
    <>
      {onPin &&
        (pinning ? (
          <button type="button" disabled={submitting} onClick={handlePin} className={secondaryBtn}>
            <Pin className="h-3.5 w-3.5" aria-hidden /> Save pin
          </button>
        ) : (
          <button type="button" disabled={submitting} onClick={() => setPinning(true)} className={secondaryBtn}>
            <Pin className="h-3.5 w-3.5" aria-hidden /> Pin as action…
          </button>
        ))}
      <PermissionModeChip mode={permissionMode} />
      <button
        type="button"
        disabled={submitting}
        onClick={handleRun}
        className="control inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50 max-sm:flex-1"
      >
        <Play className="h-3.5 w-3.5" aria-hidden />
        {submitting ? "Launching…" : "Run now"}
      </button>
    </>
  );

  return (
    <Dialog open={Boolean(skill)} onClose={onClose} label={skill?.command ?? "Run skill"} variant="sheet" footer={footer}>
      {skill && (
        <div className="space-y-3 p-4">
          <p className="break-words text-caption text-fg-muted">{skill.description}</p>

          <div className="space-y-2">
            <div className="text-caption font-medium text-fg">Target</div>
            {home ? (
              <div className="flex min-w-0 items-center gap-1.5 text-caption text-fg-muted">
                <FolderGit2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate text-fg">Home directory</span>
              </div>
            ) : (
              <ProjectLabel />
            )}
            <Switch label="Run in home directory" checked={home} onChange={setHome} />
          </div>

          <HostPicker launch={launchHost} />
          <HostNote launch={launchHost} />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Agent engine">
              <AgentPicker value={agent} onChange={setAgent} />
            </Field>
            <Field label="Permission mode">
              <PermissionModeSelect value={permissionMode} onChange={setPermissionMode} className={fieldCls} />
            </Field>
          </div>

          <Field label="Arguments" help={skill.argument_hint || undefined}>
            <VoiceTextarea
              rows={3}
              value={argsText}
              onValueChange={setArgsText}
              placeholder="e.g. 142 or --dry-run"
              className={`${textareaCls} font-mono`}
            />
          </Field>

          {onPin && pinning && (
            <Field label="Pin label">
              <input value={pinTitle} onChange={(e) => setPinTitle(e.target.value)} className={fieldCls} />
            </Field>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              {error}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
