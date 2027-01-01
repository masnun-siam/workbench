/** An agent adapter id from `GET /api/agents` ("claude", "agy", "opencode", "qwen", ...). */
export type Engine = string;

export interface AgentInfo {
  id: string;
  label: string;
  /** "native": the agent expands slash skills itself; "inline": Workbench hands it a skill.md. */
  skill_delivery: "native" | "inline";
  capabilities: {
    usage: boolean;
    /** The engine supports a per-run model choice. */
    models: boolean;
    /** A free-text model id is accepted (claude, qwen). */
    custom_model?: boolean;
    /** Reasoning-effort values the engine accepts; empty = no effort choice. */
    efforts?: string[];
  };
}

/** One entry of `GET /api/engines/{engine}/models`. */
export interface EngineModel {
  id: string;
  label: string;
  /** agy: the id already carries an effort suffix, so `--effort` is not passed. */
  effort_in_id?: boolean;
}

export interface EngineModelsResponse {
  models: EngineModel[];
  /** A free-text model id is accepted. */
  custom: boolean;
  error?: string | null;
}

/** Settings default model and effort for one engine; empty/absent = the CLI's own config decides. */
export interface EngineDefault {
  model?: string | null;
  effort?: string | null;
}

/** An OpenAI-compatible endpoint opencode runs against. The API key is never returned. */
export interface AgentEndpoint {
  id: string;
  name: string;
  base_url: string;
  models: string[];
  api_key_set: boolean;
}

export interface EndpointHealth {
  id: string;
  name: string;
  base_url: string;
  models: string[];
  healthy: boolean;
  latency_ms?: number | null;
  reason?: string | null;
}

export interface AgentHealthItem {
  id: string;
  label: string;
  healthy: boolean;
  binary_ok: boolean;
  reachable: boolean;
  latency_ms?: number | null;
  reason?: string | null;
  endpoints?: EndpointHealth[];
}

export interface TargetHealth {
  engine: string;
  model?: string | null;
  healthy: boolean;
  reason?: string | null;
}

export interface AgentHealthReport {
  agents: AgentHealthItem[];
  checked_at: string;
  target?: TargetHealth | null;
}
export type PermissionMode = "accept-edits" | "auto" | "plan" | "bypass";

export interface CliToolStatus {
  name: string;
  available: boolean;
  path?: string | null;
  version?: string | null;
  /** Why the tool cannot be used on this kind of hub (not counted as missing). */
  reason?: string | null;
  /** Present when Homebrew installed the binary. */
  brew?: BrewPackage | null;
}

export interface BrewPackage {
  /** Formula name or cask token, as `brew upgrade` takes it. */
  name: string;
  cask: boolean;
  installed_version: string;
  /** Newer version from `brew outdated`; null when up to date. */
  latest_version?: string | null;
  /** Pinned formulae are never upgraded by `brew upgrade`. */
  pinned: boolean;
}

export interface SlackcliHealth {
  installed: boolean;
  version?: string | null;
  /** null while unknown. */
  auth_ok?: boolean | null;
  workspace_name?: string | null;
  user_id?: string | null;
  auth_type?: string | null;
  /** null when the update check could not reach GitHub. */
  update_available?: boolean | null;
  latest_version?: string | null;
}

export interface SlackWorkspace {
  id: string;
  name: string;
  auth_type: string;
  is_default: boolean;
}

export interface SlackCanvas {
  id: string;
  title: string;
  edited_at?: number | null;
  permalink?: string | null;
}

export interface SlackCanvasContent {
  id: string;
  title: string;
  markdown: string;
}

export interface HealthResponse {
  ok: boolean;
  auth_required: boolean;
  active_runs: number;
  tools: CliToolStatus[];
  slackcli?: SlackcliHealth;
}

export interface WorkbenchSettings {
  workspace_roots: string[];
  obsidian_vault_path: string;
  meeting_manager_folder: string;
  default_engine: Engine;
  default_permission_mode: PermissionMode;
  max_parallel: number;
  /** Make targets that run without confirmation from the MCP front door. */
  mcp_make_allowlist?: string[];
  /** Use the jev CLI for calibrated decisions (needs-you, stuck runs, triage hints). */
  jev_enabled?: boolean;
  /** End interactive sessions that sat done/idle for `auto_end_idle_minutes` when jev judges them finished. */
  auto_end_idle_sessions?: boolean;
  /** Marking a Slack Sweep item done also marks its conversation read in Slack (default true). */
  slack_mark_read_on_done?: boolean;
  /** Slack workspace id or name every slackcli call uses; empty = slackcli's stored default. */
  slack_workspace?: string;
  auto_end_idle_minutes?: number;
  /** `<endpoint>/<model>` opencode runs use when the run picks no model; empty = opencode's own default. */
  /** Legacy; superseded by `engine_defaults.opencode.model`. Not sent or shown any more. */
  opencode_default_model?: string;
  /** Per-engine default model and effort, keyed by engine id. */
  engine_defaults?: Record<string, EngineDefault>;
  /** Engine ids turned off in Settings > Agents (hidden from pickers, rejected for new launches). */
  disabled_agents?: string[];
  /** Type `idle_nudge_prompt` (Antigravity: `idle_nudge_prompt_agy`) into interactive sessions idle for `idle_nudge_minutes` that are not finished or waiting on the user. */
  idle_nudge_enabled?: boolean;
  idle_nudge_minutes?: number;
  idle_nudge_prompt?: string;
  idle_nudge_prompt_agy?: string;
  /** Relative folder inside the Obsidian vault for Quick Notes export (default "Inbox"). */
  quick_notes_obsidian_inbox?: string;
  /** Voice dictation configuration (provider, model, language, smart_format, keyterms). */
  dictation?: DictationSettings;
  /** Vault RAG (front-door `notes_search`): index the Obsidian vault with local Ollama embeddings. */
  vault_rag_enabled?: boolean;
  vault_rag_model?: string;
  vault_rag_ollama_url?: string;
  /** Vault-relative folders left out of the index. */
  vault_rag_exclude?: string[];
  /** Let the Hermes front door see `notes_search` (its models run in the cloud). */
  vault_rag_hermes?: boolean;
  /** Let the Hermes front door use the email tools (its models run in the cloud). */
  mail_hermes?: boolean;
}

export interface VaultRagLastRun {
  finished_at: string;
  duration_ms: number;
  files_indexed: number;
  files_removed: number;
  chunks_embedded: number;
  error?: string | null;
}

export interface AndroidPublished {
  version_code: number;
  version_name: string;
  sha256: string;
  size: number;
  notes: string;
  published_at: string;
}

export interface AndroidDevice {
  version_code: number;
  version_name: string;
  checked_at: string;
}

export interface AndroidStatus {
  published: AndroidPublished | null;
  device: AndroidDevice | null;
}

export interface VaultRagStatus {
  enabled: boolean;
  vault_path: string;
  model: string;
  ollama_url: string;
  notes: number;
  chunks: number;
  chunks_with_vectors: number;
  chunks_without_vectors: number;
  syncing: boolean;
  last_run?: VaultRagLastRun | null;
  last_error?: string | null;
  ollama_reachable: boolean;
  model_available: boolean;
}

export type DictationProviderId = "deepgram" | "openai_compatible" | "local";
export type DictationMode = "streaming" | "batch";

export interface DictationSettings {
  provider: DictationProviderId;
  mode?: DictationMode;
  model: string;
  base_url: string;
  language: string;
  smart_format: boolean;
  keyterms: string[];
  /** Local provider: idle seconds before the model is unloaded. 0 = immediately, -1/null = never. */
  local_unload_timeout_secs?: number | null;
  /** Local provider: id of the model to run. Empty = the default (Parakeet). */
  local_model?: string;
}

export type LocalModelState =
  | "not_compiled"
  | "not_downloaded"
  | "downloading"
  | "ready"
  | "loading"
  | "loaded";

export interface LocalModelStatus {
  state: LocalModelState;
  compiled_in: boolean;
  model_id: string;
  model_label: string;
  /** Shows live text while the user speaks. */
  streaming: boolean;
  size_bytes: number;
  /** 0..1 while downloading. */
  progress: number | null;
  downloaded_bytes: number;
  error: string | null;
}

export interface LocalWarmResponse {
  session_id: string | null;
  local: LocalModelStatus;
}

export interface DictationKeyStatus {
  configured: boolean;
  source: "config" | "env" | "none";
  hint: string;
}

export interface DictationStatusResponse {
  configured: boolean;
  provider: DictationProviderId;
  model: string;
  mode: DictationMode;
  base_url: string;
  language: string;
  smart_format: boolean;
  keyterms: string[];
  keys: Record<string, DictationKeyStatus>;
  /** The selected local model. */
  local: LocalModelStatus;
  local_models: LocalModelStatus[];
}

/** A jev hint as the server returns it: a label plus its probability/confidence. */
export interface JevHint {
  label: string;
  confidence: number;
  detail?: string;
}

export interface JevRouteResult {
  id: string | null;
  confidence: number;
  probabilities: { id: string; p: number }[];
}

export interface SkillSuggestion {
  id: string;
  name: string;
  command: string;
  p: number;
}

export interface JevUsagePurpose {
  purpose: string;
  calls: number;
  cached: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  avg_latency_ms: number | null;
}

export interface AgentUsageWindow {
  window: "5h" | "7d" | "30d";
  used_percent: number;
  resets_at: string | null;
}

export interface AgentUsageGroup {
  name: string;
  windows: AgentUsageWindow[];
  scoped?: { label: string; used_percent: number; resets_at: string | null }[];
}

export interface AgentUsage {
  agent: Engine;
  label: string;
  groups: AgentUsageGroup[];
  fetched_at: string | null;
  source: "live" | "statusline" | null;
  error: string | null;
}

export interface AgentsUsageSnapshot {
  agents: AgentUsage[];
  checked_at: string;
  warning_at: number;
  critical_at: number;
}

export interface JevUsage {
  enabled: boolean;
  available: boolean;
  calls_24h: number;
  cached_24h: number;
  errors_24h: number;
  tokens_24h: number;
  cost_usd_24h: number;
  last_error: { error: string; at: string } | null;
  by_purpose: JevUsagePurpose[];
}

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  kind: "repo" | "product_docs";
  github_repo?: string | null;
  parent_product_id?: string | null;
  repos_json?: string | null;
  discovered_auto: number;
  pinned: number;
  created_at: string;
  /** Another project with the same primary GitHub repository (epic #1 D5), for the "Same repo as" badge. */
  duplicate_of?: string | null;
  /** Machines the project exists on (list and detail responses). */
  locations?: ProjectLocation[];
  /** Machine id the launch picker preselects; null/absent = automatic. */
  default_host_id?: string | null;
}

/** The hub's id in `locations`, `GET /api/hosts` and the `host` request fields. */
export const LOCAL_HOST_ID = "local";

export interface ProjectLocation {
  /** "local" for the hub. */
  host_id: string;
  /** null for the hub. */
  host_name: string | null;
  path: string;
  last_scanned_at?: string | null;
}

export interface HostHealth {
  state: string;
  reachable: boolean;
  home?: string | null;
  os?: string | null;
  tools: Record<string, boolean>;
  claude_logged_in: boolean;
  skills_dir: boolean;
  checked_at: string;
}

/** A machine from `GET /api/hosts`; the first entry is the hub (`id: "local"`). */
export interface HostRecord {
  id: string;
  name: string;
  /** Raw hc state (connected, unreachable, ...) or "removed". */
  state: string;
  enabled: boolean;
  workspace_roots: string[];
  max_parallel: number;
  default_engine?: string | null;
  os?: string | null;
  home?: string | null;
  health?: HostHealth | null;
  last_seen_at?: string | null;
  last_scanned_at?: string | null;
  removed: boolean;
}

/** `GET /api/projects/{id}/transfer-preview`. */
export interface TransferPreview {
  from: string;
  to: string;
  source_path: string;
  dest_path: string;
  has_remote: boolean;
  remote_url?: string | null;
  branch?: string | null;
  head?: string | null;
  dirty_files: number;
  untracked_files: number;
  unpushed_commits: number;
  active_runs: number;
  /** Reasons the transfer cannot start at all. */
  blockers: string[];
  /** Extra reason a move (not a copy) cannot start. */
  move_blocker?: string | null;
}

export type TransferMode = "copy" | "move";

/** A copy / move of a project's checkout to another machine. */
export interface ProjectTransfer {
  id: string;
  project_id: string;
  from_host_id?: string | null;
  from_host_name?: string | null;
  to_host_id?: string | null;
  to_host_name?: string | null;
  source_path: string;
  dest_path: string;
  mode: TransferMode;
  status: "queued" | "running" | "done" | "failed";
  step?: string | null;
  log: string;
  warnings: string[];
  error?: string | null;
  source_head?: string | null;
  source_deletable: boolean;
  /** Why the original cannot be deleted (when `source_deletable` is false). */
  delete_blocker?: string | null;
  source_deleted: boolean;
  created_at: string;
  finished_at?: string | null;
}

export interface HostScanResult {
  roots: number;
  found: number;
  matched: number;
  created: number;
  removed: number;
}

export interface GitStatusInfo {
  branch: string;
  dirty_count: number;
  worktrees: {
    path: string;
    head?: string | null;
    branch?: string | null;
  }[];
}

export interface SkillSummary {
  id: string;
  name: string;
  namespace: string;
  command: string;
  description: string;
  argument_hint: string;
  category: string;
  source_path: string;
}

export interface BlubirdPluginStatus {
  installed_version: string | null;
  latest_version: string | null;
  update_available: boolean;
  check_error: string | null;
}

export interface SkillInfo extends SkillSummary {
  body: string;
}

export interface PinnedAction {
  id: string;
  title: string;
  skill_id: string;
  engine: Engine;
  /** "<endpoint>/<model>" for engines with model choice (opencode). */
  model?: string | null;
  effort?: string | null;
  project_id?: string | null;
  permission_mode: PermissionMode;
  prompt_template?: string | null;
  default_args?: string | null;
  sort_order: number;
  created_at: string;
}

export interface GitHubIssue {
  number: number;
  title: string;
  state: string;
  url: string;
  body?: string | null;
  updatedAt: string;
  labels: { name?: string; color?: string }[];
  assignees: { login?: string }[];
  github_repo: string;
  coordinator_claimed: boolean;
  projectItems?: { title?: string; status?: { name?: string } | null }[];
}

export interface GitHubIssueComment {
  id?: string;
  author?: { login?: string } | null;
  authorAssociation?: string;
  body: string;
  createdAt: string;
  url?: string;
}

export interface GitHubIssueDetail extends Omit<GitHubIssue, "coordinator_claimed"> {
  stateReason?: string | null;
  author?: { login?: string } | null;
  createdAt?: string;
  closedAt?: string | null;
  milestone?: { title?: string } | null;
  comments: GitHubIssueComment[];
}

export interface GitHubPr {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  reviewDecision?: string | null;
  url: string;
  updatedAt: string;
  author?: { login?: string } | null;
  statusCheckRollup?: PrCheck[] | null;
  createdAt?: string | null;
  additions?: number | null;
  deletions?: number | null;
  /** MERGEABLE | CONFLICTING | UNKNOWN */
  mergeable?: string | null;
  labels?: { name?: string; color?: string }[] | null;
  reviewRequests?: { login?: string; name?: string; slug?: string }[] | null;
  github_repo: string;
}

/** One entry of gh's statusCheckRollup: a CheckRun (name/status/conclusion) or a StatusContext (context/state). */
export interface PrCheck {
  __typename?: string;
  name?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  context?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface QuestionOption {
  label: string;
  description?: string | null;
}

export interface QuestionItem {
  question: string;
  header?: string | null;
  options: QuestionOption[];
  multi_select?: boolean;
}

export interface PendingQuestion {
  source: string;
  question: string;
  options: QuestionOption[];
  raw?: unknown;
  /** Every question of one AskUserQuestion call; absent for single questions. */
  questions?: QuestionItem[];
  current?: number;
  multi_select?: boolean;
}

/** jev's verdict on one idle/done session, from the End done sessions preview. */
export interface EndDonePreviewItem {
  run_id: string;
  title: string;
  done: boolean;
  confidence: number;
  reason: string;
}

export interface EndDoneResult {
  run_id: string;
  ended: boolean;
  message: string;
}

export type RunStatus =
  | "queued"
  | "running"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "cancelled"
  | "interactive"
  | "handed_off";

export interface RunRecord {
  id: string;
  project_id?: string | null;
  repo_path: string;
  skill_id?: string | null;
  title: string;
  prompt: string;
  engine: Engine;
  /** "<endpoint>/<model>" for engines with model choice (opencode). */
  model?: string | null;
  effort?: string | null;
  /** The skill.md Workbench wrote for an inline-skill engine. */
  skill_path?: string | null;
  /** Source run id when continued from another run with a different engine. */
  parent_run_id?: string | null;
  mode: string;
  permission_mode: string;
  status: RunStatus;
  provider_session_id?: string | null;
  issue_number?: number | null;
  github_repo?: string | null;
  batch_id?: string | null;
  pending_question_json?: string | null;
  exit_code?: number | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  pty_session_id?: string | null;
  transcript_cursor?: number | null;
  /** Terminal activity from hc: working | blocked | done | idle. */
  activity?: string | null;
  /** Set when the run was launched for a pull request of `github_repo`. */
  pr_number?: number | null;
  /** jev run-health verdict, JSON `{level,label,confidence,checked_at}` (level 1 looping, 2 stuck). */
  jev_health?: string | null;
  /** 1 when pinned to stay in the Active run list and skip auto-end/cleanup. */
  pinned?: number;
  /** Machine the run is on; null = the hub. */
  host_id?: string | null;
  host_name?: string | null;
  /** "connected" | "offline"; null for the hub. */
  host_state?: "connected" | "offline" | null;
}

/** jev's guess for the pending question's option (advisory). */
export interface QuestionHint {
  question_id?: string | null;
  tool_id?: string | null;
  likely_option?: string | null;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface RunEventRecord {
  id: number;
  run_id: string;
  seq: number;
  event_type: string;
  payload_json: string;
  raw_json?: string | null;
  created_at: string;
}

export interface CoordinatorSessionInfo {
  run_id: string;
  pty_id: string | null;
  alive: boolean;
}

export interface ProxyAttachment {
  id: string;
  repo_dir: string;
  coord_run_id: string;
  run_id: string;
  pty_id: string | null;
  status: "attached" | "detached" | "lost";
  attached_at: string;
  detached_at: string | null;
  detach_reason: string | null;
  log_path: string;
}

export interface ProxyDecision {
  proxy_id: string;
  id: string;
  received_at: string;
  issue: string | null;
  pr: string | null;
  question: string;
  options: string[];
  asker_rec: string | null;
  jev_choice: string | null;
  jev_p: number | null;
  opus: string | null;
  /** "hold" means held for the owner. */
  decision: string;
  why: string;
  answered_at: string | null;
  /** Ordinary runs: what became of the question. Absent on coordinator runs. */
  outcome?: ProxyOutcome;
}

/** asking: with the proxy · owner: you answered first · the rest came back to you (except answered). */
export type ProxyOutcome = "asking" | "answered" | "held" | "timed_out" | "failed" | "owner" | "detached";

export interface CoordinatorProxyView {
  eligible: boolean;
  ineligible_reason: string | null;
  active: ProxyAttachment | null;
  attachments: ProxyAttachment[];
  decisions: ProxyDecision[];
  skipped_lines: number;
}

/** Proxy owner of any run; `coordinator` when the run is a coordinator's own session. */
export interface RunProxyView extends CoordinatorProxyView {
  kind: "run" | "coordinator";
  /** What happened to the question the run shows now. */
  question: { id: string; state: ProxyOutcome; reason: string | null } | null;
}

export interface CoordinatorRunSummary {
  coordinator_session?: CoordinatorSessionInfo | null;
  id: string;
  repo_dir: string;
  repo?: string | null;
  launch_path?: string | null;
  max_slots?: number | null;
  started?: string | null;
  is_live: boolean;
  /** running: loop alive · paused: loop ended with work left · drained: the run finished its queue. */
  loop_state: "running" | "paused" | "drained";
  /** Terminal backend Workbench last started the loop with. */
  terminal?: string | null;
  loop_pid?: number | null;
  poll_calls?: number | null;
  poll_result?: string | null;
  queued_issues: string[];
  tracked_prs: Record<string, unknown>;
  recent_events: string[];
  run_path: string;
  config: CoordinatorRunConfig;
  poll: CoordinatorPollStats;
  queue: CoordinatorQueueEntry[];
  issues: CoordinatorIssue[];
  /** Refinement panes (absent from an older daemon). */
  refines?: CoordinatorRefine[];
  /** Agents that hit a usage limit or lost their login: nothing new launches on them. */
  blocked_agents?: CoordinatorBlockedAgent[];
  events: CoordinatorEvent[];
  push?: CoordinatorPushQueue | null;
  relaunch: string[];
  pull_held?: string | null;
  /** A product run's repos; empty for a single-repo run. */
  children: { name: string; repo?: string | null; path: string }[];
  hold_secs: number;
  now: number;
}

export interface CoordinatorRunConfig {
  source?: string | null;
  destination?: string | null;
  implement_skill?: string | null;
  product?: string | null;
  auto_merge: boolean;
  merge_gate?: string | null;
  grind: boolean;
  grind_mode?: string | null;
  push_queue: boolean;
  round_robin: boolean;
  refine?: boolean;
  /** The agent each role resolves to; a role not in `own_engines` follows the parent. */
  parent_engine?: string;
  implement_engine?: string;
  implement_model?: string | null;
  grind_engine?: string;
  refine_engine?: string;
  own_engines?: string[];
  /** Owner rules given to every pane opened from now on. */
  note?: string | null;
}

export interface CoordinatorBlockedAgent {
  agent: string;
  since?: number | null;
  reason: string;
  tag: string;
}

export interface CoordinatorRefine {
  number: string;
  tag: string;
  repo?: string | null;
  title?: string | null;
  status?: "open" | "done" | "failed" | null;
  state?: string | null;
  started?: number | null;
  session_id?: string | null;
  last_message?: string | null;
  waiting_since?: number | null;
  engine?: string | null;
  asks_owner: boolean;
  agent_blocked: boolean;
  needs_you: boolean;
}

export type CoordinatorIssueAction =
  | "relaunch"
  | "leave"
  | "grind-relaunch"
  | "refine-relaunch"
  | "merge-anyway"
  | "merge-retry"
  | "merge-gate"
  | "merge-leave";

export type CoordinatorGate = "approval" | "grind" | "both" | "either" | "none";

/** Mid-run changes; only the fields given are applied. */
export interface CoordinatorSettingsPatch {
  /** 0 pauses new launches. */
  max?: number;
  grind?: "off" | "simple" | "full";
  auto_merge?: "off" | CoordinatorGate;
  push_queue?: "off" | "on" | "rr";
  refine?: boolean;
  destination?: string;
  /** Replaces the whole note; empty clears it. */
  note?: string;
  parent_engine?: string;
  implement_engine?: string;
  engine_model?: string;
  grind_engine?: string;
  refine_engine?: string;
}

export interface CoordinatorPollStats {
  calls?: number | null;
  last?: number | null;
  last_ok?: number | null;
  result?: string | null;
  every?: number | null;
}

export interface CoordinatorQueueEntry {
  number: string;
  verdict: string;
  title: string;
  tag: string;
  repo?: string | null;
}

export interface CoordinatorPrInfo {
  state?: string | null;
  merged?: boolean | null;
  mergeable?: string | null;
  review?: string | null;
  checks?: string | null;
  head?: string | null;
  reviews?: number | null;
  activity?: number | null;
}

export type CoordinatorSection =
  | "needs_you"
  | "working"
  | "grinding"
  | "held"
  | "merge"
  | "no_pane"
  | "done"
  | "stopped";

export interface CoordinatorIssue {
  number: string;
  tag: string;
  repo?: string | null;
  title?: string | null;
  status?: string | null;
  state?: string | null;
  section: CoordinatorSection;
  stage: number;
  needs_you: boolean;
  /** Set when jev, not a status file, promoted the issue to needs_you. */
  needs_you_reason?: string | null;
  jev_waiting?: number | null;
  holds_slot: boolean;
  pr?: number | null;
  pr_info?: CoordinatorPrInfo | null;
  gate?: string | null;
  gate_met?: boolean | null;
  session_id?: string | null;
  window_id?: string | null;
  last_message?: string | null;
  turns?: number | null;
  started?: number | null;
  ended?: number | null;
  held_since?: number | null;
  hold_left_secs?: number | null;
  waiting_since?: number | null;
  state_age_secs?: number | null;
  grind_ok?: string | null;
  grind_retries?: number | null;
  grind_left?: number | null;
  merge_anyway: boolean;
  no_automerge: boolean;
  merge_failed?: string | null;
  merged_by_coordinator?: string | null;
  grind?: {
    state?: string | null;
    started?: number | null;
    attempts?: number | null;
    session_id?: string | null;
    last_message?: string | null;
    exit_code?: string | null;
    engine?: string | null;
  } | null;
  /** Agent of the implement pane. */
  engine?: string | null;
  /** The session asked the owner something; the answer endpoint can reply. */
  asks_owner?: boolean;
  /** Its pane is stopped by its agent's usage limit or login. */
  agent_blocked?: boolean;
}

export interface CoordinatorEvent {
  time: string;
  kind: string;
  issue?: string | null;
  message: string;
  tag: string;
}

export interface CoordinatorPushQueue {
  owner_issue?: string | null;
  owner_other_run?: string | null;
  owner_since?: number | null;
  waiting: [string, number][];
  recent: [number, string, string][];
}

export interface PtySessionInfo {
  id: string;
  backend: "hc" | "local";
  cwd: string;
  command: string;
  name?: string | null;
  state: string;
  status?: string | null;
  where_label?: string | null;
  parent?: string | null;
  turn?: number | null;
  managed_by_workbench: boolean;
  created_at: string;
  run_id?: string | null;
  role?: "coordinator" | "proxy" | null;
}

export interface SlackTemplateTimeWindow {
  start: string;
  end: string;
}

export interface SlackTemplateRules {
  time_windows?: SlackTemplateTimeWindow[];
  days_of_week?: string[];
  max_per_day?: number | null;
  requires_template_ids?: string[];
  hide_after_template_ids?: string[];
  follow_up_template_id?: string | null;
  follow_up_only?: boolean;
}

export type SlackTemplateSuggestionState = "follow_up" | "suggested" | "hidden";

export interface SlackTemplateSuggestion {
  state: SlackTemplateSuggestionState;
  visible: boolean;
  reason?: string | null;
  sends_today: number;
  triggered_by_id?: string | null;
  triggered_by_name?: string | null;
  triggered_at?: string | null;
}

export interface SlackTemplate {
  id: string;
  name: string;
  category: string;
  recipient_id: string;
  recipient_label: string;
  body_template: string;
  ai_skill_id?: string | null;
  sort_order: number;
  updated_at: string;
  rules?: SlackTemplateRules | null;
  suggestion?: SlackTemplateSuggestion;
}

export interface MailTemplate {
  id: string;
  name: string;
  category: string;
  /** Default sending account name. */
  account: string | null;
  /** Comma-separated; may contain {{vars}}. */
  to_addrs: string;
  cc_addrs: string;
  bcc_addrs: string;
  subject: string;
  body_template: string;
  sort_order: number;
  updated_at: string;
}

export interface MailTemplateInput {
  name: string;
  category: string;
  account: string | null;
  to_addrs: string;
  cc_addrs: string;
  bcc_addrs: string;
  subject: string;
  body_template: string;
  sort_order?: number;
}

export interface MailAccount {
  id?: string;
  name: string;
  type?: string;
  enabled?: boolean;
  emails?: string[];
  default?: boolean;
}

export type MailSecurity = "tls" | "starttls" | "none";

export interface MailServer {
  host: string;
  port: number;
  security: MailSecurity;
}

/** A mail account as Settings saves it (Himalaya's config file on the hub). */
export interface MailAccountInput {
  email: string;
  display_name: string;
  default: boolean;
  login: string;
  auth: string;
  /** Shell command the hub runs to print the password; the password itself is never stored. */
  password_command: string;
  imap: MailServer;
  smtp: MailServer;
  /** Overrides for the mailboxes the server announces; empty = the server's own. */
  mailboxes: { sent: string; drafts: string; trash: string; archive: string };
  save_copy: boolean;
}

export interface MailAccountConfig extends Omit<MailAccountInput, "imap" | "smtp"> {
  name: string;
  /** The file holds a password in the clear, which saving replaces with the command. */
  raw_password: boolean;
  imap: MailServer | null;
  smtp: MailServer | null;
}

export interface MailConfig {
  /** Installed Himalaya version, null when it is missing. */
  version: string | null;
  problem: string | null;
  config_path: string;
  accounts: MailAccountConfig[];
}

export interface MailCheck {
  account: string;
  ok: boolean;
  backends: { backend: string; ok: boolean; error: string | null }[];
}

export interface MailAccountsResp {
  accounts: MailAccount[];
  /** false when mail cannot be used yet (Himalaya missing, no account); `reason` says why. */
  available?: boolean;
  reason?: string | null;
}

export interface MailSendLog {
  id: string;
  request_id?: string | null;
  template_id?: string | null;
  account?: string | null;
  to_addrs: string;
  cc_addrs: string;
  bcc_addrs: string;
  subject: string;
  status: "sent" | "drafted" | "failed";
  error?: string | null;
  created_at: string;
}

export interface SendMailRequest {
  request_id: string;
  template_id?: string | null;
  account?: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  mode: "send" | "draft";
}

export interface SlackSearchResult {
  id: string;
  label: string;
  kind: "channel" | "person" | "group";
  extra?: string | null;
}

export interface SlackDirectory {
  items: SlackSearchResult[];
  updated_at?: string | null;
  /** a background refresh is running; refetch shortly for fresh data */
  refreshing: boolean;
}

export interface SlackSendLog {
  id: string;
  request_id?: string | null;
  template_id?: string | null;
  recipient_id: string;
  recipient_label: string;
  body: string;
  permalink?: string | null;
  status: string;
  error_text?: string | null;
  sent_at: string;
  channel_id?: string | null;
  ts?: string | null;
  thread_ts?: string | null;
  edited_at?: string | null;
  deleted_at?: string | null;
}

/** A one-off "send later" message that Workbench posts at `post_at`. */
export interface SlackScheduledSend {
  id: string;
  recipient_id: string;
  recipient_label: string;
  body: string;
  thread_ts?: string | null;
  post_at: string;
  status: "pending" | "sending" | "sent" | "failed" | "cancelled" | "missed";
  send_log_id?: string | null;
  error_text?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SlackReaction {
  name: string;
  count: number;
}

export interface SlackMessage {
  ts: string;
  thread_ts?: string | null;
  user?: string | null;
  user_name?: string | null;
  text: string;
  reply_count: number;
  reactions: SlackReaction[];
  is_bot: boolean;
  files: SlackFile[];
}

export interface SlackFile {
  id: string;
  name: string;
  kind: "audio" | "video" | "other";
}

export interface SlackTranscript {
  id: string;
  name: string;
  text: string;
}

/** A message-search hit (`/api/slack/search/messages`). */
export interface SlackMessageHit {
  channel_id: string;
  channel_name: string;
  ts: string;
  user: string;
  text: string;
  permalink?: string | null;
}

/** A message on the Slack Later list (to-do). Times are Unix seconds. */
export interface SlackSavedItem {
  channel_id: string;
  channel_name: string;
  ts: string;
  text: string;
  date_saved: number;
  date_due?: number | null;
}

export interface SlackConversation {
  channel_id: string;
  has_more: boolean;
  messages: SlackMessage[];
}

export interface DiffLine {
  kind: "context" | "add" | "del" | "hunk";
  old_line?: number | null;
  new_line?: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  old_path: string;
  new_path: string;
  status: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface PrDetailResponse {
  detail: {
    number: number;
    title: string;
    body?: string;
    state: string;
    isDraft: boolean;
    headRefName: string;
    baseRefName: string;
    headRefOid?: string;
    reviewDecision?: string | null;
    url: string;
    updatedAt: string;
    createdAt?: string;
    mergedAt?: string | null;
    closedAt?: string | null;
    author?: { login?: string };
    statusCheckRollup?: PrCheck[];
    reviews?: { id?: string; author?: { login?: string }; state?: string; body?: string; submittedAt?: string }[];
    comments?: { id?: string; author?: { login?: string }; body?: string; createdAt?: string; url?: string }[];
    /** MERGEABLE | CONFLICTING | UNKNOWN */
    mergeable?: string;
    /** CLEAN | BLOCKED | BEHIND | DIRTY | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN */
    mergeStateStatus?: string;
    additions?: number;
    deletions?: number;
    labels?: { name?: string; color?: string }[];
    reviewRequests?: { login?: string; name?: string; slug?: string }[];
    closingIssuesReferences?: { number: number; url?: string; repository?: { name?: string; owner?: { login?: string } } }[];
    commits?: { oid?: string; messageHeadline?: string }[];
    isCrossRepository?: boolean;
  };
  diff_files: DiffFile[];
  inline_comments: {
    id: number;
    path: string;
    line?: number;
    original_line?: number;
    side?: "LEFT" | "RIGHT" | string | null;
    body: string;
    user?: { login?: string };
    created_at?: string;
  }[];
  github_repo: string;
}

export interface NoteEntry {
  path: string;
  rel_path: string;
  name: string;
  folder: string;
  modified_at: string;
  size_bytes: number;
  meeting_date?: string | null;
  meeting_time?: string | null;
  meeting_title?: string | null;
  /** Content search: the best snippet. Otherwise the first lines. */
  preview: string;
  /** Frontmatter `title` (#4), when the note has one. */
  title?: string | null;
}

export interface NoteVariant {
  label: string;
  path: string;
  branch?: string | null;
  source_kind: "working_tree" | "worktree" | "git_ref";
  writable: boolean;
}

export interface ResolvedNote {
  path: string;
  display_path: string;
  name: string;
  content: string;
  branch?: string | null;
  source_kind: "working_tree" | "worktree" | "git_ref";
  writable: boolean;
  repo_root?: string | null;
  variants: NoteVariant[];
}

export interface OpenMarkdownTarget {
  path: string;
  repoPath?: string;
  branch?: string;
  runId?: string;
  runTitle?: string;
  nonce: number;
}

export interface DocCommentRecord {
  id: string;
  file_path: string;
  anchor_quote: string;
  anchor_prefix?: string | null;
  anchor_suffix?: string | null;
  start_line?: number | null;
  end_line?: number | null;
  body: string;
  status: "open" | "sent" | "resolved";
  dispatched_run_id?: string | null;
  created_at: string;
}

export interface TskStep {
  id?: string;
  short_id: string;
  text: string;
  done: boolean;
}

/** tsk timestamps are [seconds, nanos]. */
export type TskTime = [number, number];

export interface TskReply {
  at: TskTime;
  by: string;
  text: string;
}

export interface TskBlock {
  why?: string | null;
  needs?: string | null;
  options?: string[];
  /** "you", "task:<n>", "agent:<name>", "other:<text>" (or bare values on older boards). */
  on?: string | null;
  by?: string | null;
  at?: TskTime;
  replies?: TskReply[];
  answered?: boolean;
}

export interface TskCheck {
  text: string;
  state: "open" | "passed" | "failed";
}

export interface TskReview {
  done?: string | null;
  checks?: TskCheck[];
  next?: string | null;
  on?: string | null;
  by?: string | null;
  at?: TskTime;
  round?: number;
  feedback?: TskReply[];
  answered?: boolean;
}

export interface TskActivity {
  at: TskTime;
  by: string;
  kind: string;
  detail?: Record<string, unknown> | null;
}

export type TskStatus = "open" | "ready" | "started" | "blocked" | "review" | "done";

/** A timed reminder on a tsk task (Workbench-owned; tsk only stores a due day). */
export interface TskReminder {
  id: string;
  task_id: string;
  task_number: number | null;
  task_title: string;
  project: string | null;
  /** RFC 3339 UTC. */
  remind_at: string;
  note: string;
  created_at: string;
  /** done = dismissed in the Needs Attention inbox. */
  state: "scheduled" | "due" | "snoozed" | "done";
  snoozed_until: string | null;
}

export interface TskTask {
  id: string;
  number: number;
  title: string;
  notes?: string | null;
  status: TskStatus;
  project?: string | null;
  thread?: string | null;
  assignee?: string | null;
  assignee_kind?: string | null;
  base?: string | null;
  due?: string | null;
  after?: { task: number; done: boolean }[];
  before?: number[];
  steps?: TskStep[];
  steps_done?: number;
  steps_total?: number;
  block?: TskBlock | null;
  review?: TskReview | null;
  dispatch?: { host?: string | null; session?: string | null; [k: string]: unknown } | null;
  activity?: TskActivity[];
}

export interface VibexpStatus {
  authenticated: boolean;
  id?: string | null;
  name?: string | null;
  email?: string | null;
  raw: string;
}

export interface VibexpList<T = Record<string, unknown>> {
  items: T[];
  page: number;
  total_pages: number;
  total_count?: number | null;
}

export interface VibexpScope {
  team_id: string | null;
  project_id: string | null;
  cached?: boolean;
  reason?: "no-github-repo" | "no-match";
  github_repo?: string | null;
}

export type VibexpKind = "memory" | "artifact" | "blueprint" | "prompt" | "feed";

export interface MakeSource {
  id: string;
  name: string;
  dir: string;
  is_workbench: boolean;
}

export interface MakeTarget {
  name: string;
  description?: string | null;
}

export type MakeJobStatus = "running" | "succeeded" | "failed" | "cancelled" | "lost";

export interface MakeJob {
  id: string;
  source: string;
  source_name: string;
  dir: string;
  target: string;
  pid: number;
  started_at: string;
  status: MakeJobStatus;
  exit_code?: number | null;
  finished_at?: string | null;
  output?: string;
  output_truncated?: boolean;
}

export type CoordinatorTerminal = "auto" | "herdr" | "rex" | "iterm" | "tmux" | "wezterm";

export interface CreateCoordinatorRequest {
  project_id: string;
  source: string;
  destination?: string;
  max?: number;
  grind?: boolean;
  grind_mode?: "simple" | "full";
  auto_merge?: boolean;
  merge_gate?: "approval" | "grind" | "both" | "either" | "none";
  require_up_to_date?: boolean;
  push_queue?: boolean;
  round_robin?: boolean;
  dry_run?: boolean;
  start?: boolean;
  terminal?: CoordinatorTerminal;
  attach_proxy?: boolean;
  refine?: boolean;
  /** Agent of the coordinator session; the other roles follow it unless they name their own. */
  parent_engine?: string;
  grind_engine?: string;
  refine_engine?: string;
  /** Agent for implement panes (an id from the defaults' `engines`); omitted: the coordinator's. */
  engine?: string;
  /** Model id for that agent; omitted: its default. */
  engine_model?: string;
}

export interface CreateCoordinatorResponse {
  status: "created" | "dry_run" | "no_destination";
  output: string;
  run_path?: string | null;
  last_destination?: string | null;
  started_pid?: number | null;
  start_error?: string | null;
  terminal?: string | null;
  coordinator_session_run_id?: string | null;
  coordinator_session_error?: string | null;
  proxy_id?: string | null;
  proxy_error?: string | null;
}

/** A product's repo map and PRDs, for the Flows page. */
export interface FlowContext {
  map: { name: string; role?: string | null; repo?: string | null; rel_path: string; abs_path: string; exists: boolean }[];
  monorepo: boolean;
  prds: { path: string; module?: string | null; title?: string | null; status?: string | null; slug?: string | null; modified: number }[];
  modules: string[];
}

export type Confirmation = {
  token: string;
  tool: string;
  args: unknown;
  summary: string;
  client: string;
  chat_id: string | null;
  status: "pending" | "approved" | "denied" | "expired" | "executed";
  created_at: string;
  expires_at: string;
  /** jev risk 0 (harmless) to 4 (production/payments/all tenants); null until scored or when jev is off. */
  risk_level?: number | null;
  risk_confidence?: number | null;
};

export type McpCall = {
  id: string;
  client: string;
  chat_id: string | null;
  tool: string;
  args: unknown;
  tier: "read" | "local" | "outward";
  confirmed: boolean;
  status: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
};

export type FrontdoorEngine = "hermes" | "claude";
export type FrontdoorModel = "auto" | "haiku" | "sonnet" | "opus";

/** One `@` menu suggestion: a path relative to the run's (or project's) folder. */
export interface MentionFile {
  path: string;
  kind: "file" | "dir";
}

export interface FrontdoorAttachment {
  id: string;
  name?: string | null;
  path: string;
  url: string;
}

export type HermesModelTier = "fast" | "balanced" | "strong";

export interface HermesModelStats {
  sample_count: number;
  avg_ttft_ms?: number | null;
  avg_tps?: number | null;
  success_rate?: number | null;
  stall_count: number;
  error_count: number;
  consecutive_failures: number;
  cooldown_until?: string | null;
  in_cooldown: boolean;
  last_used_at?: string | null;
}

export interface HermesChainEntry {
  provider: string;
  hermes_provider: string;
  model: string;
  tier?: HermesModelTier;
  is_paid?: boolean;
  /** Token Harbor Pass-covered model (billed to the plan allowance, never the wallet). */
  covered?: boolean;
  price_in_per_m?: number | null;
  price_out_per_m?: number | null;
  base_url?: string | null;
  context_length?: number | null;
  stats?: HermesModelStats | null;
}

export interface HermesProviderKeyStatus {
  provider: string;
  label: string;
  configured: boolean;
  source: "config" | "env" | "none" | string;
  masked: string;
}

export interface HermesTokenHarborStatus {
  configured: boolean;
  plan_name: string | null;
  plan_used_pct: number | null;
  plan_exhausted: boolean;
  /** Free (`:free`) allowance, separate from the Pass. */
  free_used_pct: number | null;
  free_exhausted: boolean;
  free_disabled: boolean;
  reset_at: string | null;
  free_cooldown_until: string | null;
  pass_cooldown_until: string | null;
}

export interface HermesStatus {
  installed: boolean;
  bin_path: string | null;
  configured_bin_override: string | null;
  version: string | null;
  running: boolean;
  /** Workbench tools the running Hermes process loaded; null when idle or not connected. */
  mcp_tools: number | null;
  /** Why Hermes has no Workbench tools, from the last turn that needed them. */
  mcp_error: string | null;
  port: number;
  last_sync_at: string | null;
  last_sync_error: string | null;
  primary: HermesChainEntry | null;
  fallbacks: HermesChainEntry[];
  providers: HermesProviderKeyStatus[];
  paid_enabled: boolean;
  monthly_spend_usd: number;
  monthly_budget_usd: number;
  daily_spend_usd: number;
  daily_budget_usd: number;
  tokenharbor: HermesTokenHarborStatus;
  tokenharbor_enabled: boolean;
  allow_gemini_pro: boolean;
  custom: HermesCustomStatus;
}

export interface HermesCustomStatus {
  enabled: boolean;
  active: boolean;
  base_url: string | null;
  model: string | null;
  key_configured: boolean;
  warning: string | null;
}

export interface HermesCustomUpdate {
  enabled?: boolean;
  base_url?: string;
  model?: string;
  api_key?: string;
}

export interface HermesConfigUpdate {
  monthly_budget_usd?: number;
  daily_budget_usd?: number;
  paid_enabled?: boolean;
  tokenharbor_enabled?: boolean;
  allow_gemini_pro?: boolean;
}

export interface HermesMemory {
  memory_md: string;
  user_md: string;
  soul_md: string;
  memory_path: string;
  user_path: string;
  soul_path: string;
}

export interface HermesSkillEntry {
  name: string;
  category: string;
  description: string;
  path: string;
}

export interface IssueReadiness {
  /** Fractional level 0-3. */
  score: number;
  /** Rounded level: 0 title only, 1 needs scope, 2 ready, 3 fully refined. */
  level: 0 | 1 | 2 | 3;
  label: string;
  confidence: number;
}

export interface MakeDiagnosis {
  kind: string;
  confidence: number;
  /** rerun | fix | check_environment */
  action: "rerun" | "fix" | "check_environment";
  suggestion: string;
}

export interface MeetingInsights {
  project: { id: string; name: string; confidence: number } | null;
  has_action_items: boolean | null;
  action_items_confidence: number | null;
}

export interface TskSuggestion {
  project: string | null;
  project_confidence: number | null;
  thread: string | null;
  thread_confidence: number | null;
}


export interface PrPriority {
  /** 0 can wait .. 3 urgent */
  level: number;
  label: string;
  confidence: number;
}

export type CommentKindName = "blocking" | "question" | "suggestion" | "nit" | "praise" | "other";

export interface CommentKind {
  kind: CommentKindName | string;
  confidence: number;
}

export interface SlackPrecheckFlag {
  id: string;
  label: string;
  p: number;
}

export interface SlackPrecheckResult {
  available: boolean;
  flags: SlackPrecheckFlag[];
}

export type QuickNoteColor = "none" | "indigo" | "amber" | "emerald" | "rose";
export type QuickNoteView = "all" | "pinned" | "archived" | "trash";

export interface QuickNoteContext {
  page?: string;
  project_id?: string;
  project_name?: string;
  pr_number?: number;
  run_id?: string;
  task_id?: string;
  label?: string;
  link?: string;
}

export interface QuickNotePromotion {
  kind: "task" | "obsidian" | string;
  target_id?: string | null;
  label: string;
  link?: string | null;
  path?: string | null;
  promoted_at: string;
}

export interface QuickNote {
  id: string;
  title: string;
  body: string;
  tags: string[];
  manual_tags: string[];
  color: QuickNoteColor;
  pinned: boolean;
  archived: boolean;
  trashed_at?: string | null;
  context?: QuickNoteContext | null;
  promotions: QuickNotePromotion[];
  created_at: string;
  updated_at: string;
}

export interface QuickNotesMeta {
  counts: {
    all: number;
    pinned: number;
    archived: number;
    trash: number;
  };
  tags: { tag: string; count: number }[];
}

export interface ExportObsidianResult {
  note: QuickNote;
  file_path: string;
  relative_path: string;
  copied_assets: number;
}

export interface UploadedQuickNoteAsset {
  id: string;
  url: string;
  filename: string;
  content_type: string;
  size_bytes: number;
}

export interface ConnectionRoute {
  kind: "lan" | "tailscale_domain" | "tailscale_ip" | string;
  label: string;
  url: string;
}

export interface ConnectionInfo {
  v: number;
  name: string;
  port: number;
  local_only: boolean;
  auth_required: boolean;
  token?: string;
  routes: ConnectionRoute[];
}

export interface ProjectCleanupConfig {
  allow_library_cleanup: boolean;
  clean_node: boolean;
  clean_flutter: boolean;
  clean_rust: boolean;
  clean_gradle: boolean;
  clean_php: boolean;
  clean_python: boolean;
}

export interface ReleaseReadiness {
  head_branch: string;
  base_branch: string;
  ahead: number;
  behind: number;
}

export interface RepoSummaryInfo {
  name: string;
  role?: string | null;
  github_repo?: string | null;
  path: string;
  exists: boolean;
  is_docs_repo: boolean;
  git?: GitStatusInfo | null;
  branches: string[];
  release_readiness?: ReleaseReadiness | null;
}

export interface ProjectSummaryResponse {
  project_id: string;
  repos: RepoSummaryInfo[];
  coordinators: CoordinatorRunSummary[];
  active_runs: RunRecord[];
  active_pty_sessions: PtySessionInfo[];
  cleanup_config: ProjectCleanupConfig;
  /** Recent branch-sync outcomes and epic-closing runs (since the daemon started). */
  maintenance?: MaintenanceStatus;
}

export type BranchSyncOutcomeKind = "synced" | "pushed" | "up_to_date" | "conflict" | "skipped" | "failed";

export interface BranchSyncOutcome {
  repo_path: string;
  branch: string;
  outcome: BranchSyncOutcomeKind | string;
  message: string;
  run_id?: string | null;
  at: string;
}

export interface EpicCloseRun {
  github_repo: string;
  number: number;
  run_id: string;
  at: string;
}

export interface MaintenanceStatus {
  branches: BranchSyncOutcome[];
  epic_runs: EpicCloseRun[];
}

export interface BranchSyncCandidate {
  repo_path: string;
  repo_name: string;
  github_repo?: string | null;
  branch: string;
  base: string;
  base_ref: string;
  ahead: number;
  behind: number;
  has_local: boolean;
  pushed: boolean;
  strategy: "merge" | "rebase" | string;
  worktree_path?: string | null;
  dirty_count: number;
  pr_number?: number | null;
  pr_conflicting: boolean;
  /** null when it can be synced. */
  skip_reason?: "dirty" | "main_checkout" | "busy" | "up_to_date" | string | null;
  last_outcome?: BranchSyncOutcome | null;
}

export interface StagingSyncInfo {
  repo_path: string;
  repo_name: string;
  github_repo?: string | null;
  head_branch: string;
  base_branch: string;
  behind: number;
  open_pr?: number | null;
  open_pr_url?: string | null;
}

export interface MaintenancePreview {
  project_id: string;
  branches: BranchSyncCandidate[];
  staging: StagingSyncInfo[];
  completed_epics: ProjectEpicSummary[];
  epic_runs: EpicCloseRun[];
  errors: string[];
}

export interface BackmergeResult {
  created: boolean;
  pr_number?: number | null;
  url: string;
}

export interface ProjectEpicSummary {
  number: number;
  title: string;
  url: string;
  github_repo: string;
  updated_at: string;
  labels: string[];
  total_children: number;
  completed_children: number;
  open_children: number;
  child_numbers: number[];
  source: "sub_issues" | "prd_label" | string;
}

export interface ProjectGitActionResult {
  ok: boolean;
  action: string;
  repo_path: string;
  output: string;
  git?: GitStatusInfo | null;
  branches: string[];
  release_readiness?: ReleaseReadiness | null;
}

export interface CleanupWorktreeCandidate {
  repo_path: string;
  repo_name: string;
  worktree_path: string;
  branch?: string | null;
  reason: "git_merged" | "pr_merged" | string;
  pr_number?: number | null;
  dirty_count: number;
  coordinator_active: boolean;
  safe_to_remove: boolean;
  size_bytes: number;
}

export interface CleanupIssueCandidate {
  github_repo: string;
  issue_number: number;
  issue_title: string;
  pr_number: number;
  pr_title: string;
  pr_base_branch: string;
  pr_merged_at: string;
}

export interface CleanupCacheCandidate {
  id: string;
  repo_path: string;
  repo_name: string;
  ecosystem: "node" | "flutter" | "rust" | "gradle" | "php" | "python" | string;
  label: string;
  paths: string[];
  use_flutter_clean: boolean;
  size_bytes: number;
  allowed_by_config: boolean;
}

export interface CleanupPreviewResponse {
  project_id: string;
  config: ProjectCleanupConfig;
  worktrees: CleanupWorktreeCandidate[];
  issues: CleanupIssueCandidate[];
  caches: CleanupCacheCandidate[];
  total_reclaimable_bytes: number;
}

export interface CleanupRunReq {
  worktrees: {
    repo_path: string;
    worktree_path: string;
    branch?: string | null;
    force?: boolean;
  }[];
  issues: {
    github_repo: string;
    issue_number: number;
    pr_number?: number | null;
  }[];
  cache_ids: string[];
}

export interface CleanupRunResult {
  removed_worktrees: string[];
  closed_issues: string[];
  cleaned_caches: string[];
  reclaimed_bytes: number;
  errors: string[];
}

export type AttentionKind =
  | "run_waiting"
  | "run_failed"
  | "run_unhealthy"
  | "coordinator_stall"
  | "pr_failing_ci"
  | "pr_needs_review"
  | "tsk_blocked"
  | "tsk_reminder"
  | "mcp_confirmation"
  | "hermes_budget"
  | "notification"
  | "slack_sweep"
  | "slack_saved";

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  severity: "urgent" | "warning" | "info";
  notify: boolean;
  title: string;
  subtitle: string;
  timestamp: string;
  project_id?: string | null;
  project_name?: string | null;
  run_id?: string | null;
  pr_number?: number | null;
  pr_url?: string | null;
  task_id?: string | null;
  /** MCP confirmation token (`mcp_confirmation` only). */
  token?: string | null;
  /** Front-door chat that raised it (`notification` only). */
  chat_id?: string | null;
  snoozed_until?: string | null;
  dismissed: boolean;
}

export interface AttentionSnapshot {
  items: AttentionItem[];
  active_count: number;
  passive_count: number;
  total_count: number;
  snoozed_count: number;
  updated_at: string;
}

export type AttentionStreamEvent =
  | { type: "snapshot"; snapshot: AttentionSnapshot }
  | { type: "alert"; item: AttentionItem };

export interface GlobalSearchResult {
  id: string;
  kind: "run" | "quick_note" | "obsidian" | "task" | "pr";
  title: string;
  subtitle: string;
  badge?: string | null;
  run_id?: string | null;
  note_id?: string | null;
  file_path?: string | null;
  task_id?: string | null;
  project_id?: string | null;
  pr_number?: number | null;
}

export interface ScheduledRoutine {
  id: string;
  name: string;
  description: string;
  kind: "skill" | "prompt" | "make" | "slack" | "frontdoor";
  skill_id?: string | null;
  prompt: string;
  slack_template_id?: string | null;
  slack_recipient_id?: string | null;
  slack_recipient_label?: string | null;
  make_source?: string | null;
  make_target?: string | null;
  project_id?: string | null;
  engine: Engine | "hermes";
  model?: string | null;
  effort?: string | null;
  permission_mode: PermissionMode;
  schedule_preset: "daily" | "weekdays" | "weekly" | "monthly" | "cron";
  cron_expr: string;
  enabled: number;
  builtin: number;
  last_run_at?: string | null;
  last_run_id?: string | null;
  last_status?: string | null;
  next_run_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PulseSnapshot {
  scope: "pinned" | "all";
  waiting_runs: {
    id: string;
    title: string;
    project_name?: string | null;
    created_at: string;
  }[];
  prs: {
    project_id: string;
    project_name: string;
    number: number;
    title: string;
    head_ref: string;
    url: string;
    kind: "ready_to_merge" | "failing_ci";
  }[];
  dirty_repos: {
    project_id: string;
    project_name: string;
    branch: string;
    dirty_count: number;
    ahead: number;
    behind: number;
  }[];
  blocked_tasks: {
    id: string;
    title: string;
    project?: string | null;
    reason: string;
  }[];
  updated_at: string;
}

/** `GET /api/notes/tree?envelope=true` (#4, D1). `mode` is `keyword` when content search fell back to full text. */
export interface NotesTreeEnvelope {
  entries: NoteEntry[];
  folders: string[];
  mode: "files" | "semantic" | "keyword";
}

// ---------- Git panel (`/api/projects/{id}/git/*`) ----------

export interface GitFileChange {
  path: string;
  orig_path: string | null;
  /** Staged status letter, "." for none; "?" untracked. */
  index: string;
  /** Work-tree status letter, "." for none. */
  worktree: string;
  conflicted: boolean;
  untracked: boolean;
}

export interface GitBranchInfo {
  name: string;
  is_remote: boolean;
  is_current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  sha: string;
  date: string;
  author: string;
  subject: string;
  merged: boolean;
  worktree_path: string | null;
}

export interface GitStashEntry {
  index: number;
  name: string;
  date: string;
  message: string;
}

export interface GitCommitInfo {
  sha: string;
  short: string;
  author: string;
  date: string;
  refs: string;
  subject: string;
}

export interface GitOverview {
  repo_path: string;
  branch: string | null;
  head: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null;
  default_branch: string | null;
  remotes: string[];
  files: GitFileChange[];
  branches: GitBranchInfo[];
  stashes: GitStashEntry[];
  commits: GitCommitInfo[];
  worktrees: GitStatusInfo["worktrees"];
  busy: boolean;
}

export type GitOpName =
  | "fetch"
  | "pull"
  | "push"
  | "checkout"
  | "create_branch"
  | "delete_branch"
  | "delete_remote_branch"
  | "merge"
  | "rebase"
  | "abort"
  | "continue"
  | "stage"
  | "stage_all"
  | "unstage"
  | "unstage_all"
  | "discard"
  | "commit"
  | "stash"
  | "stash_pop"
  | "stash_apply"
  | "stash_drop"
  | "prune_worktrees";

export interface GitOpRequest {
  op: GitOpName;
  repo_path?: string;
  branch?: string;
  from?: string;
  paths?: string[];
  message?: string;
  index?: number;
  force?: boolean;
  checkout?: boolean;
  mode?: string;
  amend?: boolean;
  include_untracked?: boolean;
}

export interface GitOpResult {
  ok: boolean;
  op: GitOpName;
  output: string;
  overview: GitOverview | null;
}

export interface GitDiffResult {
  diff: string;
  truncated: boolean;
}

/** One Slack conversation the Slack Sweep reported as needing the user. */
export interface SlackSweepItem {
  id: string;
  /** Attention key (`sweep:<id>`): done/snooze go through the attention routes. */
  key: string;
  /** urgent = Emergencies, action = Suggested actions. */
  severity: "urgent" | "action";
  channel_id: string;
  channel_label: string;
  thread_ts: string | null;
  message_ts: string;
  /** RFC 3339 time of message_ts. */
  message_at: string | null;
  author_name: string;
  summary: string;
  why: string;
  excerpt: string;
  deadline: string;
  suggested_action: string;
  draft_reply: string;
  permalink: string | null;
  /** Front-door chat that last reported it. */
  chat_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface SlackSweepStatus {
  schedule_id: string;
  exists: boolean;
  enabled: boolean;
  last_run_at: string | null;
  last_chat_id: string | null;
  last_run_status: string | null;
  next_run_at: string | null;
}

export interface SlackSweepResp {
  items: SlackSweepItem[];
  snoozed_count: number;
  status: SlackSweepStatus;
}
