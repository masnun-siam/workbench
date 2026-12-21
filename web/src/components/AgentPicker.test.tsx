import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { FALLBACK_AGENTS, type AgentChoice } from "../lib/agents";
import { AgentPicker } from "./AgentPicker";

vi.mock("../api", () => ({
  api: { listAgents: vi.fn(), engineModels: vi.fn(), getSettings: vi.fn() },
}));

function Harness({ initial, onChange }: { initial: AgentChoice; onChange: (c: AgentChoice) => void }) {
  const [v, setV] = useState(initial);
  return (
    <AgentPicker
      value={v}
      onChange={(c) => {
        setV(c);
        onChange(c);
      }}
    />
  );
}

function renderPicker(initial: AgentChoice = { engine: "claude" }) {
  const onChange = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Harness initial={initial} onChange={onChange} />
    </QueryClientProvider>
  );
  return onChange;
}

describe("AgentPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(api.listAgents).mockResolvedValue(FALLBACK_AGENTS);
    vi.mocked(api.getSettings).mockResolvedValue({
      engine_defaults: { claude: { model: "sonnet", effort: "medium" } },
    } as never);
    vi.mocked(api.engineModels).mockImplementation(async (engine: string) =>
      engine === "agy"
        ? {
            models: [
              { id: "gemini-high", label: "Gemini High", effort_in_id: true },
              { id: "gemini-pro", label: "Gemini Pro" },
            ],
            custom: false,
            error: null,
          }
        : engine === "claude"
          ? { models: [{ id: "opus", label: "Opus" }], custom: true, error: null }
          : { models: [], custom: false, error: null }
    );
  });

  it("names the Settings defaults on the Default entries", async () => {
    renderPicker();
    await waitFor(() => expect(screen.getByRole("button", { name: "Agent model" })).toHaveTextContent("Default (sonnet)"));
    expect(screen.getByRole("button", { name: "Agent effort" })).toHaveTextContent("Default (medium)");
  });

  it("reports a model and an effort choice", async () => {
    const onChange = renderPicker();
    fireEvent.click(await screen.findByRole("button", { name: "Agent model" }));
    fireEvent.click(await screen.findByRole("option", { name: "Opus" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ engine: "claude", model: "opus" }));
    fireEvent.click(screen.getByRole("button", { name: "Agent effort" }));
    fireEvent.click(await screen.findByRole("option", { name: "high" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ engine: "claude", model: "opus", effort: "high" }));
  });

  it("resets model and effort when the engine changes", async () => {
    const onChange = renderPicker({ engine: "claude", model: "opus", effort: "high" });
    fireEvent.click(await screen.findByRole("button", { name: "Agent engine" }));
    fireEvent.click(await screen.findByRole("option", { name: "Antigravity" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ engine: "agy" }));
  });

  it("accepts a custom model id for engines that allow it", async () => {
    const onChange = renderPicker();
    fireEvent.click(await screen.findByRole("button", { name: "Agent model" }));
    fireEvent.click(await screen.findByRole("option", { name: "Custom…" }));
    fireEvent.change(await screen.findByLabelText("Agent custom model id"), { target: { value: "claude-opus-4-7" } });
    expect(onChange).toHaveBeenLastCalledWith({ engine: "claude", model: "claude-opus-4-7" });
  });

  it("offers no custom entry for agy and disables effort for a model with effort in its id", async () => {
    renderPicker({ engine: "agy", model: "gemini-high" });
    const effort = await screen.findByRole("button", { name: "Agent effort" });
    await waitFor(() => expect(effort).toBeDisabled());
    expect(screen.getByText("Effort is part of the model id.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agent model" }));
    await screen.findByRole("option", { name: "Gemini Pro" });
    expect(screen.queryByRole("option", { name: "Custom…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh models" })).toBeTruthy();
  });

  it("offers a model refresh for opencode and lists the connected models", async () => {
    vi.mocked(api.engineModels).mockImplementation(async (engine: string) =>
      engine === "opencode"
        ? { models: [{ id: "ep/m1", label: "ep/m1" }, { id: "opencode-go/deepseek-v4.1-flash", label: "opencode-go/deepseek-v4.1-flash" }], custom: false, error: null }
        : { models: [], custom: false, error: null }
    );
    const onChange = renderPicker({ engine: "opencode" });
    fireEvent.click(await screen.findByRole("button", { name: "Agent model" }));
    expect(await screen.findByRole("option", { name: "ep/m1" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "opencode-go/deepseek-v4.1-flash" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh models" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "opencode-go/deepseek-v4.1-flash" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ engine: "opencode", model: "opencode-go/deepseek-v4.1-flash" }));
  });

  it("hides effort for an engine without efforts", async () => {
    vi.mocked(api.listAgents).mockResolvedValue([
      { id: "x", label: "X", skill_delivery: "inline", capabilities: { usage: false, models: true, efforts: [] } },
    ]);
    renderPicker({ engine: "x" });
    await screen.findByRole("button", { name: "Agent model" });
    expect(screen.queryByRole("button", { name: "Agent effort" })).toBeNull();
  });
});
