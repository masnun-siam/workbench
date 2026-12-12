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

export function EngineToggle({
  engine,
  onChange,
}: {
  engine: FrontdoorEngine;
  onChange: (e: FrontdoorEngine) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
      {(["hermes", "claude"] as const).map((e) => (
        <button
          key={e}
          onClick={() => {
            onChange(e);
            try {
              localStorage.setItem(ENGINE_KEY, e);
            } catch {
              // ignore
            }
          }}
          className={`rounded-md px-2 py-1 font-medium capitalize ${
            engine === e ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          {e}
        </button>
      ))}
    </div>
  );
}

export function ModelToggle({ model, onChange }: { model: FrontdoorModel; onChange: (m: FrontdoorModel) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
      {(["auto", "haiku", "sonnet", "opus"] as const).map((m) => (
        <button
          key={m}
          onClick={() => {
            onChange(m);
            try {
              localStorage.setItem(MODEL_KEY, m);
            } catch {
              // ignore
            }
          }}
          className={`rounded-md px-2 py-1 font-medium capitalize ${
            model === m ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );
}
