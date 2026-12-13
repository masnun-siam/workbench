import type {
  MakeJob,
  MakeSource,
  MakeTarget,
  MeetingInsights,
  DocCommentRecord,
  NoteEntry,
  ScheduledRoutine,
  SlackDirectory,
  SlackSendLog,
  TskTask,
  VibexpStatus,
} from "../../src/types";
import { FIXED_TIME } from "./shell";

/** Skills, Slack, Notes, Tasks, VibeXP and Make: what each tab loads on open. */

export const skillsMeta = { blubird_version: "1.10.0", playbook_path: null };

export const schedules: ScheduledRoutine[] = [];

export const slackDirectory: SlackDirectory = {
  items: [
    { id: "C0000000001", label: "#team", kind: "channel", extra: null },
    { id: "U0000000001", label: "Dev One", kind: "person", extra: null },
  ],
  updated_at: FIXED_TIME,
  refreshing: false,
};

export const slackHistory: SlackSendLog[] = [];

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

export const pagesFixtures = {
  "GET /api/skills-meta": skillsMeta,
  "GET /api/schedules": schedules,
  "GET /api/slack/directory": slackDirectory,
  "GET /api/slack/history": slackHistory,
  "GET /api/notes/tree": notesTree,
  "GET /api/tsk/tasks": tskTasks,
  "GET /api/vibexp/status": vibexpStatus,
  "GET /api/make/sources": makeSources,
  "GET /api/make/jobs": makeJobs,
  "GET /api/make/sources/workbench/targets": makeTargets,
  "GET /api/notes/file": noteFile,
  "GET /api/notes/comments": noteComments,
  "GET /api/meetings/insights": meetingInsights,
};
