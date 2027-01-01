import type {
  AgentInfo,
  EngineModelsResponse,
  AttentionSnapshot,
  AttentionStreamEvent,
  DictationStatusResponse,
  LocalModelStatus,
  HealthResponse,
  HostRecord,
  PinnedAction,
  ProjectRecord,
  PtySessionInfo,
  RunRecord,
  SkillSummary,
  SlackTemplate,
  WorkbenchSettings,
} from "../../src/types";

/**
 * Fixtures for the endpoints every tab loads (App.tsx queries plus the attention
 * stream). Fixed ids and timestamps so screenshots and assertions are stable.
 * Each page task adds its own `fixtures/<area>.ts`; never edit another area's.
 */

export const FIXTURE_PROJECT_ID = "proj-workbench";
export const FIXED_TIME = "2026-12-13T09:00:00Z";

export const health: HealthResponse = {
  ok: true,
  auth_required: true,
  active_runs: 0,
  tools: [
    { name: "claude", available: true, path: "/usr/local/bin/claude", version: "2.0.0" },
    { name: "gh", available: true, path: "/usr/local/bin/gh", version: "2.60.0" },
  ],
};

export const settings: WorkbenchSettings = {
  workspace_roots: ["/home/dev/projects"],
  obsidian_vault_path: "/home/dev/vault",
  meeting_manager_folder: "Meetings",
  default_engine: "claude",
  default_permission_mode: "accept-edits",
  max_parallel: 3,
  mcp_make_allowlist: [],
  jev_enabled: false,
  auto_end_idle_sessions: false,
  auto_end_idle_minutes: 30,
  idle_nudge_enabled: false,
  idle_nudge_minutes: 20,
  idle_nudge_prompt: "",
  quick_notes_obsidian_inbox: "Inbox",
  vault_rag_enabled: false,
  vault_rag_model: "nomic-embed-text",
  vault_rag_ollama_url: "http://127.0.0.1:11434",
  vault_rag_exclude: [],
  vault_rag_hermes: false,
  mail_hermes: false,
  engine_defaults: {},
};

export const projects: ProjectRecord[] = [
  {
    id: FIXTURE_PROJECT_ID,
    name: "workbench",
    path: "/home/dev/projects/workbench",
    kind: "repo",
    github_repo: "example/workbench",
    parent_product_id: null,
    repos_json: null,
    discovered_auto: 1,
    pinned: 1,
    created_at: FIXED_TIME,
    locations: [{ host_id: "local", host_name: null, path: "/home/dev/projects/workbench", last_scanned_at: FIXED_TIME }],
    default_host_id: null,
  },
  {
    id: "proj-api",
    name: "api-service",
    path: "/home/dev/projects/api-service",
    kind: "repo",
    github_repo: "example/api-service",
    parent_product_id: null,
    repos_json: null,
    discovered_auto: 1,
    pinned: 0,
    created_at: FIXED_TIME,
    // On the hub and on homelab: the launch surfaces show the machine picker for it.
    locations: [
      { host_id: "local", host_name: null, path: "/home/dev/projects/api-service", last_scanned_at: FIXED_TIME },
      { host_id: "host-homelab", host_name: "homelab", path: "/home/dev/api-service", last_scanned_at: FIXED_TIME },
    ],
    default_host_id: "local",
  },
];

/** `GET /api/hosts`: the hub first, then one healthy machine. */
export const hosts: HostRecord[] = [
  {
    id: "local",
    name: "This machine",
    state: "connected",
    enabled: true,
    workspace_roots: ["/home/dev/projects"],
    max_parallel: 3,
    default_engine: null,
    os: "darwin",
    home: "/home/dev",
    health: null,
    last_seen_at: null,
    last_scanned_at: null,
    removed: false,
  },
  {
    id: "host-homelab",
    name: "homelab",
    state: "connected",
    enabled: true,
    workspace_roots: ["/home/dev"],
    max_parallel: 2,
    default_engine: "claude",
    os: "linux",
    home: "/home/dev",
    health: {
      state: "connected",
      reachable: true,
      home: "/home/dev",
      os: "linux",
      tools: { claude: true, gh: false, git: true, opencode: false, agy: false, qwen: false, hc: true },
      claude_logged_in: true,
      skills_dir: true,
      checked_at: FIXED_TIME,
    },
    last_seen_at: FIXED_TIME,
    last_scanned_at: FIXED_TIME,
    removed: false,
  },
];

export const skills: SkillSummary[] = [
  {
    id: "blubird:implement-issue",
    name: "implement-issue",
    namespace: "blubird",
    command: "/blubird:implement-issue",
    description: "Implement one refined GitHub issue end to end.",
    argument_hint: "<issue>",
    category: "workflow",
    source_path: "/home/dev/.claude/skills/implement-issue/SKILL.md",
  },
  {
    id: "code-review",
    name: "code-review",
    namespace: "",
    command: "/code-review",
    description: "Review the current diff for correctness bugs.",
    argument_hint: "",
    category: "review",
    source_path: "/home/dev/.claude/skills/code-review/SKILL.md",
  },
];

export const pinnedActions: PinnedAction[] = [
  {
    id: "pin-1",
    title: "Review open PRs",
    skill_id: "code-review",
    engine: "claude",
    project_id: FIXTURE_PROJECT_ID,
    permission_mode: "accept-edits",
    prompt_template: null,
    default_args: null,
    sort_order: 0,
    created_at: FIXED_TIME,
  },
];

const baseRun = {
  project_id: FIXTURE_PROJECT_ID,
  repo_path: "/home/dev/projects/workbench",
  engine: "claude",
  mode: "headless",
  permission_mode: "accept-edits",
  provider_session_id: null,
  issue_number: null,
  github_repo: "example/workbench",
  batch_id: null,
  pending_question_json: null,
  pty_session_id: null,
  transcript_cursor: null,
  activity: null,
  pr_number: null,
  jev_health: null,
  host_id: null,
  host_name: null,
  host_state: null,
} as const;

export const runs: RunRecord[] = [
  {
    ...baseRun,
    id: "run-done",
    skill_id: "code-review",
    title: "Review open PRs",
    prompt: "/code-review",
    status: "completed",
    exit_code: 0,
    created_at: "2026-12-13T08:00:00Z",
    started_at: "2026-12-13T08:00:01Z",
    finished_at: "2026-12-13T08:04:30Z",
  },
  {
    ...baseRun,
    id: "run-failed",
    skill_id: "blubird:implement-issue",
    title: "Implement issue #42",
    prompt: "/blubird:implement-issue 42",
    issue_number: 42,
    status: "failed",
    exit_code: 1,
    created_at: "2026-12-13T07:00:00Z",
    started_at: "2026-12-13T07:00:01Z",
    finished_at: "2026-12-13T07:10:00Z",
  },
];

export const slackTemplates: SlackTemplate[] = [
  {
    id: "tpl-standup",
    name: "Standup",
    category: "team",
    recipient_id: "C0000000001",
    recipient_label: "#team",
    body_template: "Yesterday: {{yesterday}}\nToday: {{today}}",
    ai_skill_id: null,
    sort_order: 0,
    updated_at: FIXED_TIME,
  },
];

export const attentionSnapshot: AttentionSnapshot = {
  items: [
    {
      key: "run_failed:run-failed",
      kind: "run_failed",
      severity: "warning",
      notify: false,
      title: "Implement issue #42 failed",
      subtitle: "workbench",
      timestamp: "2026-12-13T07:10:00Z",
      project_id: FIXTURE_PROJECT_ID,
      project_name: "workbench",
      run_id: "run-failed",
      dismissed: false,
    },
  ],
  active_count: 1,
  passive_count: 0,
  total_count: 1,
  snoozed_count: 0,
  updated_at: FIXED_TIME,
};

const parakeetStatus: LocalModelStatus = {
  state: "not_downloaded",
  compiled_in: true,
  model_id: "parakeet-tdt-0.6b-v3-int8",
  model_label: "Parakeet TDT 0.6B v3 (int8)",
  streaming: false,
  size_bytes: 660_162_990,
  progress: null,
  downloaded_bytes: 0,
  error: null,
};

export const dictationStatus: DictationStatusResponse = {
  configured: false,
  provider: "deepgram",
  model: "nova-3",
  mode: "streaming",
  base_url: "",
  language: "en",
  smart_format: true,
  keyterms: [],
  keys: { deepgram: { configured: false, source: "none", hint: "" } },
  local: parakeetStatus,
  local_models: [
    parakeetStatus,
    {
      ...parakeetStatus,
      model_id: "tinyasr-en",
      model_label: "TinyASR English (int4)",
      streaming: true,
      size_bytes: 35_337_796,
    },
  ],
};

export const ptySessions: PtySessionInfo[] = [];

/** Front-door chats are runs; none open. */
export const frontdoorChats: RunRecord[] = [];

const attentionEvents: AttentionStreamEvent[] = [{ type: "snapshot", snapshot: attentionSnapshot }];

export const agents: AgentInfo[] = [
  {
    id: "claude",
    label: "Claude Code",
    skill_delivery: "native",
    capabilities: { usage: true, models: true, custom_model: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
  },
  {
    id: "agy",
    label: "Antigravity",
    skill_delivery: "inline",
    capabilities: { usage: true, models: true, custom_model: false, efforts: ["none", "low", "medium", "high", "xhigh", "max"] },
  },
];

export const engineModels: EngineModelsResponse = {
  models: [
    { id: "opus", label: "Opus" },
    { id: "sonnet", label: "Sonnet" },
  ],
  custom: true,
  error: null,
};

/** `"METHOD /api/path"` → response, for `mockApi`. */
export const shellFixtures = {
  "GET /api/health": health,
  "GET /api/settings": settings,
  "GET /api/agents": agents,
  "GET /api/engines/*/models": engineModels,
  "GET /api/projects": projects,
  "GET /api/hosts": hosts,
  "GET /api/skills": skills,
  "GET /api/pinned-actions": pinnedActions,
  "GET /api/runs": runs,
  "GET /api/slack/templates": slackTemplates,
  "GET /api/attention/stream": { sse: attentionEvents },
  // Loaded by the dictation controls, the terminal dock and the ⌘K front door on several tabs.
  "GET /api/dictate/status": dictationStatus,
  "GET /api/pty/sessions": ptySessions,
  "GET /api/frontdoor/chats": frontdoorChats,
} as const;
