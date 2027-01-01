//! Agent adapters: one implementation per coding agent Workbench can drive in a terminal.
//!
//! Every place that used to branch on the engine string (`claude` / `agy`) asks the registry
//! (`get`, `all`) instead. An adapter owns how its agent is launched and resumed, which extra
//! environment it needs, how its transcript is found and turned into run events, how skills
//! reach it, and which of Claude Code's tools it lacks.

pub mod agy;
pub mod claude;
pub mod claude_permission;
pub mod opencode;
pub mod profiles;
pub mod qwen;
pub mod skill_inline;

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;

use crate::{
    config::AppConfig,
    models::{PendingQuestion, RunRecord},
};

#[derive(Debug, Clone)]
pub struct NormalizedEvent {
    pub event_type: String,
    pub payload: Value,
    /// Read by the parser tests; transcripts carry the session id in the file name.
    #[allow(dead_code)]
    pub session_id: Option<String>,
    pub pending_question: Option<PendingQuestion>,
    #[allow(dead_code)]
    pub is_terminal_success: Option<bool>,
}

/// How a skill (`/blubird:implement-issue 12`) reaches the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SkillDelivery {
    /// The agent expands the slash command itself (Claude Code): the prompt is sent unchanged.
    Native,
    /// Workbench writes the skill to `skill.md` and the prompt tells the agent to read it.
    Inline,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Capabilities {
    /// A subscription usage card exists for this agent (`/api/agents/usage`).
    pub usage: bool,
    /// Runs can pick a model (`runs.model`).
    pub models: bool,
    /// A model id outside the listed ones is accepted (free text).
    pub custom_model: bool,
    /// Reasoning-effort values the engine accepts (`runs.effort`); empty: no effort choice.
    pub efforts: &'static [&'static str],
}

/// Efforts of Claude Code (`--effort`).
pub const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];
/// Efforts of Antigravity and Qwen Code.
pub const AGY_EFFORTS: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];
/// Efforts of opencode (`#effort` model suffix).
pub const OPENCODE_EFFORTS: &[&str] = &["low", "medium", "high"];

/// True when an agy model id carries its effort (`gemini-4-neon-high`): `--effort` is then
/// redundant and not passed.
pub fn effort_in_model_id(id: &str) -> bool {
    const SUFFIXES: [&str; 6] = ["-none", "-low", "-medium", "-high", "-xhigh", "-max"];
    SUFFIXES.iter().any(|s| id.ends_with(s))
}

/// The model and effort a launch uses: the run's own choice, else the Settings default of the
/// engine. An effort the engine does not accept is dropped, and so is an agy effort when the
/// model id already carries one.
pub fn effective_choice(
    settings: &crate::models::WorkbenchSettings,
    engine: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> (Option<String>, Option<String>) {
    let clean = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let model = clean(model).or_else(|| settings.default_model(engine).map(str::to_string));
    let mut effort = clean(effort).or_else(|| settings.default_effort(engine).map(str::to_string));
    if let (Some(a), Some(e)) = (get(engine), effort.as_deref()) {
        if !a.capabilities().efforts.contains(&e) {
            effort = None;
        }
    }
    if engine == "agy" && model.as_deref().is_some_and(effort_in_model_id) {
        effort = None;
    }
    (model, effort)
}

/// Starting a new interactive session.
pub struct LaunchReq<'a> {
    pub prompt: &'a str,
    pub permission_mode: &'a str,
    pub cwd: &'a str,
    /// Effective model (see `effective_choice`): raw id, `<endpoint>/<model>` for opencode.
    /// opencode applies it through its inline config (see `extra_env`), not argv.
    pub model: Option<&'a str>,
    /// Effective reasoning effort; opencode and qwen apply it through `extra_env`.
    pub effort: Option<&'a str>,
    /// Pre-assigned session id (only for adapters whose `assigns_session_id()` is true).
    pub session_id: Option<&'a str>,
    /// `~/.workbench/runs/<run id>`: where the adapter may keep launch artifacts (structured
    /// transcript/control files). `None` when the home directory is unavailable.
    pub run_dir: Option<&'a Path>,
}

/// Re-opening a run's conversation, optionally submitting `prompt` first.
pub struct ResumeReq<'a> {
    pub session_id: &'a str,
    pub permission_mode: &'a str,
    pub cwd: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub prompt: Option<&'a str>,
    /// `~/.workbench/runs/<run id>`; see `LaunchReq::run_dir`.
    pub run_dir: Option<&'a Path>,
}

/// What an adapter needs to compute the environment of a launch.
pub struct EnvCtx<'a> {
    pub pool: &'a SqlitePool,
    pub config: Option<&'a AppConfig>,
}

/// One transcript poll of a live run.
pub struct PollCtx<'a> {
    pub run: &'a RunRecord,
    /// Where the previous poll ended (`initial_cursor` before the first one).
    pub cursor: i64,
    /// Session ids other runs of this adapter already own (for discovery).
    pub claimed: &'a [String],
    /// The prompt actually typed into the agent (differs from `run.prompt` for inline skills).
    pub sent_prompt: &'a str,
    /// The machine the run lives on; None for the hub. Adapters that cannot read a remote
    /// transcript return `Ok(None)` (the run stays terminal-only).
    pub host: Option<&'a crate::services::hosts::HostCtx>,
}

pub struct PollOutcome {
    /// Set when this poll found the run's provider session.
    pub session_id: Option<String>,
    pub events: Vec<(NormalizedEvent, Option<String>)>,
    pub cursor: i64,
}

#[async_trait]
pub trait AgentAdapter: Send + Sync {
    /// Stable id stored in `runs.engine`, schedules and pinned actions.
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// The CLI binary; the health check probes `<binary> --version`.
    fn binary(&self) -> &'static str;
    fn capabilities(&self) -> Capabilities;
    fn skill_delivery(&self) -> SkillDelivery;
    /// Prepended to an inline `skill.md`: how to do with its own tools what the skills ask of
    /// Claude Code's. Empty for adapters that run skills natively.
    fn tool_preamble(&self) -> &'static str {
        ""
    }
    /// Nudge typed into an idle session when Settings has no override for this adapter.
    fn idle_nudge_default(&self) -> String;
    /// argv of a plain (promptless) terminal of this agent.
    fn terminal_argv(&self) -> Vec<String>;
    /// True when Workbench chooses the session id up front (Claude `--session-id`).
    fn assigns_session_id(&self) -> bool {
        false
    }
    /// A fresh session id in the format this agent accepts on launch.
    fn new_session_id(&self) -> String {
        uuid::Uuid::new_v4().to_string()
    }
    /// Cursor of a fresh run's transcript.
    fn initial_cursor(&self) -> i64;
    fn launch_argv(&self, req: &LaunchReq) -> Vec<String>;
    fn resume_argv(&self, req: &ResumeReq) -> Vec<String>;
    /// Extra environment for the launched process.
    async fn extra_env(&self, _ctx: &EnvCtx<'_>, _run: &RunRecord) -> anyhow::Result<Vec<(String, String)>> {
        Ok(Vec::new())
    }
    /// Called before the PTY spawns: reset the launch artifacts the adapter referenced in its
    /// argv (structured transcript/control files live in the run dir).
    async fn prepare_launch(&self, _run_dir: &Path) -> anyhow::Result<()> {
        Ok(())
    }
    /// A structured answer for an open question that does not go through the PTY: the file name
    /// (inside the run dir) to append a JSONL command to, and the command itself. `None`: the
    /// answer is typed into the terminal like every other engine's.
    fn control_reply(&self, _pq: &PendingQuestion, _option_indices: &[usize]) -> Option<(&'static str, Value)> {
        None
    }
    /// Where a transcript ends now, so a resumed old run only adds what happens from here on.
    /// `engine`: the run's engine id (a profile keeps its transcripts in its own folder).
    /// `host`: the run's machine (None: the hub); adapters without remote support return 0.
    async fn transcript_end(&self, engine: &str, cwd: &str, session_id: &str, host: Option<&crate::services::hosts::HostCtx>) -> i64;
    /// Reads transcript entries past `ctx.cursor`. `None`: nothing to do yet (no session
    /// found, no file).
    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>>;
    /// Takes a question the agent asked outside its transcript (each one is returned once).
    /// `ctx.cursor` is unused. `None`: no such question, or the transcript carries them all.
    async fn take_question(&self, _ctx: &PollCtx<'_>) -> Option<PendingQuestion> {
        None
    }
}

static CLAUDE: claude::ClaudeAdapter = claude::ClaudeAdapter;
static AGY: agy::AgyAdapter = agy::AgyAdapter;
static OPENCODE: opencode::OpenCodeAdapter = opencode::OpenCodeAdapter;
static QWEN: qwen::QwenAdapter = qwen::QwenAdapter;

/// Every adapter, in the order the UI lists them.
pub fn all() -> [&'static dyn AgentAdapter; 4] {
    [&CLAUDE, &AGY, &OPENCODE, &QWEN]
}

/// The adapter of an engine id; a cc-profile account (`claude:<profile>`) uses Claude's.
pub fn get(id: &str) -> Option<&'static dyn AgentAdapter> {
    let id = profiles::base_engine(id);
    all().into_iter().find(|a| a.id() == id)
}

/// Validates an engine id from a request; the error names the valid ones.
pub fn require(id: &str) -> Result<&'static dyn AgentAdapter, String> {
    if profiles::profile_of(id).is_some() && !profiles::exists(id) {
        return Err(format!("Invalid engine '{id}': no such cc-profile on this machine"));
    }
    get(id).ok_or_else(|| {
        let ids: Vec<&str> = all().iter().map(|a| a.id()).collect();
        format!("Invalid engine '{id}': must be one of {}", ids.join(", "))
    })
}

/// Display name of an engine id ("Claude · box" for a profile); the id itself when unknown.
pub fn label(id: &str) -> String {
    match (profiles::profile_of(id), get(id)) {
        (Some(p), _) => format!("Claude · {p}"),
        (None, Some(a)) => a.label().to_string(),
        (None, None) => id.to_string(),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentInfo {
    pub id: String,
    pub label: String,
    pub skill_delivery: SkillDelivery,
    pub capabilities: Capabilities,
}

/// `infos()` with `disabled` engine ids (Settings `disabled_agents`) omitted.
pub fn infos(disabled: &[String]) -> Vec<AgentInfo> {
    let enabled = |id: &str| !disabled.iter().any(|d| d == id);
    let info = |a: &dyn AgentAdapter, id: String| AgentInfo {
        label: label(&id),
        skill_delivery: a.skill_delivery(),
        capabilities: a.capabilities(),
        id,
    };
    let mut out: Vec<AgentInfo> = all()
        .iter()
        .filter(|a| enabled(a.id()))
        .map(|a| info(*a, a.id().to_string()))
        .collect();
    // The usage card reads the main account only.
    out.extend(profiles::list().into_iter().map(|p| format!("claude:{p}")).filter(|id| enabled(id)).map(|id| {
        let mut i = info(&CLAUDE, id);
        i.capabilities.usage = false;
        i
    }));
    out
}

/// `require` plus a disabled check: a turned-off agent is rejected for new launches.
pub fn require_enabled(id: &str, disabled: &[String]) -> Result<&'static dyn AgentAdapter, String> {
    require(id)?;
    if disabled.iter().any(|d| d == id) {
        return Err(format!("Agent '{id}' is disabled in Settings"));
    }
    Ok(get(id).unwrap())
}

/// `~/.workbench/runs/<run id>`: the run's Workbench-managed directory (inline `skill.md`,
/// launch artifacts such as a structured transcript or control file).
pub fn run_dir(run_id: &str) -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".workbench/runs").join(run_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_keeps_legacy_ids() {
        assert_eq!(get("claude").unwrap().label(), "Claude Code");
        assert_eq!(get("agy").unwrap().id(), "agy");
        assert!(get("opencode").is_some());
        assert!(get("qwen").is_some());
        assert!(get("gpt4").is_none());
        assert_eq!(get("claude:box").unwrap().id(), "claude");
        assert_eq!(label("claude:box"), "Claude · box");
        assert!(require("claude:no-such-profile-here").err().unwrap().contains("no such cc-profile"));
        assert!(require("bogus").err().unwrap().contains("claude, agy, opencode, qwen"));
    }

    #[test]
    fn skill_delivery_per_adapter() {
        assert_eq!(get("claude").unwrap().skill_delivery(), SkillDelivery::Native);
        assert_eq!(get("agy").unwrap().skill_delivery(), SkillDelivery::Inline);
        assert_eq!(get("opencode").unwrap().skill_delivery(), SkillDelivery::Inline);
        assert_eq!(get("qwen").unwrap().skill_delivery(), SkillDelivery::Inline);
        assert!(get("claude").unwrap().tool_preamble().is_empty());
        assert!(!get("agy").unwrap().tool_preamble().is_empty());
        assert!(!get("qwen").unwrap().tool_preamble().is_empty());
    }

    #[test]
    fn effort_suffix_rule() {
        for id in ["m-none", "m-low", "m-medium", "m-high", "m-xhigh", "m-max"] {
            assert!(effort_in_model_id(id), "{id}");
        }
        for id in ["gemini-pro-orchestrator", "claude-opus-5-5", "high", "m-highest"] {
            assert!(!effort_in_model_id(id), "{id}");
        }
    }

    #[test]
    fn effective_choice_prefers_the_run_then_settings_and_drops_what_cannot_apply() {
        use crate::models::{EngineDefault, WorkbenchSettings};
        let mut s = WorkbenchSettings::default();
        s.engine_defaults.insert("claude".into(), EngineDefault { model: Some("opus".into()), effort: Some("high".into()) });
        s.engine_defaults.insert("agy".into(), EngineDefault { model: Some("m-high".into()), effort: Some("low".into()) });
        s.engine_defaults.insert("opencode".into(), EngineDefault { model: None, effort: Some("max".into()) });
        let owned = |m: Option<&str>, e: Option<&str>| (m.map(String::from), e.map(String::from));
        assert_eq!(effective_choice(&s, "claude", None, None), owned(Some("opus"), Some("high")));
        assert_eq!(effective_choice(&s, "claude", Some("haiku"), Some("low")), owned(Some("haiku"), Some("low")));
        assert_eq!(effective_choice(&s, "claude", Some(" "), Some("")), owned(Some("opus"), Some("high")));
        assert_eq!(effective_choice(&s, "qwen", None, None), owned(None, None));
        // agy: the default model carries its effort, so no --effort.
        assert_eq!(effective_choice(&s, "agy", None, None), owned(Some("m-high"), None));
        assert_eq!(effective_choice(&s, "agy", Some("plain"), None), owned(Some("plain"), Some("low")));
        // A stored default effort the engine does not accept is ignored.
        assert_eq!(effective_choice(&s, "opencode", None, None), owned(None, None));
    }

    #[test]
    fn agent_info_serializes_capabilities_for_the_web() {
        let v = serde_json::to_value(infos(&[])).unwrap();
        assert!(require_enabled("claude", &["claude".to_string()]).is_err());
        assert_eq!(infos(&["claude".to_string()]).first().map(|a| a.id.as_str()), Some("agy"));
        assert_eq!(
            v[0]["capabilities"],
            serde_json::json!({ "usage": true, "models": true, "custom_model": true, "efforts": ["low", "medium", "high", "xhigh", "max"] })
        );
    }
}
