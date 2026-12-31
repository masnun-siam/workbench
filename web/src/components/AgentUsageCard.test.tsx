import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { AgentUsageCard } from "./AgentUsageCard";
import type { AgentsUsageSnapshot, HermesStatus } from "../types";

vi.mock("../api", () => ({
  api: {
    agentsUsage: vi.fn(),
    hermesStatus: vi.fn(),
  },
}));

const SAMPLE: AgentsUsageSnapshot = {
  checked_at: new Date().toISOString(),
  warning_at: 80,
  critical_at: 95,
  agents: [
    {
      agent: "claude",
      label: "Claude",
      fetched_at: new Date().toISOString(),
      source: "live",
      error: null,
      groups: [
        {
          name: "All models",
          windows: [
            { window: "5h", used_percent: 20, resets_at: new Date(Date.now() + 106 * 60_000).toISOString() },
            { window: "7d", used_percent: 35, resets_at: new Date(Date.now() + 103 * 3600_000).toISOString() },
          ],
        },
      ],
    },
    {
      agent: "agy",
      label: "Antigravity",
      fetched_at: new Date().toISOString(),
      source: "live",
      error: null,
      groups: [
        {
          name: "Gemini Models",
          windows: [
            { window: "5h", used_percent: 3, resets_at: new Date(Date.now() + 296 * 60_000).toISOString() },
            { window: "7d", used_percent: 88, resets_at: new Date(Date.now() + 44 * 3600_000).toISOString() },
          ],
        },
        {
          name: "Claude and GPT models",
          windows: [
            { window: "5h", used_percent: 0, resets_at: null },
            { window: "7d", used_percent: 50, resets_at: new Date(Date.now() + 48 * 3600_000).toISOString() },
          ],
        },
      ],
    },
  ],
};

const HERMES: HermesStatus = {
  installed: true,
  bin_path: null,
  configured_bin_override: null,
  version: null,
  running: false, mcp_tools: null, mcp_error: null,
  port: 18642,
  last_sync_at: null,
  last_sync_error: null,
  primary: null,
  fallbacks: [],
  providers: [{ provider: "openrouter", label: "OpenRouter", configured: true, source: "config", masked: "••••abcd" }],
  paid_enabled: true,
  monthly_spend_usd: 1.25,
  monthly_budget_usd: 5,
  daily_spend_usd: 0.5,
  daily_budget_usd: 0.5,
  tokenharbor_enabled: true,
  allow_gemini_pro: false,
  custom: { enabled: false, active: false, base_url: null, model: null, key_configured: false, warning: null },
  tokenharbor: {
    configured: true,
    plan_name: "Pro",
    plan_used_pct: 62,
    plan_exhausted: false,
    free_used_pct: 100,
    free_exhausted: true,
    free_disabled: false,
    reset_at: new Date(Date.now() + 5 * 3600_000).toISOString(),
    free_cooldown_until: null,
    pass_cooldown_until: null,
  },
};

describe("AgentUsageCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.hermesStatus).mockResolvedValue(undefined as unknown as HermesStatus);
  });

  it("shows Token Harbor free + Pass allowances and OpenRouter caps", async () => {
    vi.mocked(api.agentsUsage).mockResolvedValue(SAMPLE);
    vi.mocked(api.hermesStatus).mockResolvedValue(HERMES);
    render(<AgentUsageCard />);

    await waitFor(() => {
      expect(screen.getByText("Token Harbor")).toBeVisible();
    });
    expect(screen.getByRole("progressbar", { name: "Token Harbor free allowance" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByRole("progressbar", { name: "Token Harbor Pro Pass" })).toHaveAttribute("aria-valuenow", "62");
    expect(screen.getByText(/^exhausted, resets/)).toBeVisible();
    expect(screen.getByText("month $1.25 / $5.00")).toBeVisible();
    expect(screen.getByText("day $0.50 / $0.50")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "OpenRouter day spend" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByText("cap reached")).toBeVisible();
  });

  it("renders single-group and multi-group agents with accessible progress bars", async () => {
    vi.mocked(api.agentsUsage).mockResolvedValue(SAMPLE);
    render(<AgentUsageCard />);

    await waitFor(() => {
      expect(screen.getByText("Claude")).toBeVisible();
    });
    expect(screen.getByText("Antigravity")).toBeVisible();
    expect(screen.getByText("Gemini Models")).toBeVisible();
    expect(screen.getByText("Claude and GPT models")).toBeVisible();

    const gemini7d = screen.getByRole("progressbar", { name: "Gemini Models 7-day" });
    expect(gemini7d).toHaveAttribute("aria-valuenow", "88");
    expect(screen.getByText("88%")).toHaveClass("text-warning");
    expect(screen.getByText("not started")).toBeVisible();
  });

  it("shows OpenCode Go's monthly limit alongside its 5-hour and 7-day limits", async () => {
    vi.mocked(api.agentsUsage).mockResolvedValue({
      ...SAMPLE,
      agents: [
        ...SAMPLE.agents,
        {
          agent: "opencode",
          label: "OpenCode Go",
          fetched_at: new Date().toISOString(),
          source: "live",
          error: null,
          groups: [
            {
              name: "OpenCode Go",
              windows: [
                { window: "5h", used_percent: 0, resets_at: new Date(Date.now() + 5 * 3600_000).toISOString() },
                { window: "7d", used_percent: 5, resets_at: new Date(Date.now() + 6 * 86400_000).toISOString() },
                { window: "30d", used_percent: 2, resets_at: new Date(Date.now() + 29 * 86400_000).toISOString() },
              ],
            },
          ],
        },
      ],
    });
    render(<AgentUsageCard />);

    await waitFor(() => {
      expect(screen.getByText("OpenCode Go")).toBeVisible();
    });
    expect(screen.getByText("Monthly limit")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "OpenCode Go 7-day" })).toHaveAttribute("aria-valuenow", "5");
    expect(screen.getByRole("progressbar", { name: "OpenCode Go monthly" })).toHaveAttribute("aria-valuenow", "2");
  });

  it("shows an error notice while keeping cached data visible", async () => {
    vi.mocked(api.agentsUsage).mockResolvedValue({
      ...SAMPLE,
      agents: [
        {
          ...SAMPLE.agents[0],
          error: "token expired",
        },
      ],
    });
    render(<AgentUsageCard />);

    await waitFor(() => {
      expect(screen.getByText(/Unavailable: token expired/)).toBeVisible();
    });
    expect(screen.getByRole("progressbar", { name: "Claude 5-hour" })).toHaveAttribute("aria-valuenow", "20");
  });
});
