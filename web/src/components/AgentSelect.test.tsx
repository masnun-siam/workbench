import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { AgentSelect } from "./AgentSelect";
import type { AgentEndpoint, AgentInfo } from "../types";

vi.mock("../api", () => ({
  api: { listAgents: vi.fn(), listAgentEndpoints: vi.fn(), getSettings: vi.fn() },
}));

const agents: AgentInfo[] = [
  { id: "claude", label: "Claude Code", skill_delivery: "native", capabilities: { usage: true, models: false } },
  { id: "opencode", label: "opencode", skill_delivery: "inline", capabilities: { usage: false, models: true } },
];
const endpoints: AgentEndpoint[] = [
  { id: "local", name: "Local", base_url: "http://x/v1", models: ["gemma:7b"], api_key_set: false },
];

function renderSelect(onChange = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AgentSelect value={{ engine: "claude" }} onChange={onChange} withModels aria-label="Agent" />
    </QueryClientProvider>
  );
  return onChange;
}

describe("AgentSelect", () => {
  beforeEach(() => {
    vi.mocked(api.listAgents).mockResolvedValue(agents);
    vi.mocked(api.listAgentEndpoints).mockResolvedValue(endpoints);
    vi.mocked(api.getSettings).mockResolvedValue({ opencode_default_model: "local/gemma:7b" } as never);
  });

  it("names the default model on the plain opencode option", async () => {
    renderSelect();
    fireEvent.click(screen.getByRole("button", { name: /agent/i }));
    expect(await screen.findByRole("option", { name: "opencode · default (local/gemma:7b)" })).toBeTruthy();
  });

  it("offers the daemon's agents and one option per endpoint/model, and reports the choice", async () => {
    const onChange = renderSelect();
    fireEvent.click(screen.getByRole("button", { name: /agent/i }));
    const opt = await screen.findByRole("option", { name: "opencode · local/gemma:7b" });
    expect(screen.getByRole("option", { name: "Claude Code" })).toBeTruthy();
    fireEvent.click(opt);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ engine: "opencode", model: "local/gemma:7b" }));
  });
});
