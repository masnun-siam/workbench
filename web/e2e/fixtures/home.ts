import type { AgentsUsageSnapshot, CoordinatorRunSummary, JevUsage, PulseSnapshot } from "../../src/types";
import { FIXED_TIME } from "./shell";

/** Home: pulse strip, agent usage, jev usage, coordinator runs. */

export const pulse: PulseSnapshot = {
  scope: "pinned",
  waiting_runs: [],
  prs: [],
  dirty_repos: [],
  blocked_tasks: [],
  updated_at: FIXED_TIME,
};

export const agentsUsage: AgentsUsageSnapshot = {
  agents: [
    {
      agent: "claude",
      label: "Claude",
      groups: [{ name: "All models", windows: [{ window: "5h", used_percent: 12, resets_at: FIXED_TIME }] }],
      fetched_at: FIXED_TIME,
      source: "live",
      error: null,
    },
  ],
  checked_at: FIXED_TIME,
  warning_at: 70,
  critical_at: 90,
};

export const jevUsage: JevUsage = {
  enabled: false,
  available: false,
  calls_24h: 0,
  cached_24h: 0,
  errors_24h: 0,
  tokens_24h: 0,
  cost_usd_24h: 0,
  last_error: null,
  by_purpose: [],
};

export const coordinatorRuns: CoordinatorRunSummary[] = [];

export const homeFixtures = {
  "GET /api/pulse": pulse,
  "GET /api/agents/usage": agentsUsage,
  "GET /api/jev/usage": jevUsage,
  "GET /api/coordinator-runs": coordinatorRuns,
};
