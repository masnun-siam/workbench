import { describe, expect, it } from "vitest";
import { agentLabel, agentOptions, choiceValue, FALLBACK_AGENTS, parseChoiceValue, resolveDefaultModel } from "./agents";
import type { AgentEndpoint, AgentInfo } from "../types";

const agents: AgentInfo[] = [
  ...FALLBACK_AGENTS,
  { id: "opencode", label: "opencode", skill_delivery: "inline", capabilities: { usage: false, models: true } },
];
const endpoints: AgentEndpoint[] = [
  { id: "local", name: "Local", base_url: "http://x/v1", models: ["gemma:7b", "qwen"], api_key_set: true },
];

describe("agent choices", () => {
  it("round-trips an engine and a model with colons", () => {
    expect(parseChoiceValue("claude")).toEqual({ engine: "claude" });
    const v = choiceValue({ engine: "opencode", model: "local/gemma:7b" });
    expect(parseChoiceValue(v)).toEqual({ engine: "opencode", model: "local/gemma:7b" });
  });

  it("lists one option per endpoint/model for engines with model choice", () => {
    const opts = agentOptions(agents, endpoints, { withModels: true });
    expect(opts.map((o) => o.label)).toEqual([
      "Claude Code",
      "Antigravity",
      "Qwen Code",
      "opencode · default model",
      "opencode · local/gemma:7b",
      "opencode · local/qwen",
    ]);
  });

  it("names the default model on the plain model-engine option", () => {
    const opts = agentOptions(agents, endpoints, { withModels: true, defaultModel: "local/qwen" });
    expect(opts[3].label).toBe("opencode · default (local/qwen)");
    expect(opts[3].model).toBeUndefined();
  });

  it("treats a dangling default as unset", () => {
    expect(resolveDefaultModel(endpoints, "local/qwen")).toBe("local/qwen");
    expect(resolveDefaultModel(endpoints, "gone/x")).toBe("");
    expect(resolveDefaultModel(endpoints, "local/missing")).toBe("");
    expect(resolveDefaultModel(endpoints, undefined)).toBe("");
  });

  it("is one option per engine without models", () => {
    expect(agentOptions(agents, endpoints).map((o) => o.value)).toEqual(["claude", "agy", "qwen", "opencode"]);
  });

  it("keeps a current value the daemon no longer offers", () => {
    const opts = agentOptions(FALLBACK_AGENTS, [], { current: { engine: "gone" } });
    expect(opts.at(-1)).toMatchObject({ value: "gone", label: "gone" });
    expect(agentLabel(agents, "agy")).toBe("Antigravity");
    expect(agentLabel(agents, "gone")).toBe("gone");
  });
});
