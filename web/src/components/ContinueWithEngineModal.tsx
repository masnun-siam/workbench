// @ui-tokens
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Play } from "lucide-react";
import { api } from "../api";
import { useAgentLaunch, openRun } from "../lib/agentLaunch";
import { useAgents, type AgentChoice } from "../lib/agents";
import type { PermissionMode, RunRecord } from "../types";
import { AgentSelect } from "./AgentSelect";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { PermissionModeSelect } from "./ui/PermissionModeSelect";
import { Switch } from "./ui/Switch";

interface ContinueWithEngineModalProps {
  run: RunRecord;
  open: boolean;
  onClose: () => void;
  onContinued?: (created: RunRecord) => void;
}

const textareaCls =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-body text-fg placeholder:text-fg-muted focus:border-accent";

const secondaryBtn =
  "control inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-body font-medium text-fg hover:bg-line disabled:opacity-50 max-sm:flex-1";

export function ContinueWithEngineModal({
  run,
  open,
  onClose,
  onContinued,
}: ContinueWithEngineModalProps) {
  const agents = useAgents();
  const launch = useAgentLaunch();
  const qc = useQueryClient();

  const pickDefaultChoice = (): AgentChoice => {
    const other = agents.find((a) => a.id !== run.engine);
    return { engine: other ? other.id : run.engine };
  };

  const [agent, setAgent] = useState<AgentChoice>(pickDefaultChoice);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    (run.permission_mode as PermissionMode) || "accept-edits",
  );
  const [note, setNote] = useState("");
  const [stopSource, setStopSource] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const isSourceLive =
    Boolean(run.pty_session_id) &&
    (run.status === "interactive" || run.status === "handed_off");

  useEffect(() => {
    if (open) {
      setAgent(pickDefaultChoice());
      setPermissionMode((run.permission_mode as PermissionMode) || "accept-edits");
      setNote("");
      setStopSource(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, run.id]);

  const handleStart = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const created = await launch({
        title: run.title || `Run ${run.id.slice(0, 8)}`,
        mode: permissionMode,
        skillOrPrompt: `Continue run from ${run.engine} with full conversation history`,
        args: note.trim() || undefined,
        repo: run.github_repo || run.repo_path,
        engine: agent.engine,
        start: async () => {
          const next = await api.continueRunWithEngine(run.id, {
            engine: agent.engine,
            model: agent.model,
            permission_mode: permissionMode,
            note: note.trim() || undefined,
            stop_source: isSourceLive ? stopSource : false,
          });
          await qc.invalidateQueries({ queryKey: ["runs"] });
          return next;
        },
      });
      if (created) {
        onContinued?.(created);
        onClose();
        openRun(created.id);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label="Continue with another engine"
      variant="sheet"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={submitting} className={secondaryBtn}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleStart()}
            disabled={submitting}
            className="control inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-body font-semibold text-surface hover:bg-accent/90 disabled:opacity-50 max-sm:flex-1"
          >
            <Play className="h-3.5 w-3.5" aria-hidden />
            {submitting ? "Starting…" : "Start new run"}
          </button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        <p className="text-caption text-fg-muted">
          Starts a new run in the same folder with this run&apos;s original prompt and full conversation history.
        </p>

        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-caption text-fg-muted">
          <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            From <span className="font-mono font-medium text-fg">{run.engine}</span> · {run.title}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Target engine">
            <AgentSelect
              value={agent}
              onChange={setAgent}
              withModels
              className="control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg focus:border-accent"
            />
          </Field>

          <Field label="Permission mode">
            <PermissionModeSelect
              value={permissionMode}
              onChange={setPermissionMode}
              className="control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg focus:border-accent"
            />
          </Field>
        </div>

        <Field
          label="Additional instructions (optional)"
          help="Appended after the carried-over conversation so you can steer the next step."
        >
          <textarea
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Skip the refactor and focus on fixing the failing test first…"
            className={textareaCls}
          />
        </Field>

        {isSourceLive && (
          <div className="space-y-1 rounded-lg border border-line bg-surface px-3 py-2.5">
            <Switch
              label="End current session after starting"
              checked={stopSource}
              onChange={setStopSource}
            />
            <div className="text-caption text-fg-muted">
              Close the current {run.engine} terminal and mark it completed once the new run starts.
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
