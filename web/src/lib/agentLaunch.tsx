import { useCallback } from "react";
import { api } from "../api";
import type { Engine, PermissionMode, RunRecord } from "../types";
import { useConfirm } from "./confirm";
import { isRiskyMode, permissionModeInfo } from "./permissionMode";
import { useToast } from "./toast";

/** Dispatched by "Open run"; App.tsx selects the run and opens the Runs tab. */
export const OPEN_RUN_EVENT = "workbench:open-run";
export interface OpenRunDetail {
  id: string;
}

export function openRun(id: string) {
  window.dispatchEvent(new CustomEvent<OpenRunDetail>(OPEN_RUN_EVENT, { detail: { id } }));
}

export interface AgentLaunch {
  /** Shown in the toast and as the dialog title, e.g. the skill name. */
  title: string;
  mode: PermissionMode;
  /** The skill name or the prompt. */
  skillOrPrompt: string;
  args?: string;
  repo?: string;
  engine?: Engine | "hermes";
  /** Creates the run (pages call api.createRun here) and returns it (D13). */
  start: () => Promise<RunRecord>;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Launch an agent (FR-8): Bypass and Auto ask first, showing what will run; other
 * modes start at once with a "Started ‹title›" toast offering Open run and Cancel.
 * Resolves the run, or null when cancelled or failed (the failure is already shown).
 */
export function useAgentLaunch(): (launch: AgentLaunch) => Promise<RunRecord | null> {
  const confirm = useConfirm();
  const toast = useToast();

  const started = useCallback(
    (title: string, run: RunRecord) => {
      const cancel = async () => {
        await api.cancelRun(run.id);
      };
      toast.info(`Started ${title}`, [
        { label: "Open run", onClick: () => openRun(run.id) },
        {
          label: "Cancel",
          onClick: () => {
            cancel().catch((err) => toast.error(`Could not cancel ${title}: ${errorText(err)}`, cancel));
          },
        },
      ]);
    },
    [toast],
  );

  return useCallback(
    async (launch) => {
      if (isRiskyMode(launch.mode)) {
        let run: RunRecord | null = null;
        const ok = await confirm({
          title: `Start ${launch.title}?`,
          target: launch.repo,
          body: launch.skillOrPrompt,
          details: [
            ...(launch.args ? [{ label: "Arguments", value: launch.args }] : []),
            ...(launch.engine ? [{ label: "Engine", value: launch.engine }] : []),
            { label: "Mode", value: permissionModeInfo(launch.mode)?.label ?? launch.mode },
          ],
          confirmLabel: "Start",
          danger: launch.mode === "bypass",
          onConfirm: async () => {
            run = await launch.start();
          },
        });
        if (!ok || !run) return null;
        started(launch.title, run);
        return run;
      }
      const startDirect = async (): Promise<RunRecord | null> => {
        try {
          const run = await launch.start();
          started(launch.title, run);
          return run;
        } catch (err) {
          toast.error(`Could not start ${launch.title}: ${errorText(err)}`, () => startDirect());
          return null;
        }
      };
      return startDirect();
    },
    [confirm, started, toast],
  );
}
