import type {
  MakeJob,
  MakeSource,
  MakeTarget,
  MailAccountsResp,
  MailConfig,
  MailSendLog,
  MailTemplate,
  MeetingInsights,
  DocCommentRecord,
  NoteEntry,
  ScheduledRoutine,
  SlackDirectory,
  SlackSendLog,
  SlackSweepResp,
  TskTask,
  VibexpStatus,
} from "../../src/types";
import { FIXED_TIME } from "./shell";

/** Skills, Slack, Notes, Tasks, VibeXP and Make: what each tab loads on open. */

export const skillsMeta = { blubird_version: "1.10.0", playbook_path: null };

export const schedules: ScheduledRoutine[] = [];

export const mailTemplates: MailTemplate[] = [
  {
    id: "mtpl-intro",
    name: "Client intro",
    category: "client",
    account: "Google",
    to_addrs: "{{email}}",
    cc_addrs: "",
    bcc_addrs: "",
    subject: "Hello {{client_name}}",
    body_template: "Hi {{client_name}},\n\nNice to meet you on {{date}}.",
    sort_order: 10,
    updated_at: FIXED_TIME,
  },
];

export const mailAccounts: MailAccountsResp = {
  accounts: [{ id: "acct-1", name: "Google", type: "imap", enabled: true, emails: ["dev@example.com"] }],
  available: true,
};

export const mailConfig: MailConfig = {
  version: "3.0.0",
  problem: null,
  config_path: "/home/dev/.config/himalaya/config.toml",
  accounts: [
    {
      name: "google",
      email: "dev@example.com",
      display_name: "Dev",
      default: true,
      login: "dev@example.com",
      auth: "plain",
      password_command: "rbw get gmail-app-password",
      raw_password: false,
      imap: { host: "imap.gmail.com", port: 993, security: "tls" },
      smtp: { host: "smtp.gmail.com", port: 465, security: "tls" },
      mailboxes: { sent: "", drafts: "", trash: "", archive: "[Gmail]/All Mail" },
      save_copy: false,
    },
  ],
};

export const mailSends: MailSendLog[] = [];

export const slackDirectory: SlackDirectory = {
  items: [
    { id: "C0000000001", label: "#team", kind: "channel", extra: null },
    { id: "U0000000001", label: "Dev One", kind: "person", extra: null },
  ],
  updated_at: FIXED_TIME,
  refreshing: false,
};

export const slackHistory: SlackSendLog[] = [];

const sweepItem = {
  channel_label: "#team",
  thread_ts: null,
  message_at: FIXED_TIME,
  why: "Asked you directly about the release window.",
  excerpt: "Can we still ship the webhook retry today? The client is asking.",
  deadline: "",
  permalink: "https://example.slack.com/archives/C0000000001/p1712345678000100",
  chat_id: "chat-1",
  first_seen_at: FIXED_TIME,
  last_seen_at: FIXED_TIME,
};

export const slackSweep: SlackSweepResp = {
  items: [
    {
      ...sweepItem,
      id: "s1",
      key: "sweep:s1",
      severity: "urgent",
      channel_id: "C0000000001",
      message_ts: "1712345678.000100",
      author_name: "Dev One",
      summary: "Checkout webhooks failing in production for a long-named enterprise client",
      deadline: "today 17:00",
      suggested_action: "Confirm the hotfix ETA in the thread.",
      draft_reply: "Looking now. Hotfix ETA within the hour.",
    },
    {
      ...sweepItem,
      id: "s2",
      key: "sweep:s2",
      severity: "action",
      channel_id: "U0000000001",
      channel_label: "DM",
      message_ts: "1712345679.000200",
      author_name: "Dev One",
      summary: "Review request on the retry PR",
      suggested_action: "Reply with a review time.",
      draft_reply: "I'll review it after lunch.",
      permalink: null,
    },
  ],
  snoozed_count: 1,
  status: {
    schedule_id: "builtin:slack-sweep",
    exists: true,
    enabled: true,
    last_run_at: FIXED_TIME,
    last_chat_id: "chat-1",
    last_run_status: "completed",
    next_run_at: FIXED_TIME,
  },
};

export const notesTree: NoteEntry[] = [
  {
    path: "/home/dev/vault/Inbox/Webhooks.md",
    rel_path: "Inbox/Webhooks.md",
    name: "Webhooks.md",
    folder: "Inbox",
    modified_at: FIXED_TIME,
    size_bytes: 120,
    meeting_date: null,
    meeting_time: null,
    meeting_title: null,
    preview: "Retry plan for the webhook sweep.",
  },
];

export const tskTasks: TskTask[] = [
  { id: "t-1", number: 1, title: "Write the retry spec", status: "open", project: "workbench" },
];

export const vibexpStatus: VibexpStatus = { authenticated: false, raw: "" };

export const makeSources: MakeSource[] = [
  { id: "workbench", name: "workbench", dir: "/home/dev/projects/workbench", is_workbench: true },
];

export const makeJobs: MakeJob[] = [];

export const makeTargets: MakeTarget[] = [
  { name: "test", description: "Run the test suites" },
  { name: "build", description: "Build the web app and the server" },
];

/** Notes opens the first note on load. */
export const noteFile = {
  path: "/home/dev/vault/Inbox/Webhooks.md",
  content: "# Webhooks\n\nRetry plan for the webhook sweep.\n",
};

export const noteComments: DocCommentRecord[] = [];

export const meetingInsights: { insights: MeetingInsights | null } = { insights: null };

/** Git panel: one repo with a staged and an unstaged change. */
export const gitOverview = {
  repo_path: "/home/dev/projects/workbench",
  branch: "feat/git-panel",
  head: "abc1234",
  upstream: "origin/feat/git-panel",
  ahead: 1,
  behind: 0,
  operation: null,
  default_branch: "main",
  remotes: ["origin"],
  files: [
    { path: "web/src/pages/GitPage.tsx", orig_path: null, index: "A", worktree: ".", conflicted: false, untracked: false },
    { path: "server/src/routes/git.rs", orig_path: null, index: ".", worktree: "M", conflicted: false, untracked: false },
  ],
  branches: [
    { name: "feat/git-panel", is_remote: false, is_current: true, upstream: "origin/feat/git-panel", ahead: 1, behind: 0, gone: false, sha: "abc1234", date: "2026-12-15T08:00:00Z", author: "Dev", subject: "Git panel", merged: false, worktree_path: null },
    { name: "main", is_remote: false, is_current: false, upstream: "origin/main", ahead: 0, behind: 0, gone: false, sha: "def5678", date: "2026-12-14T08:00:00Z", author: "Dev", subject: "Release", merged: true, worktree_path: null },
    { name: "origin/main", is_remote: true, is_current: false, upstream: null, ahead: 0, behind: 0, gone: false, sha: "def5678", date: "2026-12-14T08:00:00Z", author: "Dev", subject: "Release", merged: false, worktree_path: null },
  ],
  stashes: [],
  commits: [{ sha: "abc1234abc1234", short: "abc1234", author: "Dev", date: "2026-12-15T08:00:00Z", refs: "HEAD -> feat/git-panel", subject: "Git panel" }],
  worktrees: [],
  busy: false,
};

export const blubirdPlugin = {
  installed_version: "1.10.0",
  latest_version: "1.11.0",
  update_available: true,
  check_error: null,
};

export const pagesFixtures = {
  "GET /api/plugins/blubird": blubirdPlugin,
  "GET /api/skills-meta": skillsMeta,
  "GET /api/schedules": schedules,
  "GET /api/mail/templates": mailTemplates,
  "GET /api/mail/accounts": mailAccounts,
  "GET /api/mail/config": mailConfig,
  "GET /api/mail/sends": mailSends,
  "GET /api/slack/directory": slackDirectory,
  "GET /api/slack/history": slackHistory,
  "GET /api/slack/sweep": slackSweep,
  "GET /api/notes/tree": notesTree,
  "GET /api/tsk/tasks": tskTasks,
  "GET /api/vibexp/status": vibexpStatus,
  "GET /api/make/sources": makeSources,
  "GET /api/projects/*/git/overview": gitOverview,
  "GET /api/make/jobs": makeJobs,
  "GET /api/make/sources/workbench/targets": makeTargets,
  "GET /api/notes/file": noteFile,
  "GET /api/notes/comments": noteComments,
  "GET /api/meetings/insights": meetingInsights,
};
