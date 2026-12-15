import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { AgentEndpoint, AgentInfo, Engine } from "../types";

/** Shown until `GET /api/agents` answers, so a select never renders empty. */
export const FALLBACK_AGENTS: AgentInfo[] = [
  { id: "claude", label: "Claude Code", skill_delivery: "native", capabilities: { usage: true, models: false } },
  { id: "agy", label: "Antigravity", skill_delivery: "inline", capabilities: { usage: true, models: false } },
  { id: "qwen", label: "Qwen Code", skill_delivery: "inline", capabilities: { usage: false, models: false } },
];

/** The agent adapters the daemon offers (`GET /api/agents`). */
export function useAgents(): AgentInfo[] {
  const { data } = useQuery({ queryKey: ["agents"], queryFn: api.listAgents, staleTime: 5 * 60_000 });
  return data && data.length > 0 ? data : FALLBACK_AGENTS;
}

/** The OpenAI-compatible endpoints opencode can use (Settings > Agent endpoints). */
export function useAgentEndpoints() {
  return useQuery({ queryKey: ["agent-endpoints"], queryFn: api.listAgentEndpoints });
}

/** The `opencode_default_model` setting when it still names an existing endpoint/model, else "". */
export function resolveDefaultModel(endpoints: AgentEndpoint[], value: string | undefined): string {
  const v = (value ?? "").trim();
  const i = v.indexOf("/");
  if (i <= 0) return "";
  const ep = endpoints.find((e) => e.id === v.slice(0, i));
  return ep && ep.models.includes(v.slice(i + 1)) ? v : "";
}

/** The workbench-wide default opencode model, "" when unset or dangling. */
export function useDefaultOpencodeModel(): string {
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const { data: endpoints = [] } = useAgentEndpoints();
  return resolveDefaultModel(endpoints, settings?.opencode_default_model);
}

/** One run target: an engine and, for engines that pick a model, "<endpoint>/<model>". */
export interface AgentChoice {
  engine: Engine;
  model?: string;
}

export interface AgentOption extends AgentChoice {
  value: string;
  label: string;
}

const SEP = "::";

export function choiceValue(c: AgentChoice): string {
  return c.model ? `${c.engine}${SEP}${c.model}` : c.engine;
}

export function parseChoiceValue(v: string): AgentChoice {
  const i = v.indexOf(SEP);
  return i < 0 ? { engine: v } : { engine: v.slice(0, i), model: v.slice(i + SEP.length) };
}

export function agentLabel(agents: AgentInfo[], id: string): string {
  return agents.find((a) => a.id === id)?.label ?? id;
}

/**
 * The options of an agent picker: one per engine, and for engines with model choice one per
 * configured endpoint/model ("opencode · local/gemma:7b"). Without `withModels` (or without
 * endpoints) a model engine is a single option that uses the agent's own default model.
 * `current` is kept in the list even when the daemon no longer offers it.
 */
export function agentOptions(
  agents: AgentInfo[],
  endpoints: AgentEndpoint[],
  opts: { withModels?: boolean; current?: AgentChoice; defaultModel?: string } = {}
): AgentOption[] {
  const out: AgentOption[] = [];
  for (const a of agents) {
    out.push({ engine: a.id, value: a.id, label: a.capabilities.models && opts.withModels ? `${a.label} · ${opts.defaultModel ? `default (${opts.defaultModel})` : "default model"}` : a.label });
    if (a.capabilities.models && opts.withModels) {
      for (const ep of endpoints) {
        for (const m of ep.models) {
          const model = `${ep.id}/${m}`;
          out.push({ engine: a.id, model, value: choiceValue({ engine: a.id, model }), label: `${a.label} · ${model}` });
        }
      }
    }
  }
  if (opts.current && !out.some((o) => o.value === choiceValue(opts.current!))) {
    const c = opts.current;
    out.push({ ...c, value: choiceValue(c), label: c.model ? `${c.engine} · ${c.model}` : c.engine });
  }
  return out;
}
