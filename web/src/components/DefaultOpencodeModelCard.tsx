// @ui-tokens
import { useEffect, useState } from "react";
import { resolveDefaultModel, useAgentEndpoints } from "../lib/agents";
import type { WorkbenchSettings } from "../types";
import { Field } from "./ui/Field";
import Select from "./Select";
import { Callout, SaveHint, SettingsCard, inputCls } from "./settings/SettingsParts";

interface Props {
  form: WorkbenchSettings;
  setForm: (next: WorkbenchSettings) => void;
}

/**
 * The model opencode runs use when a run picks none. Saved with the settings bar. A default
 * whose endpoint or model was deleted is cleared (the daemon ignores it at launch anyway).
 */
export function DefaultOpencodeModelCard({ form, setForm }: Props) {
  const { data: endpoints = [], isSuccess } = useAgentEndpoints();
  const value = form.opencode_default_model ?? "";
  const dangling = isSuccess && value !== "" && resolveDefaultModel(endpoints, value) === "";
  const [clearedValue, setClearedValue] = useState("");

  useEffect(() => {
    if (dangling) {
      setClearedValue(value);
      setForm({ ...form, opencode_default_model: "" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dangling, value]);

  const pairs = endpoints.flatMap((ep) => ep.models.map((m) => `${ep.id}/${m}`));
  return (
    <SettingsCard
      title="Default opencode model"
      description="Used by opencode runs that do not pick a model. Runs that pick one keep it."
    >
      <Field label="Default opencode model">
        <Select
          id="opencode-default-model"
          value={value}
          onChange={(e) => setForm({ ...form, opencode_default_model: e.target.value })}
          className={inputCls}
        >
          <option value="">opencode built-in default</option>
          {pairs.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      </Field>
      {clearedValue && (
        <Callout>
          The default {clearedValue} no longer exists (its endpoint or model was removed), so it was cleared. Runs use
          opencode&apos;s built-in default until you pick another.
        </Callout>
      )}
      <SaveHint mode="bar" />
    </SettingsCard>
  );
}
