// @ui-tokens
import { agentOptions, choiceValue, parseChoiceValue, useAgentEndpoints, useAgents, useDefaultOpencodeModel, type AgentChoice } from "../lib/agents";
import Select from "./Select";

/**
 * Picks the agent for a run: the adapters from `GET /api/agents`, and with `withModels` one
 * option per endpoint/model of the engines that take a model (opencode).
 */
export function AgentSelect({
  value,
  onChange,
  withModels = false,
  className,
  id,
  "aria-label": ariaLabel,
}: {
  value: AgentChoice;
  onChange: (choice: AgentChoice) => void;
  withModels?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const agents = useAgents();
  const { data: endpoints = [] } = useAgentEndpoints();
  const defaultModel = useDefaultOpencodeModel();
  const options = agentOptions(agents, withModels ? endpoints : [], { withModels, current: value, defaultModel });
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      value={choiceValue(value)}
      onChange={(e) => onChange(parseChoiceValue(e.target.value))}
      className={className}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

/**
 * Engine-only variant: the value is the adapter id. `extra` options (e.g. a plain "shell") come
 * first. A model engine uses the agent's own default model.
 */
export function EngineSelect({
  value,
  onChange,
  extra = [],
  className,
  id,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (engine: string) => void;
  extra?: { value: string; label: string }[];
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const agents = useAgents();
  const ids = new Set([...extra.map((x) => x.value), ...agents.map((a) => a.id)]);
  return (
    <Select id={id} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} className={className}>
      {extra.map((x) => (
        <option key={x.value} value={x.value}>
          {x.label}
        </option>
      ))}
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.label}
        </option>
      ))}
      {!ids.has(value) && <option value={value}>{value}</option>}
    </Select>
  );
}
