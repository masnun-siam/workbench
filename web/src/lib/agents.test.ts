import { describe, expect, it } from "vitest";
import { agentLabel, agentOptions, choiceFields, choiceSummary, defaultChoice, FALLBACK_AGENTS, supportsEffort } from "./agents";

const claude = FALLBACK_AGENTS.find((a) => a.id === "claude");
const agy = FALLBACK_AGENTS.find((a) => a.id === "agy");

describe("agent choices", () => {
  it("is one option per engine, opencode included", () => {
    expect(agentOptions(FALLBACK_AGENTS).map((o) => o.value)).toEqual(["claude", "agy", "qwen", "opencode"]);
  });

  it("keeps a current value the daemon no longer offers", () => {
    const opts = agentOptions(FALLBACK_AGENTS, { current: { engine: "gone" } });
    expect(opts.at(-1)).toMatchObject({ value: "gone", label: "gone" });
    expect(agentLabel(FALLBACK_AGENTS, "agy")).toBe("Antigravity");
    expect(agentLabel(FALLBACK_AGENTS, "gone")).toBe("gone");
  });

  it("starts an engine on Default model and effort", () => {
    expect(defaultChoice("claude")).toEqual({ engine: "claude" });
  });

  it("sends only the parts that were chosen", () => {
    expect(choiceFields({ model: " opus ", effort: "high" })).toEqual({ model: "opus", effort: "high" });
    expect(choiceFields({ model: "", effort: undefined })).toEqual({});
    expect(choiceFields(undefined)).toEqual({});
    expect(choiceSummary({ model: "opus", effort: "high" })).toBe("opus · high");
    expect(choiceSummary({ effort: "low" })).toBe("low");
    expect(choiceSummary({ model: null, effort: null })).toBe("");
  });

  it("has no effort when the engine lists none or the agy model carries its own", () => {
    expect(supportsEffort(claude, "opus", [])).toBe(true);
    expect(supportsEffort(undefined, undefined)).toBe(false);
    expect(supportsEffort({ ...claude!, capabilities: { usage: true, models: true, efforts: [] } }, undefined)).toBe(false);
    const models = [{ id: "gemini-high", label: "Gemini High", effort_in_id: true }, { id: "gemini", label: "Gemini" }];
    expect(supportsEffort(agy, "gemini-high", models)).toBe(false);
    expect(supportsEffort(agy, "gemini", models)).toBe(true);
  });
});
