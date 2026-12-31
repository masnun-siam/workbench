import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { AgentInfo, EngineDefault, EngineModel, EngineModelsResponse, Engine, WorkbenchSettings } from "../types";

/** Shown until `GET /api/agents` answers, so a select never renders empty. */
export const FALLBACK_AGENTS: AgentInfo[] = [
  {
    id: "claude",
    label: "Claude Code",
    skill_delivery: "native",
    capabilities: { usage: true, models: true, custom_model: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
  },
  {
    id: "agy",
    label: "Antigravity",
    skill_delivery: "inline",
    capabilities: { usage: true, models: true, custom_model: false, efforts: ["none", "low", "medium", "high", "xhigh", "max"] },
  },
  {
    id: "qwen",
    label: "Qwen Code",
    skill_delivery: "inline",
    capabilities: { usage: false, models: true, custom_model: true, efforts: ["none", "low", "medium", "high", "xhigh", "max"] },
  },
  {
    id: "opencode",
    label: "opencode",
    skill_delivery: "inline",
    capabilities: { usage: true, models: true, custom_model: false, efforts: ["low", "medium", "high"] },
  },
];

/** The agent adapters the daemon offers (`GET /api/agents`). */
export function useAgents(): AgentInfo[] {
  const { data } = useQuery({ queryKey: ["agents"], queryFn: () => api.listAgents(), staleTime: 5 * 60_000 });
  return data && data.length > 0 ? data : FALLBACK_AGENTS;
}

/** The OpenAI-compatible endpoints opencode can use (Settings > Agent endpoints). */
export function useAgentEndpoints() {
  return useQuery({ queryKey: ["agent-endpoints"], queryFn: api.listAgentEndpoints });
}

/** Settings > Agents: the per-engine default model and effort (`engine_defaults`). */
export function useEngineDefaults(): Record<string, EngineDefault> {
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  return settings?.engine_defaults ?? {};
}

/** The default of one engine from the settings object; empty when unset. */
export function engineDefault(settings: Pick<WorkbenchSettings, "engine_defaults"> | undefined, engine: string): EngineDefault {
  return settings?.engine_defaults?.[engine] ?? {};
}

/**
 * One run target: an engine plus the model and effort the caller chose. Absent model/effort mean
 * "Default": nothing is sent and the daemon resolves the Settings default (or the CLI's own
 * config) at launch, so a default changed later still applies.
 */
export interface AgentChoice {
  engine: Engine;
  /** Engine model id; opencode "<endpoint>/<model>". */
  model?: string;
  effort?: string;
}

/** The starting choice for an engine: model and effort both "Default". */
export function defaultChoice(engine: Engine): AgentChoice {
  return { engine };
}

/** The `{ model, effort }` request fields of a choice; empty values are left out. */
export function choiceFields(c: { model?: string | null; effort?: string | null } | undefined): { model?: string; effort?: string } {
  const out: { model?: string; effort?: string } = {};
  if (c?.model?.trim()) out.model = c.model.trim();
  if (c?.effort) out.effort = c.effort;
  return out;
}

/** "model · effort" of the parts that were set explicitly, "" when none. */
export function choiceSummary(c: { model?: string | null; effort?: string | null }): string {
  return [c.model, c.effort].filter(Boolean).join(" · ");
}

export function agentLabel(agents: AgentInfo[], id: string): string {
  return agents.find((a) => a.id === id)?.label ?? id;
}

/** True when the engine offers an effort choice for this model (agy models with a suffix in the id carry their own). */
export function supportsEffort(agent: AgentInfo | undefined, model: string | undefined, models: EngineModel[] = []): boolean {
  if (!agent || !(agent.capabilities.efforts?.length ?? 0)) return false;
  if (model && models.find((m) => m.id === model)?.effort_in_id) return false;
  return true;
}

/** The model list of an engine (`GET /api/engines/{engine}/models`), cached 10 minutes; `refresh` bypasses the daemon's cache. */
export function useEngineModels(engine: string, enabled = true) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["engine-models", engine],
    queryFn: () => api.engineModels(engine),
    staleTime: 10 * 60_000,
    enabled,
  });
  const refresh = useCallback(async () => {
    const fresh: EngineModelsResponse = await api.engineModels(engine, true);
    qc.setQueryData(["engine-models", engine], fresh);
  }, [engine, qc]);
  return { ...query, models: query.data?.models ?? [], custom: query.data?.custom ?? false, listError: query.data?.error ?? null, refresh };
}

/** The options of an engine picker: one per engine; `current` is kept even when the daemon no longer offers it. */
export function agentOptions(agents: AgentInfo[], opts: { current?: AgentChoice } = {}): { value: string; label: string }[] {
  const out = agents.map((a) => ({ value: a.id, label: a.label }));
  if (opts.current && !out.some((o) => o.value === opts.current!.engine)) {
    out.push({ value: opts.current.engine, label: opts.current.engine });
  }
  return out;
}
