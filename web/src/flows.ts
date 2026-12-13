
/**
 * The blubird engineering flows, encoded from PLAYBOOK.md of blubird 1.10.0
 * (~/.claude/plugins/cache/agentic-workflow/blubird/1.10.0/PLAYBOOK.md).
 * When the installed plugin version differs, the Flows page warns: re-check this file against it.
 */
export const PLAYBOOK_VERSION = "1.10.0";

/** Where a step runs: the product's Documentation Repo, one code repo, each code repo, or each developer's machine. */
export type StepWhere = "docs" | "code" | "each-code" | "each-dev" | "anywhere" | "human";

export interface FlowStep {
  id: string;
  title: string;
  /** Skill id as the catalog names it ("blubird:create-prd"). Absent for human gates and notes. */
  skill?: string;
  /** Argument template; `{name}` placeholders become inputs. */
  args?: string;
  where: StepWhere;
  /** Human gate (H1, H2, merge) or a manual step: shown as a checkpoint, launches nothing. */
  gate?: string;
  note?: string;
  /** Alternatives: exactly one applies (e.g. one issue vs several, reproduced or not). */
  choices?: { label: string; steps: FlowStep[] }[];
}

export interface Flow {
  id: string;
  number: number;
  title: string;
  when: string;
  steps: FlowStep[];
}

/** One-line meaning of each human gate a step can name, for the glossary and the gate tooltips. */
export const GATE_HELP: Record<string, string> = {
  H1: "Human gate 1: a person approves and merges the PRD pull request before the work is broken into issues.",
  H2: "Human gate 2: a person reviews and merges the code pull request, then tells the session \"merged\".",
  merge: "A person merges the pull request. Agents never merge.",
  reporter: "The person who reported the bug answers the questions left on the issue; then reproduce-bug runs again.",
  release: "A person opens the release pull request from staging to the production branch and merges it.",
  "in this PR": "Not a separate issue: a person makes the smallest fix inside the pull request being worked on, in its own commit.",
};

export const FLOWS: Flow[] = [
  {
    id: "new-project",
    number: 1,
    title: "New project",
    when: "A product starts from nothing.",
    steps: [
      { id: "onboard-docs", title: "Onboard the Documentation Repo (writes .blubird/repos.json)", skill: "blubird:agentic-onboard", where: "docs" },
      { id: "onboard-code", title: "Onboard each code repo", skill: "blubird:agentic-onboard", where: "each-code" },
      { id: "onboard-dev", title: "Each developer, each repo: clean the local machine", skill: "blubird:agentic-onboard", args: "--dev", where: "each-dev" },
      {
        id: "foundation-prd",
        title: "First PRD: the foundation",
        skill: "blubird:create-prd",
        args: "The foundation: auth, roles and the base layout",
        where: "docs",
        note: "Then continue with flow 3 (New feature) from step 1's human gate.",
      },
    ],
  },
  {
    id: "existing-project",
    number: 2,
    title: "Existing project joins the workflow",
    when: "A running product with scattered docs moves onto the workflow.",
    steps: [
      { id: "onboard-docs", title: "Onboard the Documentation Repo", skill: "blubird:agentic-onboard", where: "docs" },
      {
        id: "collect",
        title: "Collect the scattered docs into draft business docs (docs/business/<module>/<feature>.md)",
        skill: "blubird:collect-docs",
        args: "{paths?}",
        where: "docs",
      },
      { id: "onboard-code", title: "Onboard each code repo", skill: "blubird:agentic-onboard", where: "each-code" },
      { id: "refine", title: "Refine the docs, one session per module (empty = all modules)", skill: "blubird:refine-docs", args: "{module?}", where: "docs" },
      {
        id: "validate",
        title: "After a module is refined: validate the code against it (one shared 'Business validation' epic)",
        skill: "blubird:business-code-validator",
        args: "{module?}",
        where: "docs",
      },
      { id: "refine-issues", title: "Refine the validation epic's issues", skill: "blubird:refine-issues", args: "{epic}", where: "each-code" },
      { id: "implement", title: "Implement them", skill: "blubird:implement-issue", args: "{issue}", where: "code" },
      { id: "docs-full", title: "Document each code repo in full", skill: "blubird:docs-updater", args: "full", where: "each-code" },
      { id: "onboard-dev", title: "Each developer: clean the local machine", skill: "blubird:agentic-onboard", args: "--dev", where: "each-dev" },
    ],
  },
  {
    id: "new-feature",
    number: 3,
    title: "New feature (the main flow)",
    when: "An idea becomes merged PRs.",
    steps: [
      {
        id: "prd",
        title: "Write the PRD: interview, PRD file, its GitHub epic, PRD PR",
        skill: "blubird:create-prd",
        args: "{idea}",
        where: "docs",
      },
      { id: "h1", title: "H1: a human approves and merges the PRD PR", where: "human", gate: "H1" },
      {
        id: "tasks",
        title: "Break the PRD into child issues in each code repo (blocked-by links, Backlog)",
        skill: "blubird:create-tasks",
        args: "{prd}",
        where: "docs",
        note: "Pick the PRD below; the epic is matched to it by its prd-<slug> label.",
      },
      {
        id: "refine",
        title: "Refine the epic's issues in each code repo (label refined; unblocked ones move to Ready)",
        skill: "blubird:refine-issues",
        args: "{epic}",
        where: "each-code",
      },
      {
        id: "implement",
        title: "Implement",
        where: "anywhere",
        choices: [
          {
            label: "One issue at a time",
            steps: [{ id: "one", title: "Implement one issue (or the epic: picks its next Ready issue)", skill: "blubird:implement-issue", args: "{issue}", where: "code" }],
          },
          {
            label: "Several in parallel",
            steps: [
              {
                id: "coord",
                title: "Coordinate up to 5 implement-issue sessions from the docs repo",
                skill: "blubird:project-coordinator",
                args: "{epic}",
                where: "docs",
                note: "coordinator-plus adds pr-grind and auto-merge on top: /coordinator-plus <epic> --grind --auto-merge.",
              },
            ],
          },
        ],
        note:
          "Inside implement-issue: worktree + branch issue-<n>-<slug> → code and tests → verifier-locally → pr-review <branch> → draft PR, green CI, comments handled → issue In review.",
      },
      {
        id: "h2",
        title: "H2: a human reviews and merges, then tells the session \"merged\" (issue closes → Done, worktree removed, unblocked issues → Ready)",
        where: "human",
        gate: "H2",
      },
      { id: "docs", title: "When the epic is finished: update each code repo's docs", skill: "blubird:docs-updater", where: "each-code" },
    ],
  },
  {
    id: "small-change",
    number: 4,
    title: "Small change request",
    when: "An approved PRD is locked: validate the change against the business docs first.",
    steps: [
      {
        id: "classify",
        title: "Does the change alter a product decision (behaviour, rules, limits, roles)?",
        where: "anywhere",
        choices: [
          {
            label: "Yes: new PRD naming the earlier one",
            steps: [
              { id: "prd", title: "Write a change PRD that names the earlier PRD", skill: "blubird:create-prd", args: "{change}", where: "docs" },
              { id: "tasks", title: "After its PRD PR is merged: break it into issues", skill: "blubird:create-tasks", args: "{prd}", where: "docs" },
            ],
          },
          {
            label: "No: small tweak",
            steps: [{ id: "one", title: "File one issue in the code repo", skill: "blubird:create-tasks", args: "{change}", where: "code", note: "Write the change, where it is and why in the text box." }],
          },
        ],
      },
      { id: "refine", title: "Refine it (validates against the business docs, then Ready)", skill: "blubird:refine-issues", args: "{issue}", where: "code" },
      { id: "implement", title: "Implement it", skill: "blubird:implement-issue", args: "{issue}", where: "code" },
      { id: "merge", title: "A human merges; the business docs are marked delivered", where: "human", gate: "merge" },
    ],
  },
  {
    id: "bug",
    number: 5,
    title: "Bug report",
    when: "Something is broken.",
    steps: [
      {
        id: "repro",
        title: "Is there an issue?",
        where: "anywhere",
        choices: [
          {
            label: "Yes",
            steps: [{ id: "repro-issue", title: "Reproduce from the issue and its evidence", skill: "blubird:reproduce-bug", args: "{issue}", where: "code" }],
          },
          {
            label: "No, only symptoms",
            steps: [
              { id: "repro-sym", title: "Reproduce from pasted errors, logs, screenshots", skill: "blubird:reproduce-bug", args: "{symptoms}", where: "code" },
              { id: "file", title: "File the issue with the result", skill: "blubird:create-tasks", args: "{symptoms}", where: "code" },
              { id: "repro-again", title: "Reproduce on the new issue", skill: "blubird:reproduce-bug", args: "{issue}", where: "code" },
            ],
          },
        ],
      },
      {
        id: "reproduced",
        title: "Reproduced? (a Reproduction section is written)",
        where: "anywhere",
        choices: [
          { label: "Yes", steps: [{ id: "refine", title: "Refine it, then Ready", skill: "blubird:refine-issues", args: "{issue}", where: "code" }] },
          {
            label: "No",
            steps: [
              {
                id: "ask",
                title: "Exact questions are commented for the reporter; the issue stays in Backlog. Rerun reproduce-bug when answers arrive.",
                where: "human",
                gate: "reporter",
              },
            ],
          },
        ],
      },
      { id: "implement", title: "Implement: the test fails first, then the fix, PR In review", skill: "blubird:implement-issue", args: "{issue}", where: "code" },
      { id: "merge", title: "A human merges", where: "human", gate: "merge" },
    ],
  },
  {
    id: "mid-task",
    number: 6,
    title: "Something found mid-task",
    when: "A bug or follow-up turns up during other work.",
    steps: [
      {
        id: "blocks",
        title: "Does it block the current issue?",
        where: "anywhere",
        choices: [
          {
            label: "Yes",
            steps: [{ id: "fix", title: "Fix it in this PR as the smallest change, in its own commit", where: "human", gate: "in this PR" }],
          },
          {
            label: "No",
            steps: [
              { id: "file", title: "File it", skill: "blubird:create-tasks", args: "{finding}", where: "code" },
              { id: "refine", title: "Refine it; it is picked up later like any issue", skill: "blubird:refine-issues", args: "{issue}", where: "code" },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "review-comments",
    number: 7,
    title: "Review comments on a PR",
    when: "People, CodeRabbit or Copilot left comments.",
    steps: [
      { id: "fix", title: "Fix or answer every comment, get CI green, set the PR ready again", skill: "blubird:pr-review", args: "{pr} --fix", where: "code" },
      { id: "merge", title: "A human merges", where: "human", gate: "merge" },
      {
        id: "review-other",
        title: "To review someone else's PR, or your own branch before pushing",
        skill: "blubird:pr-review",
        args: "{pr}",
        where: "code",
      },
      {
        id: "qa",
        title: "QA a PR like a tester: every acceptance criterion against the running app",
        skill: "blubird:qa-review",
        args: "{pr}",
        where: "code",
      },
    ],
  },
  {
    id: "security",
    number: 8,
    title: "Weekly security",
    when: "Every week; the person who runs it is recorded.",
    steps: [
      { id: "sweep", title: "Sweep every repo: one security issue per fix action", skill: "blubird:security-sweep", args: "{repos?}", where: "docs" },
      { id: "refine", title: "Refine each security issue", skill: "blubird:refine-issues", args: "{issue}", where: "code" },
      { id: "implement", title: "Implement it", skill: "blubird:implement-issue", args: "{issue}", where: "code" },
    ],
  },
  {
    id: "release",
    number: 9,
    title: "Release",
    when: "staging goes to production.",
    steps: [
      {
        id: "release",
        title: "A human opens the release PR from staging to the production branch and merges it",
        where: "human",
        gate: "release",
        note: "The playbook has no release skill. /release-pr (personal skill) can draft the PR body and announcement.",
      },
    ],
  },
  {
    id: "routine",
    number: 10,
    title: "Daily and weekly routine",
    when: "Recurring.",
    steps: [
      { id: "day-end", title: "End of each day", skill: "blubird:day-end-reconcile", where: "anywhere" },
      { id: "weekly", title: "End of each week", skill: "blubird:weekly-review", where: "anywhere" },
      { id: "feedback", title: "A skill did something wrong", skill: "blubird:skill-feedback", args: "{feedback}", where: "anywhere" },
      { id: "reconcile", title: "Mine closed PRs for lessons", skill: "blubird:skill-feedback", args: "reconcile", where: "anywhere" },
      { id: "ci", title: "CI is slow (each repo)", skill: "blubird:ci-optimize", where: "each-code" },
    ],
  },
];

/** How a flow input is picked: free text, or chosen from the product's PRDs, issues and PRs. */
export type InputKind = "text" | "line" | "prd" | "epic" | "issue" | "pr" | "module" | "repos";

export const INPUTS: Record<string, { label: string; kind: InputKind; hint: string }> = {
  idea: { label: "Feature idea", kind: "text", hint: "Describe the feature in plain words. Paste the client's request, rules (R-1, R-2…), links. The PRD interview fills the gaps." },
  change: { label: "The change", kind: "text", hint: "What should change, where (page, endpoint, file) and why. Name the earlier PRD if it changes one." },
  symptoms: { label: "Symptoms", kind: "text", hint: "Paste the error, logs, Sentry link, what the user saw and since when." },
  finding: { label: "Finding", kind: "text", hint: "Found under #<n>: what, where (file:line), evidence." },
  feedback: { label: "Feedback", kind: "text", hint: "What the skill did, and what you expected instead." },
  prd: { label: "PRD", kind: "prd", hint: "docs/prds/<module>/<feature>.md" },
  epic: { label: "Epic", kind: "epic", hint: "epic number" },
  issue: { label: "Issue", kind: "issue", hint: "issue number" },
  pr: { label: "Pull request", kind: "pr", hint: "PR number, branch or commit range" },
  module: { label: "Module", kind: "module", hint: "all modules" },
  paths: { label: "Source material", kind: "line", hint: "./old-specs ./meeting-notes (optional)" },
  repos: { label: "Repos", kind: "repos", hint: "all repos" },
};

/** `{name}` / `{name?}` placeholders of an argument template, in order, deduplicated. */
export function placeholders(template?: string): { name: string; optional: boolean }[] {
  if (!template) return [];
  const out: { name: string; optional: boolean }[] = [];
  for (const m of template.matchAll(/\{([^}?]+)(\?)?\}/g))
    if (!out.some((o) => o.name === m[1])) out.push({ name: m[1], optional: Boolean(m[2]) });
  return out;
}

export function fillArgs(template: string | undefined, values: Record<string, string>): string {
  if (!template) return "";
  return template
    .replace(/\{([^}?]+)\??\}/g, (_, k: string) => {
      const v = values[k]?.trim() ?? "";
      // Numbers go bare ("120", as the playbook types them), whatever was typed ("#120").
      return /^#\d+$/.test(v) ? v.slice(1) : v;
    })
    .replace(/[ \t]+/g, " ")
    .trim();
}
