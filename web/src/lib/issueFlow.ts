import type { GitHubIssue } from "../types";

/**
 * The playbook's next step for one issue (blubird PLAYBOOK 1.10.0, flows 3–5):
 * bug without a Reproduction → reproduce-bug; not refined → refine-issues;
 * refined and Ready → implement-issue; an epic → refine its children / coordinate it from the docs repo.
 */
export interface IssueNextStep {
  board: string | null;
  /** "ok" when implement-issue may start now, otherwise a coordinator-style verdict. */
  verdict: string;
  skill: string | null;
  label: string;
  where: "code" | "docs" | null;
  reason: string;
}

export function labelNames(issue: GitHubIssue): string[] {
  return issue.labels.map((l) => (l.name || "").toLowerCase());
}

export function boardStatus(issue: GitHubIssue): string | null {
  const items = issue.projectItems ?? [];
  const named = items.map((i) => i.status?.name).filter(Boolean) as string[];
  return named[0] ?? null;
}

const norm = (s: string | null) => (s || "").toLowerCase().replace(/[^a-z]/g, "");

export function nextStepFor(issue: GitHubIssue): IssueNextStep {
  const labels = labelNames(issue);
  const board = boardStatus(issue);
  const b = norm(board);
  const refined = labels.includes("refined");
  const isEpic = labels.includes("epic") || /^epic:/i.test(issue.title);
  const isBug = labels.includes("bug") || labels.includes("type:bug");
  const hasRepro = /^#{1,3}\s*reproduction\b/im.test(issue.body || "");

  if (issue.state.toLowerCase() === "closed" || b === "done") {
    return { board, verdict: "done", skill: null, label: "Done", where: null, reason: "Closed / Done" };
  }
  if (isEpic) {
    return {
      board,
      verdict: "epic",
      skill: refined ? "blubird:project-coordinator" : "blubird:refine-issues",
      label: refined ? "Coordinate epic" : "Refine epic",
      where: refined ? "docs" : "code",
      reason: refined
        ? "Epic: run its Ready issues in parallel from the Documentation Repo (flow 3, step 4)."
        : "Epic: refine its child issues in each code repo (flow 3, step 3).",
    };
  }
  if (b === "inreview") {
    return { board, verdict: "in-review", skill: null, label: "In review", where: null, reason: "Waiting for the human merge (H2), or run pr-review --fix on its PR." };
  }
  if (b === "inprogress") {
    return { board, verdict: "in-progress", skill: null, label: "In progress", where: null, reason: "An implement-issue session already owns it." };
  }
  if (isBug && !hasRepro) {
    return { board, verdict: "not-ready:no-reproduction", skill: "blubird:reproduce-bug", label: "Reproduce", where: "code", reason: "Bug without a Reproduction section (flow 5)." };
  }
  if (!refined) {
    return { board, verdict: "not-ready:unrefined", skill: "blubird:refine-issues", label: "Refine", where: "code", reason: "Not refined yet: write What/Why/How and acceptance criteria first." };
  }
  if (board && b !== "ready") {
    return {
      board,
      verdict: `not-ready:${board.toLowerCase()}`,
      skill: null,
      label: board,
      where: null,
      reason: "Refined but not Ready: usually still blocked by another issue.",
    };
  }
  return { board, verdict: "ok", skill: "blubird:implement-issue", label: "Implement", where: "code", reason: "Refined and Ready." };
}
