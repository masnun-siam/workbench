use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: String, // "repo" | "product_docs"
    pub github_repo: Option<String>,
    pub parent_product_id: Option<String>,
    pub repos_json: Option<String>,
    pub discovered_auto: i64,
    pub pinned: i64,
    pub created_at: String,
    #[sqlx(default)]
    pub vibexp_team_id: Option<String>,
    #[sqlx(default)]
    pub vibexp_project_id: Option<String>,
    #[sqlx(default)]
    pub cleanup_config_json: Option<String>,
    /// Machine last used to launch a run of this project (hc machine id). None: the hub.
    #[sqlx(default)]
    pub default_host_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct PinnedActionRecord {
    pub id: String,
    pub title: String,
    pub skill_id: String,
    pub engine: String,
    pub project_id: Option<String>,
    pub permission_mode: String,
    pub prompt_template: Option<String>,
    pub default_args: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    /// Raw model id (`<endpoint>/<model>` for opencode). None: the engine's default.
    #[sqlx(default)]
    pub model: Option<String>,
    /// Reasoning effort chosen for this action. None: the engine's default.
    #[sqlx(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct DispatchBatchRecord {
    pub id: String,
    pub project_id: Option<String>,
    pub skill_id: String,
    pub engine: String,
    pub permission_mode: String,
    pub max_parallel: i64,
    pub status: String,
    pub created_at: String,
    #[sqlx(default)]
    pub model: Option<String>,
    #[sqlx(default)]
    pub effort: Option<String>,
}

/// Serialized through the `Serialize` impl below, which adds `host_name` / `host_state`.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
#[serde(remote = "Self")]
pub struct RunRecord {
    pub id: String,
    pub project_id: Option<String>,
    pub repo_path: String,
    pub skill_id: Option<String>,
    pub title: String,
    pub prompt: String,
    pub engine: String,
    pub mode: String,
    pub permission_mode: String,
    pub status: String,
    pub provider_session_id: Option<String>,
    pub issue_number: Option<i64>,
    pub github_repo: Option<String>,
    pub batch_id: Option<String>,
    pub pending_question_json: Option<String>,
    pub exit_code: Option<i64>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    #[sqlx(default)]
    pub pty_session_id: Option<String>,
    #[sqlx(default)]
    pub transcript_cursor: Option<i64>,
    #[sqlx(default)]
    pub activity: Option<String>,
    #[sqlx(default)]
    pub pr_number: Option<i64>,
    /// jev run-health verdict as JSON `{level,label,confidence,checked_at}` (see run_health.rs).
    #[sqlx(default)]
    pub jev_health: Option<String>,
    /// When the terminal went done/idle (cleared when it works again); see auto_end.rs.
    #[sqlx(default)]
    pub idle_since: Option<String>,
    /// Time of the last jev verdict "not done" for the current idle period.
    #[sqlx(default)]
    pub auto_end_checked_at: Option<String>,
    /// Nudges typed into this idle session since the user last wrote to it; see idle_nudge.rs.
    #[sqlx(default)]
    pub idle_nudges: i64,
    /// Model the caller chose: raw id (`<endpoint>/<model>` for opencode). None: the engine's
    /// default (Settings `engine_defaults` or the CLI's own); reused on resume.
    #[sqlx(default)]
    pub model: Option<String>,
    /// Reasoning effort the caller chose. None: default, resolved at launch like `model`.
    #[sqlx(default)]
    pub effort: Option<String>,
    /// `skill.md` Workbench wrote for an engine with inline skill delivery (audit).
    #[sqlx(default)]
    pub skill_path: Option<String>,
    /// The prompt actually typed into the agent, when it differs from `prompt` (inline skills or spilled handoffs).
    #[sqlx(default)]
    pub sent_prompt: Option<String>,
    /// Source run id when this run was continued from another run with a different engine.
    #[sqlx(default)]
    pub parent_run_id: Option<String>,
    /// 1 when the user pinned this run to keep it in the Active list and skip auto-end/cleanup.
    #[sqlx(default)]
    pub pinned: i64,
    /// hc machine id the run lives on. None: the hub itself (`repo_path` is then a local path,
    /// else a path on that machine).
    #[sqlx(default)]
    pub host_id: Option<String>,
}

impl Serialize for RunRecord {
    /// The record plus `host_name` (null = hub) and `host_state` (`connected` | `offline`,
    /// null = hub), resolved from the in-memory host table.
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::Error;
        let mut v = RunRecord::serialize(self, serde_json::value::Serializer).map_err(S::Error::custom)?;
        let (name, state) = crate::services::hosts::host_view(self.host_id.as_deref());
        if let Value::Object(m) = &mut v {
            m.insert("host_name".into(), name.map(Value::String).unwrap_or(Value::Null));
            m.insert("host_state".into(), state.map(Value::String).unwrap_or(Value::Null));
        }
        v.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for RunRecord {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        RunRecord::deserialize(deserializer)
    }
}

/// A machine the hub can run on (an hc machine). The hub itself is not a row.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct HostRecord {
    pub id: String,
    pub name: String,
    pub enabled: i64,
    pub workspace_roots_json: String,
    pub max_parallel: i64,
    pub default_engine: Option<String>,
    pub home: Option<String>,
    pub os: Option<String>,
    pub health_json: Option<String>,
    pub last_seen_at: Option<String>,
    pub last_scanned_at: Option<String>,
    pub created_at: String,
}

impl HostRecord {
    pub fn workspace_roots(&self) -> Vec<String> {
        serde_json::from_str(&self.workspace_roots_json).unwrap_or_default()
    }
}

/// Where a project lives on a machine (`path` is canonical, on that machine).
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProjectLocation {
    pub project_id: String,
    pub host_id: String,
    pub path: String,
    pub last_scanned_at: String,
}

/// One copy / move of a project's checkout to another machine (`project_transfers`).
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct TransferRecord {
    pub id: String,
    pub project_id: String,
    pub from_host_id: Option<String>,
    pub to_host_id: Option<String>,
    pub source_path: String,
    pub dest_path: String,
    pub mode: String,
    pub status: String,
    pub step: Option<String>,
    pub log: String,
    pub warnings_json: String,
    pub error: Option<String>,
    pub source_head: Option<String>,
    pub source_deletable: i64,
    pub delete_blocker: Option<String>,
    pub source_deleted: i64,
    pub created_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct RunEventRecord {
    pub id: i64,
    pub run_id: String,
    pub seq: i64,
    pub event_type: String,
    pub payload_json: String,
    pub raw_json: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct SlackTemplateRecord {
    pub id: String,
    pub name: String,
    pub category: String,
    pub recipient_id: String,
    pub recipient_label: String,
    pub body_template: String,
    pub ai_skill_id: Option<String>,
    pub sort_order: i64,
    pub updated_at: String,
    #[sqlx(default)]
    #[serde(default)]
    pub rules_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct SlackSendLogRecord {
    pub id: String,
    pub request_id: Option<String>,
    pub template_id: Option<String>,
    pub recipient_id: String,
    pub recipient_label: String,
    pub body: String,
    pub permalink: Option<String>,
    pub status: String,
    pub error_text: Option<String>,
    pub sent_at: String,
    /// Delivered message coordinates (for thread replies / reactions).
    pub channel_id: Option<String>,
    pub ts: Option<String>,
    /// Set when this send was a reply in a thread.
    pub thread_ts: Option<String>,
    /// Set when the message was edited / deleted from Workbench after it was sent.
    #[sqlx(default)]
    #[serde(default)]
    pub edited_at: Option<String>,
    #[sqlx(default)]
    #[serde(default)]
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct DocCommentRecord {
    pub id: String,
    pub file_path: String,
    pub anchor_quote: String,
    pub anchor_prefix: Option<String>,
    pub anchor_suffix: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub body: String,
    pub status: String,
    pub dispatched_run_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbenchSettings {
    pub workspace_roots: Vec<String>,
    pub obsidian_vault_path: String,
    pub meeting_manager_folder: String,
    pub default_engine: String,          // an adapter id: see services/adapters
    pub default_permission_mode: String, // "accept-edits" | "auto" | "plan" | "bypass"
    pub max_parallel: i64,
    /// Make targets the MCP `make_run` tool may start without a confirmation.
    #[serde(default = "default_mcp_make_allowlist")]
    pub mcp_make_allowlist: Vec<String>,
    /// Use the jev CLI for calibrated decisions (needs-you, stuck runs, triage hints...).
    #[serde(default = "default_true")]
    pub jev_enabled: bool,
    /// End interactive sessions that sat done/idle for `auto_end_idle_minutes` when jev judges
    /// their work finished.
    #[serde(default = "default_true")]
    pub auto_end_idle_sessions: bool,
    #[serde(default = "default_auto_end_idle_minutes")]
    pub auto_end_idle_minutes: u32,
    /// Type `idle_nudge_prompt` (Antigravity: `idle_nudge_prompt_agy`) into interactive sessions idle for `idle_nudge_minutes` that are
    /// not finished and not waiting on the user (see idle_nudge.rs).
    #[serde(default = "default_true")]
    pub idle_nudge_enabled: bool,
    #[serde(default = "default_idle_nudge_minutes")]
    pub idle_nudge_minutes: u32,
    #[serde(default = "default_idle_nudge_prompt")]
    pub idle_nudge_prompt: String,
    /// The nudge typed into Antigravity (`agy`) sessions, which lack Claude Code's tools.
    /// Empty falls back to `default_idle_nudge_prompt_agy`.
    #[serde(default = "default_idle_nudge_prompt_agy")]
    pub idle_nudge_prompt_agy: String,
    /// Legacy: moved into `engine_defaults["opencode"].model` on load (see `migrate_legacy`).
    /// Still readable, no longer used or written.
    #[serde(default)]
    pub opencode_default_model: String,
    /// Per-engine default model/effort for runs that pick none, keyed by engine id.
    #[serde(default)]
    pub engine_defaults: BTreeMap<String, EngineDefault>,
    /// Engine ids turned off (Settings > Agents). Disabled agents are hidden from
    /// `/api/agents` and rejected for new launches; existing runs still resume.
    #[serde(default)]
    pub disabled_agents: Vec<String>,
    /// Relative folder inside the Obsidian vault where Quick Notes are exported (default "Inbox").
    #[serde(default = "default_quick_notes_obsidian_inbox")]
    pub quick_notes_obsidian_inbox: String,
    /// Voice dictation settings (provider, model, language, smart formatting, keyterms).
    #[serde(default)]
    pub dictation: DictationSettings,
    /// Vault RAG: index the Obsidian vault for the front door's `notes_search` tool.
    #[serde(default = "default_true")]
    pub vault_rag_enabled: bool,
    /// Marking a Slack Sweep item done also marks its conversation read in Slack.
    #[serde(default = "default_true")]
    pub slack_mark_read_on_done: bool,
    /// Slack workspace (id or name) every slackcli call uses. Empty: slackcli's stored default.
    #[serde(default)]
    pub slack_workspace: String,
    /// Ollama embedding model; changing it re-embeds the whole vault.
    #[serde(default = "default_vault_rag_model")]
    pub vault_rag_model: String,
    #[serde(default = "default_vault_rag_ollama_url")]
    pub vault_rag_ollama_url: String,
    /// Vault-relative folders left out of the index (on top of the built-in skip list).
    #[serde(default)]
    pub vault_rag_exclude: Vec<String>,
    /// Let the Hermes front door (free cloud models) see `notes_search`. Off by default: note
    /// excerpts would leave the machine.
    #[serde(default)]
    pub vault_rag_hermes: bool,
    /// Let the Hermes front door (free cloud models) use the email tools (`mail_read`,
    /// `mail_organise`, `mail_send`). Off by default: message contents would leave the machine.
    #[serde(default)]
    pub mail_hermes: bool,
}

/// Default model/effort of one engine (Settings). Empty/absent = the CLI's own default.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineDefault {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

impl WorkbenchSettings {
    /// Copies the legacy `opencode_default_model` into `engine_defaults` when the latter has no
    /// opencode model yet.
    pub fn migrate_legacy(&mut self) {
        let legacy = self.opencode_default_model.trim().to_string();
        if legacy.is_empty() {
            return;
        }
        let entry = self.engine_defaults.entry("opencode".to_string()).or_default();
        if entry.model.as_deref().map(str::trim).unwrap_or("").is_empty() {
            entry.model = Some(legacy);
        }
    }

    /// Default model for `engine` (trimmed, non-empty).
    pub fn default_model(&self, engine: &str) -> Option<&str> {
        self.engine_defaults.get(engine)?.model.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    /// Default effort for `engine` (trimmed, non-empty).
    pub fn default_effort(&self, engine: &str) -> Option<&str> {
        self.engine_defaults.get(engine)?.effort.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    /// True when `engine` is not in `disabled_agents`.
    pub fn agent_enabled(&self, engine: &str) -> bool {
        !self.disabled_agents.iter().any(|d| d == engine)
    }
}

pub fn default_vault_rag_model() -> String {
    "embeddinggemma".to_string()
}

pub fn default_vault_rag_ollama_url() -> String {
    "http://127.0.0.1:11434".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DictationSettings {
    /// Active dictation provider: "deepgram" | "openai_compatible" | "local"
    #[serde(default = "default_dictation_provider")]
    pub provider: String,
    /// Dictation mode: "streaming" (live WebSocket) | "batch" (single request after stop).
    /// Providers that do not support streaming always run in effective batch mode.
    #[serde(default = "default_dictation_mode")]
    pub mode: String,
    /// Model identifier (e.g. "nova-3" for Deepgram, "gpt-4o-transcribe" / "whisper-1" for OpenAI-compatible).
    #[serde(default = "default_dictation_model")]
    pub model: String,
    /// Optional custom base URL (e.g. "https://api.openai.com/v1", "https://api.groq.com/openai/v1", "http://127.0.0.1:8080/v1").
    #[serde(default)]
    pub base_url: String,
    /// Language code ("en", "multi", or ISO-639-1 like "bn", "es").
    #[serde(default = "default_dictation_language")]
    pub language: String,
    /// Enable smart formatting (punctuation, capitalization, numbers).
    #[serde(default = "default_true")]
    pub smart_format: bool,
    /// Optional domain-specific keyterms / vocabulary hints.
    #[serde(default)]
    pub keyterms: Vec<String>,
    /// Local provider only: how long to keep the speech model in memory after the last dictation.
    /// `0` unloads immediately, a positive value is seconds, `-1` or `null` never unloads.
    #[serde(default = "default_local_unload_timeout_secs")]
    pub local_unload_timeout_secs: Option<i64>,
    /// Local provider only: id of the model to run (see `local_stt::model::LOCAL_MODELS`).
    /// Empty means the default, Parakeet.
    #[serde(default)]
    pub local_model: String,
}

pub fn default_local_unload_timeout_secs() -> Option<i64> {
    Some(0)
}

pub fn default_dictation_provider() -> String {
    "deepgram".to_string()
}

pub fn default_dictation_mode() -> String {
    "streaming".to_string()
}

pub fn default_dictation_model() -> String {
    "nova-3".to_string()
}

pub fn default_dictation_language() -> String {
    "en".to_string()
}

impl Default for DictationSettings {
    fn default() -> Self {
        Self {
            provider: default_dictation_provider(),
            mode: default_dictation_mode(),
            model: default_dictation_model(),
            base_url: String::new(),
            language: default_dictation_language(),
            smart_format: true,
            keyterms: Vec::new(),
            local_unload_timeout_secs: default_local_unload_timeout_secs(),
            local_model: String::new(),
        }
    }
}

pub fn default_quick_notes_obsidian_inbox() -> String {
    "Inbox".to_string()
}

pub fn default_idle_nudge_minutes() -> u32 {
    5
}

pub fn default_idle_nudge_prompt() -> String {
    "You have been idle for a while. Do not stop idle: continue the task if work remains; if you are \
     waiting on CI, a merge or a review, start a monitor or background wait that re-checks every 3-5 \
     minutes; if you need a decision, ask with AskUserQuestion; if you are done, end with a very short \
     table with check-mark emojis."
        .to_string()
}

pub fn default_idle_nudge_prompt_agy() -> String {
    "You have been idle for a while. Do not stop idle: continue the task if work remains; if you are \
     waiting on CI, a merge or a review, re-check it now and keep checking every few minutes until it \
     changes; if you need a decision, ask the user directly; if you are done, end with a very short \
     table with check-mark emojis."
        .to_string()
}

pub fn default_auto_end_idle_minutes() -> u32 {
    120
}

pub fn default_true() -> bool {
    true
}

pub fn default_mcp_make_allowlist() -> Vec<String> {
    vec!["build".to_string(), "test".to_string(), "status".to_string()]
}

pub fn detect_obsidian_vault_path() -> String {
    let Some(home) = dirs::home_dir() else {
        return String::new();
    };
    let obs_json = [
        home.join("Library/Application Support/obsidian/obsidian.json"),
        home.join(".config/obsidian/obsidian.json"),
    ]
    .into_iter()
    .find(|p| p.is_file())
    .unwrap_or_default();
    let Ok(raw) = std::fs::read_to_string(obs_json) else {
        return String::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return String::new();
    };
    let Some(vaults) = val.get("vaults").and_then(|v| v.as_object()) else {
        return String::new();
    };

    let mut fallback = String::new();
    for (_id, entry) in vaults {
        let Some(p) = entry.get("path").and_then(|v| v.as_str()) else {
            continue;
        };
        if fallback.is_empty() && std::path::Path::new(p).is_dir() {
            fallback = p.to_string();
        }
        if entry.get("open").and_then(|v| v.as_bool()) == Some(true)
            && std::path::Path::new(p).is_dir()
        {
            return p.to_string();
        }
    }
    fallback
}

pub fn detect_meeting_manager_folder() -> String {
    let Some(home) = dirs::home_dir() else {
        return String::new();
    };
    let cfg_path = home.join(".config/meeting-manager/config.toml");
    let Ok(raw) = std::fs::read_to_string(cfg_path) else {
        return String::new();
    };
    let Ok(val) = toml::from_str::<toml::Value>(&raw) else {
        return String::new();
    };
    let vault_dir = val
        .get("vault_dir")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let vault_folder = val
        .get("vault_folder")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    if vault_dir.is_empty() {
        return String::new();
    }
    let combined = if vault_folder.is_empty() {
        std::path::PathBuf::from(vault_dir)
    } else {
        std::path::PathBuf::from(vault_dir).join(vault_folder)
    };
    if combined.is_dir() {
        combined.to_string_lossy().to_string()
    } else if std::path::Path::new(vault_dir).is_dir() {
        vault_dir.to_string()
    } else {
        String::new()
    }
}

impl Default for WorkbenchSettings {
    fn default() -> Self {
        let mut roots = Vec::new();
        if let Some(home) = dirs::home_dir() {
            let blubird = home.join("Documents/Projects/BluBird");
            if blubird.exists() {
                roots.push(blubird.to_string_lossy().to_string());
            }
            let personal = home.join("Documents/Projects/Personal");
            if personal.exists() {
                roots.push(personal.to_string_lossy().to_string());
            }
        }
        Self {
            workspace_roots: roots,
            obsidian_vault_path: detect_obsidian_vault_path(),
            meeting_manager_folder: detect_meeting_manager_folder(),
            default_engine: "claude".to_string(),
            default_permission_mode: "auto".to_string(),
            max_parallel: 2,
            mcp_make_allowlist: default_mcp_make_allowlist(),
            jev_enabled: true,
            auto_end_idle_sessions: true,
            auto_end_idle_minutes: default_auto_end_idle_minutes(),
            idle_nudge_enabled: true,
            idle_nudge_minutes: default_idle_nudge_minutes(),
            idle_nudge_prompt: default_idle_nudge_prompt(),
            idle_nudge_prompt_agy: default_idle_nudge_prompt_agy(),
            opencode_default_model: String::new(),
            engine_defaults: BTreeMap::new(),
            disabled_agents: Vec::new(),
            quick_notes_obsidian_inbox: default_quick_notes_obsidian_inbox(),
            dictation: DictationSettings::default(),
            vault_rag_enabled: true,
            slack_mark_read_on_done: true,
            slack_workspace: String::new(),
            vault_rag_model: default_vault_rag_model(),
            vault_rag_ollama_url: default_vault_rag_ollama_url(),
            vault_rag_exclude: Vec::new(),
            vault_rag_hermes: false,
            mail_hermes: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillInfo {
    pub id: String,
    pub name: String,
    pub namespace: String,
    pub command: String,
    pub description: String,
    pub argument_hint: String,
    pub category: String,
    pub source_path: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CliToolStatus {
    pub name: String,
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// Set when the binary was installed by Homebrew (resolved from its PATH symlink).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brew: Option<BrewPackage>,
    /// Why the tool is unavailable on this host on this kind of machine; absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrewPackage {
    /// Formula name or cask token, as `brew upgrade` takes it.
    pub name: String,
    pub cask: bool,
    pub installed_version: String,
    /// The newer version `brew outdated` reports; `None` when up to date.
    pub latest_version: Option<String>,
    /// A pinned formula is never upgraded by `brew upgrade`.
    pub pinned: bool,
    /// The Cellar/Caskroom version folder; an upgrade changes it.
    #[serde(skip)]
    pub install_path: String,
}

impl RunRecord {
    /// The question the run is waiting on, if any.
    pub fn open_question(&self) -> Option<PendingQuestion> {
        serde_json::from_str(self.pending_question_json.as_deref()?).ok()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PendingQuestion {
    pub source: String,
    /// The question being asked right now (mirrors `questions[current]` when that is set).
    pub question: String,
    pub options: Vec<QuestionOption>,
    pub raw: Option<Value>,
    /// Every question of one call (Claude's AskUserQuestion takes 1-4); empty for single ones.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub questions: Vec<QuestionItem>,
    /// Index into `questions` of the one awaiting an answer.
    #[serde(default)]
    pub current: usize,
    #[serde(default)]
    pub multi_select: bool,
}

impl PendingQuestion {
    /// A tool-permission prompt (allow or deny), not a question the agent asked.
    pub fn is_permission(&self) -> bool {
        matches!(self.source.as_str(), "claude_permission" | "qwen_approval")
    }

    /// Identifies the question being asked right now, so an answer never lands on the next one.
    pub fn key(&self) -> String {
        let raw = |k: &str| self.raw.as_ref().and_then(|r| r.get(k)).and_then(Value::as_str);
        let id = raw("request_id").or_else(|| raw("_tool_use_id")).unwrap_or_default();
        format!("{id}#{}#{}", self.current, self.question)
    }

    /// Moves to the next question of the same call; `false` once the last one is answered.
    pub fn advance(&mut self) -> bool {
        let next = self.current + 1;
        let Some(item) = self.questions.get(next).cloned() else { return false };
        self.current = next;
        self.question = item.question;
        self.options = item.options;
        self.multi_select = item.multi_select;
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestionItem {
    pub question: String,
    pub header: Option<String>,
    pub options: Vec<QuestionOption>,
    #[serde(default)]
    pub multi_select: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickNoteContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_number: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickNotePromotion {
    pub kind: String, // "task" | "obsidian"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub promoted_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct QuickNoteRow {
    pub id: String,
    pub title: String,
    pub body: String,
    pub tags_json: String,
    pub manual_tags_json: String,
    pub color: String,
    pub pinned: i64,
    pub archived: i64,
    pub trashed_at: Option<String>,
    pub context_json: Option<String>,
    pub promotions_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuickNote {
    pub id: String,
    pub title: String,
    pub body: String,
    pub tags: Vec<String>,
    pub manual_tags: Vec<String>,
    pub color: String,
    pub pinned: bool,
    pub archived: bool,
    pub trashed_at: Option<String>,
    pub context: Option<QuickNoteContext>,
    pub promotions: Vec<QuickNotePromotion>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct QuickNoteAssetRecord {
    pub id: String,
    pub note_id: Option<String>,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub disk_name: String,
    pub created_at: String,
}

/// Permission modes a run may use. `bypass` skips every permission prompt (yolo).
pub const PERMISSION_MODES: &[&str] = &["accept-edits", "auto", "plan", "bypass"];

pub fn is_valid_permission_mode(mode: &str) -> bool {
    PERMISSION_MODES.contains(&mode)
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct MailTemplateRecord {
    pub id: String,
    pub name: String,
    pub category: String,
    pub account: Option<String>,
    pub to_addrs: String,
    pub cc_addrs: String,
    pub bcc_addrs: String,
    pub subject: String,
    pub body_template: String,
    pub sort_order: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct MailSendLogRecord {
    pub id: String,
    pub request_id: Option<String>,
    pub template_id: Option<String>,
    pub account: Option<String>,
    pub to_addrs: String,
    pub cc_addrs: String,
    pub bcc_addrs: String,
    pub subject: String,
    pub status: String,
    pub error: Option<String>,
    pub created_at: String,
}
