// @ui-tokens
import { SegmentedControl } from "./ui/SegmentedControl";
import { Tooltip } from "./ui/Tooltip";
import type { FrontdoorEngine, FrontdoorModel } from "../types";

const MODEL_KEY = "wb.frontdoor.model";
const ENGINE_KEY = "wb.frontdoor.engine";

export function loadEngine(): FrontdoorEngine {
  try {
    const v = localStorage.getItem(ENGINE_KEY);
    return v === "claude" ? "claude" : "hermes";
  } catch {
    return "hermes";
  }
}

export function loadModel(): FrontdoorModel {
  try {
    const v = localStorage.getItem(MODEL_KEY);
    return v === "opus" || v === "sonnet" || v === "haiku" ? v : "auto";
  } catch {
    return "auto";
  }
}

const ENGINE_OPTIONS = [
  { value: "hermes", label: "Hermes" },
  { value: "claude", label: "Claude" },
];

const MODEL_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "haiku", label: "Haiku" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus" },
];

const MODEL_HINT = "Auto: picks by task";

export function EngineToggle({
  engine,
  onChange,
  hideClaude = false,
}: {
  engine: FrontdoorEngine;
  onChange: (e: FrontdoorEngine) => void;
  hideClaude?: boolean;
}) {
  return (
    <SegmentedControl
      label="Engine"
      options={hideClaude ? ENGINE_OPTIONS.filter((o) => o.value !== "claude") : ENGINE_OPTIONS}
      value={engine}
      onChange={(v) => {
        const e: FrontdoorEngine = v === "claude" ? "claude" : "hermes";
        onChange(e);
        try {
          localStorage.setItem(ENGINE_KEY, e);
        } catch {
          // ignore
        }
      }}
    />
  );
}

/** The engine of an existing chat: fixed, not a control. */
export function EngineBadge({ engine, className = "" }: { engine: FrontdoorEngine; className?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border border-line px-1.5 py-0.5 text-caption text-fg-muted ${className}`}
    >
      {engine === "claude" ? "claude" : "hermes"}
    </span>
  );
}

export function ModelToggle({ model, onChange }: { model: FrontdoorModel; onChange: (m: FrontdoorModel) => void }) {
  return (
    <Tooltip content={MODEL_HINT}>
    <span className="max-w-full">
      <SegmentedControl
        label="Model (Auto: picks by task)"
        options={MODEL_OPTIONS}
        value={model}
        onChange={(v) => {
          const m: FrontdoorModel = v === "opus" || v === "sonnet" || v === "haiku" ? v : "auto";
          onChange(m);
          try {
            localStorage.setItem(MODEL_KEY, m);
          } catch {
            // ignore
          }
        }}
      />
    </span>
    </Tooltip>
  );
}
