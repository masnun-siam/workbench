// @ui-tokens
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  agentOptions,
  supportsEffort,
  useAgents,
  useEngineDefaults,
  useEngineModels,
  type AgentChoice,
} from "../lib/agents";
import Select from "./Select";
import { IconButton } from "./ui/IconButton";

const CUSTOM = "__custom__";

/** Same bordered field look as the other selects beside the picker (permission mode etc.). */
const fieldCls = "rounded-md border border-line bg-surface px-2 text-caption text-fg";

const textCls =
  "control w-full min-w-0 rounded-lg border border-line bg-surface px-3 font-mono text-caption text-fg placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Picks the agent for a run: Engine, Model and Effort as three compact controls. Model and
 * Effort default to "Default" (nothing sent; the daemon applies the Settings default). Changing
 * the engine resets both. Effort is hidden for engines without one and disabled when the chosen
 * agy model already carries its effort in the id. Engines that accept a free-text model id get
 * a "Custom…" entry that reveals a small text input.
 */
export function AgentPicker({
  value,
  onChange,
  className = "",
  id,
  "aria-label": ariaLabel = "Agent",
  mode = "run",
}: {
  value: AgentChoice;
  onChange: (choice: AgentChoice) => void;
  className?: string;
  /** Goes on the engine select, so a `Field` label binds to it. */
  id?: string;
  "aria-label"?: string;
  /** "defaults": the Settings variant. No engine select (the row names the engine) and "Not set" instead of "Default". */
  mode?: "run" | "defaults";
}) {
  const agents = useAgents();
  const defaults = useEngineDefaults();
  const agent = agents.find((a) => a.id === value.engine);
  const hasModels = !!agent?.capabilities.models;
  const { models, custom, listError, isSuccess, refresh } = useEngineModels(value.engine, hasModels);
  const allowCustom = custom || !!agent?.capabilities.custom_model;
  const [customOpen, setCustomOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // A new engine starts on its own Default, not on the previous engine's custom entry.
  useEffect(() => setCustomOpen(false), [value.engine]);

  const inList = !!value.model && models.some((m) => m.id === value.model);
  const showCustom = allowCustom && (customOpen || (isSuccess && !!value.model && !inList));
  const modelSelect = showCustom ? CUSTOM : (value.model ?? "");
  const settingsMode = mode === "defaults";
  const def = settingsMode ? {} : (defaults[value.engine] ?? {});
  const none = settingsMode ? "Not set" : "Default";
  const efforts = agent?.capabilities.efforts ?? [];
  const effortFixed = efforts.length > 0 && !supportsEffort(agent, value.model, models);
  const label = (kind: string) => `${ariaLabel} ${kind}`;

  const changeEngine = (engine: string) => {
    onChange({ engine });
  };
  const changeModel = (v: string) => {
    if (v === CUSTOM) {
      setCustomOpen(true);
      onChange({ ...value, model: undefined });
      return;
    }
    setCustomOpen(false);
    const next: AgentChoice = { ...value, model: v || undefined };
    if (v && models.find((m) => m.id === v)?.effort_in_id) next.effort = undefined;
    onChange(next);
  };

  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        {!settingsMode && (
          <Select
            id={id}
            aria-label={label("engine")}
            value={value.engine}
            onChange={(e) => changeEngine(e.target.value)}
            className={`${fieldCls} w-full min-w-0 flex-[1_1_8rem]`}
          >
            {agentOptions(agents, { current: value }).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
        {hasModels && (
          <div className="flex min-w-0 flex-[2_1_10rem] items-center gap-1">
            <Select
              aria-label={label("model")}
              value={modelSelect}
              onChange={(e) => changeModel(e.target.value)}
              className={`${fieldCls} min-w-0 flex-1`}
            >
              <option value="">
                {settingsMode ? "Not set (agent config)" : `Default (${def.model || "agent config"})`}
              </option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label || m.id}
                </option>
              ))}
              {!allowCustom && value.model && !inList && <option value={value.model}>{value.model}</option>}
              {allowCustom && <option value={CUSTOM}>Custom…</option>}
            </Select>
            {(value.engine === "agy" || value.engine === "opencode") && (
              <IconButton
                label="Refresh models"
                disabled={refreshing}
                onClick={() => {
                  setRefreshing(true);
                  refresh().finally(() => setRefreshing(false));
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
              </IconButton>
            )}
          </div>
        )}
        {efforts.length > 0 && (
          <Select
            aria-label={label("effort")}
            value={effortFixed ? "" : (value.effort ?? "")}
            onChange={(e) => onChange({ ...value, effort: e.target.value || undefined })}
            disabled={effortFixed}
            title={effortFixed ? "This model already includes its effort level" : undefined}
            className={`${fieldCls} min-w-0 flex-[1_1_6.5rem]`}
          >
            <option value="">{`${none}${def.effort ? ` (${def.effort})` : ""}`}</option>
            {efforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </Select>
        )}
      </div>
      {showCustom && (
        <input
          aria-label={label("custom model id")}
          value={value.model ?? ""}
          onChange={(e) =>
            onChange({
              ...value,
              model: e.target.value.replace(/\s/g, "") || undefined,
            })
          }
          placeholder="Model id"
          spellCheck={false}
          autoCapitalize="off"
          className={textCls}
        />
      )}
      {effortFixed && <p className="text-caption text-fg-muted">Effort is part of the model id.</p>}
      {listError && <p className="text-caption text-fg-muted">Could not list models: {listError}</p>}
    </div>
  );
}
