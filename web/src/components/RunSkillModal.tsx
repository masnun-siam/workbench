import { useEffect, useState } from "react";
import Select from "./Select";
import { Pin, Play, X } from "lucide-react";
import type { Engine, PermissionMode, ProjectRecord, SkillSummary } from "../types";
import SearchableSelect from "./SearchableSelect";
import { VoiceTextarea } from "./DictationControls";

interface RunSkillModalProps {
  skill: SkillSummary | null;
  projects: ProjectRecord[];
  /** Global project: preselected each time the modal opens. */
  selectedProjectId: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onClose: () => void;
  onLaunch: (params: {
    project_id?: string | null;
    skill_id: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title: string;
  }) => Promise<void>;
  onPin?: (params: {
    title: string;
    skill_id: string;
    engine: Engine;
    project_id?: string | null;
    permission_mode: PermissionMode;
    default_args: string;
  }) => Promise<void>;
}

export function RunSkillModal({
  skill,
  projects,
  selectedProjectId,
  defaultEngine,
  defaultPermissionMode,
  onClose,
  onLaunch,
  onPin,
}: RunSkillModalProps) {
  const [projectId, setProjectId] = useState<string>("");
  const [engine, setEngine] = useState<Engine>(defaultEngine);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(defaultPermissionMode);
  const [argsText, setArgsText] = useState("");
  const [pinTitle, setPinTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (skill) {
      setEngine(defaultEngine);
      setPermissionMode(defaultPermissionMode);
      setArgsText("");
      setPinTitle(skill.name.replace(/-/g, " "));
      setError("");
      setProjectId(selectedProjectId || projects[0]?.id || "");
    }
  }, [skill, defaultEngine, defaultPermissionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!skill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [skill, onClose]);

  if (!skill) return null;

  const handleRun = async () => {
    setSubmitting(true);
    setError("");
    try {
      await onLaunch({
        project_id: projectId || null,
        skill_id: skill.id,
        prompt: argsText,
        engine,
        permission_mode: permissionMode,
        title: argsText.trim()
          ? `${skill.command} ${argsText.trim()}`
          : skill.command,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start run");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePin = async () => {
    if (!onPin) return;
    setSubmitting(true);
    try {
      await onPin({
        title: pinTitle.trim() || skill.name,
        skill_id: skill.id,
        engine,
        project_id: projectId || null,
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92dvh] sm:max-h-[90dvh] w-full max-w-lg animate-sheet flex-col overflow-hidden rounded-t-2xl sm:rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-800/60 bg-zinc-900 px-4 pt-4 pb-3 sm:border-0 sm:px-5 sm:pt-5 sm:pb-0">
          <div className="min-w-0 break-words">
            <div className="font-mono text-sm font-semibold text-indigo-300">
              {skill.command}
            </div>
            <p className="mt-1 text-xs text-zinc-400">{skill.description}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 rounded-lg p-2.5 sm:p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pt-3 pb-3 sm:px-5 sm:pt-4 sm:pb-0">
          <div>
            <label className="block text-xs font-medium text-zinc-400">
              Target Project / Directory
            </label>
            <SearchableSelect
              value={projectId}
              onChange={setProjectId}
              size="sm"
              searchPlaceholder="Search projects…"
              className="mt-1 w-full"
              options={[
                { value: "", label: "Home Directory" },
                ...projects.map((p) => ({ value: p.id, label: p.name, hint: p.github_repo || p.path })),
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-400">
                Agent Engine
              </label>
              <Select
                value={engine}
                onChange={(e) => setEngine(e.target.value as Engine)}
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500"
              >
                <option value="claude">Claude Code</option>
                <option value="agy">Antigravity (agy)</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400">
                Permission Mode
              </label>
              <Select
                value={permissionMode}
                onChange={(e) =>
                  setPermissionMode(e.target.value as PermissionMode)
                }
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500"
              >
                <option value="accept-edits">Accept Edits</option>
                <option value="auto">Auto</option>
                <option value="plan">Plan (Read-only)</option>
                <option value="bypass">Bypass (YOLO)</option>
              </Select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400">
              Arguments / Instructions{" "}
              {skill.argument_hint && (
                <span className="font-mono text-[11px] text-zinc-500">
                  {skill.argument_hint}
                </span>
              )}
            </label>
            <VoiceTextarea
              rows={3}
              value={argsText}
              onValueChange={setArgsText}
              wrapperClassName="mt-1"
              placeholder="e.g. 142 or --dry-run or extra context..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
            />
          </div>

          {onPin && (
            <div>
              <label className="block text-xs font-medium text-zinc-400">
                Pin Label (if pinning to Command Center)
              </label>
              <input
                value={pinTitle}
                onChange={(e) => setPinTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-zinc-800/60 bg-zinc-900 px-4 pt-3 pb-sheet sm:mt-5 sm:flex-row sm:items-center sm:justify-end sm:border-0 sm:px-5 sm:pt-0 sm:pb-5">
          {onPin && (
            <button
              disabled={submitting}
              onClick={handlePin}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs sm:min-h-0 sm:w-auto font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
            >
              <Pin className="h-3.5 w-3.5" /> Pin Action
            </button>
          )}
          <button
            disabled={submitting}
            onClick={handleRun}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs sm:min-h-0 sm:w-auto font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {submitting ? "Launching..." : "Run Now"}
          </button>
        </div>
      </div>
    </div>
  );
}
