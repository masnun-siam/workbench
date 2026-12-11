import type { FrontdoorModel } from "../types";

const MODEL_KEY = "wb.frontdoor.model";

export function loadModel(): FrontdoorModel {
  try {
    const v = localStorage.getItem(MODEL_KEY);
    return v === "opus" || v === "sonnet" || v === "haiku" ? v : "auto";
  } catch {
    return "auto";
  }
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
          className={`rounded-md px-2.5 py-1 font-medium capitalize ${
            model === m ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );
}
