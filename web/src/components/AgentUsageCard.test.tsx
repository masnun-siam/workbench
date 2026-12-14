import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { AgentUsageCard } from "./AgentUsageCard";
import type { AgentsUsageSnapshot } from "../types";

vi.mock("../api", () => ({
  api: {
    agentsUsage: vi.fn(),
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

describe("AgentUsageCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
