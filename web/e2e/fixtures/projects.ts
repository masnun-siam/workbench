import type {
  FlowContext,
  GitHubIssue,
  GitHubPr,
  GitStatusInfo,
  IssueReadiness,
  PrDetailResponse,
  PrPriority,
  ProjectEpicSummary,
  ProjectSummaryResponse,
} from "../../src/types";
import { FIXED_TIME, FIXTURE_PROJECT_ID } from "./shell";

/** Projects, Flows and PR Review: the selected project's GitHub and git data. */

const P = `/api/projects/${FIXTURE_PROJECT_ID}`;

export const issues: GitHubIssue[] = [
  {
    number: 42,
    title: "Add retry to the webhook sweep",
    state: "OPEN",
    url: "https://github.com/example/workbench/issues/42",
    body: "## What\nRetry failed webhooks.",
    updatedAt: FIXED_TIME,
    labels: [{ name: "enhancement", color: "a2eeef" }],
    assignees: [],
    github_repo: "example/workbench",
    coordinator_claimed: false,
    projectItems: [{ title: "Board", status: { name: "Ready" } }],
  },
  {
    number: 7,
    title: "Epic: Webhooks",
    state: "OPEN",
    url: "https://github.com/example/workbench/issues/7",
    body: "",
    updatedAt: FIXED_TIME,
    labels: [{ name: "epic", color: "5319e7" }],
    assignees: [],
    github_repo: "example/workbench",
    coordinator_claimed: false,
  },
];

export const prs: GitHubPr[] = [
  {
    number: 101,
    title: "fix(#42): retry the webhook sweep",
    state: "OPEN",
    isDraft: false,
    headRefName: "issue-42-webhook-retry",
    baseRefName: "main",
    reviewDecision: "REVIEW_REQUIRED",
    url: "https://github.com/example/workbench/pull/101",
    updatedAt: FIXED_TIME,
    author: { login: "dev" },
    statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
    createdAt: FIXED_TIME,
    additions: 40,
    deletions: 3,
    mergeable: "MERGEABLE",
    labels: [],
    reviewRequests: [],
    github_repo: "example/workbench",
  },
];

export const summary: ProjectSummaryResponse = {
  project_id: FIXTURE_PROJECT_ID,
  repos: [],
  coordinators: [],
  active_runs: [],
  active_pty_sessions: [],
  cleanup_config: {
    allow_library_cleanup: false,
    clean_node: false,
    clean_flutter: false,
    clean_rust: false,
    clean_gradle: false,
    clean_php: false,
    clean_python: false,
  },
};

export const epics: ProjectEpicSummary[] = [
  {
    number: 7,
    title: "Epic: Webhooks",
    url: "https://github.com/example/workbench/issues/7",
    github_repo: "example/workbench",
    updated_at: FIXED_TIME,
    labels: ["epic"],
    total_children: 1,
    completed_children: 0,
    open_children: 1,
    child_numbers: [42],
    source: "sub_issues",
  },
];

export const gitStatus: GitStatusInfo = { branch: "main", dirty_count: 0, worktrees: [] };

export const flowContext: FlowContext = {
  map: [
    {
      name: "workbench",
      role: "monorepo",
      repo: "example/workbench",
      rel_path: ".",
      abs_path: "/home/dev/projects/workbench",
      exists: true,
    },
  ],
  monorepo: true,
  prds: [
    {
      path: "docs/prds/web/webhooks.md",
      module: "web",
      title: "Webhooks",
      status: "Approved",
      slug: "webhooks",
      modified: 1765616400,
    },
  ],
  modules: ["web"],
};

/** Readiness by issue number; empty, so the badges stay hidden. */
export const readiness: Record<string, IssueReadiness> = {};

/** jev triage by PR; empty, so no priority chips. */
export const prTriage: Record<string, PrPriority> = {};

/** PR Review opens the first PR on load. */
export const prDetail: PrDetailResponse = {
  detail: {
    ...prs[0],
    body: "Closes #42.",
    author: { login: "dev" },
    statusCheckRollup: prs[0].statusCheckRollup ?? [],
    mergeable: "MERGEABLE",
    additions: 40,
    deletions: 3,
    labels: [],
    reviewRequests: [],
    createdAt: FIXED_TIME,
    mergeStateStatus: "CLEAN",
    reviews: [],
    comments: [],
    closingIssuesReferences: [{ number: 42 }],
    commits: [{ oid: "abc1234", messageHeadline: "fix(#42): retry the webhook sweep" }],
    isCrossRepository: false,
  },
  diff_files: [],
  inline_comments: [],
  github_repo: "example/workbench",
};

export const projectsFixtures = {
  [`GET ${P}/issues`]: issues,
  [`GET ${P}/prs`]: prs,
  [`GET ${P}/summary`]: summary,
  [`GET ${P}/epics`]: epics,
  [`GET ${P}/git-status`]: gitStatus,
  [`GET ${P}/flow-context`]: flowContext,
  [`GET ${P}/issues/readiness`]: readiness,
  [`POST ${P}/prs/triage`]: prTriage,
  [`GET ${P}/prs/101`]: prDetail,
  // jev's suggested agent for the open PR; null when jev is off.
  [`POST ${P}/prs/101/suggest-agent`]: null,
  "GET /api/github/viewer": { login: "dev" },
};
