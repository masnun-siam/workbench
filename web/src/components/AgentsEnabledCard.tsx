// @ui-tokens
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { FALLBACK_AGENTS } from "../lib/agents";
import type { WorkbenchSettings } from "../types";
import { SaveHint, SettingsCard } from "./settings/SettingsParts";

interface Props {
  form: WorkbenchSettings;
  setForm: (next: WorkbenchSettings) => void;
}

/** Turn agents on/off. Disabled agents disappear from every picker and are rejected for new
 * launches; existing runs still resume. Saved with the settings bar. */
export function AgentsEnabledCard({ form, setForm }: Props) {
  const { data } = useQuery({ queryKey: ["agents", "all"], queryFn: () => api.listAgents(true) });
  const agents = data && data.length > 0 ? data : FALLBACK_AGENTS;
  const disabled = form.disabled_agents ?? [];
  const toggle = (id: string, enabled: boolean) => {
    const next = enabled ? disabled.filter((d) => d !== id) : [...disabled, id];
    setForm({ ...form, disabled_agents: next });
  };
  return (
    <SettingsCard
      title="Agents"
      description="Turn an agent off to hide it from every picker and block new launches. Existing runs still resume. Turning the default engine off is rejected on save."
    >
      <div className="divide-y divide-line rounded-lg border border-line bg-surface">
        {agents.map((a) => {
          const enabled = !disabled.includes(a.id);
          return (
            <label key={a.id} className="flex items-center justify-between gap-3 p-2.5">
              <span className="min-w-0">
                <span className="block text-body font-medium text-fg">{a.label}</span>
                <span className="block font-mono text-caption text-fg-muted">{a.id}</span>
              </span>
              <input
                type="checkbox"
                aria-label={`${a.label} enabled`}
                checked={enabled}
                onChange={(e) => toggle(a.id, e.target.checked)}
                className="h-4 w-4 shrink-0"
              />
            </label>
          );
        })}
      </div>
      <SaveHint mode="bar" />
    </SettingsCard>
  );
}
