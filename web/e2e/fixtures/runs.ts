import { respond } from "../support/mockApi";
import { runs } from "./shell";

/** Runs: the run detail the desktop layout auto-selects (first visible run) and its stream. */
export const runsFixtures = {
  "GET /api/runs/*": (req: { path: string }) => {
    const id = decodeURIComponent(req.path.split("/").pop() ?? "");
    return runs.find((r) => r.id === id) ?? respond({ status: 404, json: { error: "run not found" } });
  },
  "GET /api/runs/*/stream": { sse: [] },
} as const;
