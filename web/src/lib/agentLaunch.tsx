import { useCallback, useState } from "react";
import { api } from "../api";
import type { AgentHealthReport, Engine, PermissionMode, RunRecord } from "../types";
import type { AgentChoice } from "./agents";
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
  /** `<endpoint>/<model>` when launching a model-capable agent (e.g. opencode). */
  model?: string;
  /**
   * Creates the run (pages call api.createRun here) and returns it (D13).
   * When the originally chosen agent fails its pre-launch healthcheck and the user
   * picks a fallback agent, `override` carries the newly selected `{ engine, model }`.
   */
  start: (override?: AgentChoice) => Promise<RunRecord>;
}

export interface FallbackOption {
  value: string;
  choice: AgentChoice;
  label: string;
  latencyMs?: number | null;
  healthy: boolean;
}

const SEP = "::";

function optionValue(c: AgentChoice): string {
  return c.model ? `${c.engine}${SEP}${c.model}` : c.engine;
}

function targetDisplayLabel(report: AgentHealthReport, engine: string, model?: string): string {
  const found = report.agents.find((a) => a.id === engine);
  const name = found?.label ?? engine;
  const effectiveModel = model || report.target?.model || undefined;
  return effectiveModel ? `${name} · ${effectiveModel}` : name;
}

/**
 * Builds the selectable fallback list when the target agent is unreachable:
 * every healthy alternative agent (and healthy endpoint/model for model-capable agents),
 * followed by a "start anyway" option for the original agent.
 */
export function buildFallbackOptions(
  report: AgentHealthReport,
  originalEngine: string,
  originalModel?: string,
): FallbackOption[] {
  const effectiveOriginalModel = originalModel || report.target?.model || undefined;
  const out: FallbackOption[] = [];

  for (const agent of report.agents) {
    if (!agent.binary_ok) continue;
    const endpoints = agent.endpoints ?? [];
    if (endpoints.length > 0) {
      for (const ep of endpoints) {
        if (!ep.healthy) continue;
        for (const m of ep.models) {
          const model = `${ep.id}/${m}`;
          if (agent.id === originalEngine && model === effectiveOriginalModel) continue;
          const choice: AgentChoice = { engine: agent.id, model };
          out.push({
            value: optionValue(choice),
            choice,
            label: `${agent.label} · ${model}`,
            latencyMs: ep.latency_ms,
            healthy: true,
          });
        }
      }
    } else if (agent.healthy && agent.id !== originalEngine) {
      const choice: AgentChoice = { engine: agent.id };
      out.push({
        value: optionValue(choice),
        choice,
        label: agent.label,
        latencyMs: agent.latency_ms,
        healthy: true,
      });
    }
  }

  const originalChoice: AgentChoice = originalModel
    ? { engine: originalEngine, model: originalModel }
    : { engine: originalEngine };
  out.push({
    value: `__anyway__${optionValue(originalChoice)}`,
    choice: originalChoice,
    label: `${targetDisplayLabel(report, originalEngine, originalModel)} (start anyway)`,
    healthy: false,
  });

  return out;
}

function AgentFallbackPicker({
  reason,
  options,
  initialValue,
  onSelect,
}: {
  reason: string;
  options: FallbackOption[];
  initialValue: string;
  onSelect: (choice: AgentChoice) => void;
}) {
  const [selected, setSelected] = useState(initialValue);
  const healthyCount = options.filter((o) => o.healthy).length;

  return (
    <div className="space-y-3">
      <p
        role="alert"
        className="whitespace-pre-wrap break-words rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-caption text-danger"
      >
        {reason}
      </p>
      <p className="text-caption text-fg-muted">
        {healthyCount > 0
          ? "Choose another agent to start this run:"
          : "No other healthy agents were detected. You can still try starting anyway."}
      </p>
      <div className="space-y-1.5" role="radiogroup" aria-label="Fallback agent">
        {options.map((opt) => {
          const active = opt.value === selected;
          return (
            <label
              key={opt.value}
              className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-body transition-colors ${
                active
                  ? "border-accent bg-accent/10 text-fg"
                  : "border-line text-fg hover:bg-line/50"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <input
                  type="radio"
                  name="fallback-agent"
                  value={opt.value}
                  checked={active}
                  onChange={() => {
                    setSelected(opt.value);
                    onSelect(opt.choice);
                  }}
                  className="h-4 w-4 accent-accent"
                />
                <span className="truncate font-medium">{opt.label}</span>
              </span>
              {opt.healthy && (
                <span className="shrink-0 text-caption text-fg-muted">
                  {opt.latencyMs != null ? `Healthy · ${opt.latencyMs}ms` : "Healthy"}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function checkAgentHealthSafe(engine: string, model?: string): Promise<AgentHealthReport | null> {
  if (typeof api.agentHealth !== "function") return null;
  try {
    return await api.agentHealth(engine, model);
  } catch {
    // Fail open if the healthcheck request itself fails so launches are never blocked by a transient error.
    return null;
  }
}

/**
 * Launch an agent (FR-8): checks target agent health first and prompts to switch if unreachable;
 * otherwise Bypass and Auto ask first, showing what will run, and other modes start at once with
 * a "Started ‹title›" toast offering Open run and Cancel.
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
      if (launch.engine && launch.engine !== "hermes") {
        const report = await checkAgentHealthSafe(launch.engine, launch.model);
        if (report?.target && !report.target.healthy) {
          const options = buildFallbackOptions(report, launch.engine, launch.model);
          const initial = options[0];
          let chosen: AgentChoice = initial.choice;
          let run: RunRecord | null = null;
          const originalLabel = targetDisplayLabel(report, launch.engine, launch.model);
          const ok = await confirm({
            title: `${originalLabel} is unreachable`,
            target: launch.repo,
            body: (
              <AgentFallbackPicker
                reason={report.target.reason ?? "Agent did not respond to healthcheck"}
                options={options}
                initialValue={initial.value}
                onSelect={(c) => {
                  chosen = c;
                }}
              />
            ),
            details: [
              ...(launch.args ? [{ label: "Arguments", value: launch.args }] : []),
              { label: "Mode", value: permissionModeInfo(launch.mode)?.label ?? launch.mode },
            ],
            confirmLabel: "Start",
            danger: launch.mode === "bypass",
            onConfirm: async () => {
              run = await launch.start(chosen);
            },
          });
          if (!ok || !run) return null;
          started(launch.title, run);
          return run;
        }
      }

      if (isRiskyMode(launch.mode)) {
        let run: RunRecord | null = null;
        const ok = await confirm({
          title: `Start ${launch.title}?`,
          target: launch.repo,
          body: launch.skillOrPrompt,
          details: [
            ...(launch.args ? [{ label: "Arguments", value: launch.args }] : []),
            ...(launch.engine ? [{ label: "Engine", value: launch.model ? `${launch.engine} · ${launch.model}` : launch.engine }] : []),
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
