// @ui-tokens
import { useAgents } from "../lib/agents";
import type { EngineDefault, WorkbenchSettings } from "../types";
import { AgentPicker } from "./AgentPicker";
import { SaveHint, SettingsCard } from "./settings/SettingsParts";

interface Props {
  form: WorkbenchSettings;
  setForm: (next: WorkbenchSettings) => void;
}

/**
 * The model and effort each engine uses when a run picks none. One row per engine; "Not set"
 * leaves the choice to the CLI's own config. Saved with the settings bar.
 */
export function EngineDefaultsCard({ form, setForm }: Props) {
  const agents = useAgents();
  const defaults = form.engine_defaults ?? {};

  const update = (engine: string, model: string | undefined, effort: string | undefined) => {
    const next: Record<string, EngineDefault> = { ...defaults };
    if (model || effort) next[engine] = { model: model ?? null, effort: effort ?? null };
    else delete next[engine];
    // The legacy field would be copied back over a cleared opencode model on the next load.
    setForm({ ...form, engine_defaults: next, opencode_default_model: "" });
  };

  return (
    <SettingsCard
      title="Engine defaults"
      description="Model and effort used by runs that do not pick them. Runs that pick one keep it."
    >
      <div className="space-y-4">
        {agents
          .filter((a) => a.capabilities.models || (a.capabilities.efforts?.length ?? 0) > 0)
          .map((a) => {
            const d = defaults[a.id] ?? {};
            return (
              <div key={a.id} className="space-y-1.5">
                <h4 className="text-caption font-medium text-fg">{a.label}</h4>
                <AgentPicker
                  mode="defaults"
                  aria-label={`${a.label} default`}
                  value={{ engine: a.id, model: d.model || undefined, effort: d.effort || undefined }}
                  onChange={(c) => update(a.id, c.model, c.effort)}
                />
              </div>
            );
          })}
      </div>
      <SaveHint mode="bar" />
    </SettingsCard>
  );
}
