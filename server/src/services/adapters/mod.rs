//! Agent adapters: one implementation per coding agent Workbench can drive in a terminal.
//!
//! Every place that used to branch on the engine string (`claude` / `agy`) asks the registry
//! (`get`, `all`) instead. An adapter owns how its agent is launched and resumed, which extra
//! environment it needs, how its transcript is found and turned into run events, how skills
//! reach it, and which of Claude Code's tools it lacks.

pub mod agy;
pub mod claude;
pub mod opencode;
pub mod skill_inline;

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
    /// Runs can pick a model (`runs.model`), from the endpoints configured in Settings.
    pub models: bool,
}

/// Starting a new interactive session.
pub struct LaunchReq<'a> {
    pub prompt: &'a str,
    pub permission_mode: &'a str,
    pub cwd: &'a str,
    /// `<endpoint>/<model>` for adapters with `capabilities().models`. opencode applies it
    /// through its inline config (see `extra_env`), not argv.
    #[allow(dead_code)]
    pub model: Option<&'a str>,
    /// Pre-assigned session id (only for adapters whose `assigns_session_id()` is true).
    pub session_id: Option<&'a str>,
}

/// Re-opening a run's conversation, optionally submitting `prompt` first.
pub struct ResumeReq<'a> {
    pub session_id: &'a str,
    pub permission_mode: &'a str,
    pub cwd: &'a str,
    #[allow(dead_code)]
    pub model: Option<&'a str>,
    pub prompt: Option<&'a str>,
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
    /// Where a transcript ends now, so a resumed old run only adds what happens from here on.
    async fn transcript_end(&self, cwd: &str, session_id: &str) -> i64;
    /// Reads transcript entries past `ctx.cursor`. `None`: nothing to do yet (no session
    /// found, no file).
    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>>;
}

static CLAUDE: claude::ClaudeAdapter = claude::ClaudeAdapter;
static AGY: agy::AgyAdapter = agy::AgyAdapter;
static OPENCODE: opencode::OpenCodeAdapter = opencode::OpenCodeAdapter;

/// Every adapter, in the order the UI lists them.
pub fn all() -> [&'static dyn AgentAdapter; 3] {
    [&CLAUDE, &AGY, &OPENCODE]
}

pub fn get(id: &str) -> Option<&'static dyn AgentAdapter> {
    all().into_iter().find(|a| a.id() == id)
}

/// Validates an engine id from a request; the error names the valid ones.
pub fn require(id: &str) -> Result<&'static dyn AgentAdapter, String> {
    get(id).ok_or_else(|| {
        let ids: Vec<&str> = all().iter().map(|a| a.id()).collect();
        format!("Invalid engine '{id}': must be one of {}", ids.join(", "))
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub skill_delivery: SkillDelivery,
    pub capabilities: Capabilities,
}

pub fn infos() -> Vec<AgentInfo> {
    all()
        .iter()
        .map(|a| AgentInfo {
            id: a.id(),
            label: a.label(),
            skill_delivery: a.skill_delivery(),
            capabilities: a.capabilities(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_keeps_legacy_ids() {
        assert_eq!(get("claude").unwrap().label(), "Claude Code");
        assert_eq!(get("agy").unwrap().id(), "agy");
        assert!(get("opencode").is_some());
        assert!(get("gpt4").is_none());
        assert!(require("bogus").err().unwrap().contains("claude, agy, opencode"));
    }

    #[test]
    fn skill_delivery_per_adapter() {
        assert_eq!(get("claude").unwrap().skill_delivery(), SkillDelivery::Native);
        assert_eq!(get("agy").unwrap().skill_delivery(), SkillDelivery::Inline);
        assert_eq!(get("opencode").unwrap().skill_delivery(), SkillDelivery::Inline);
        assert!(get("claude").unwrap().tool_preamble().is_empty());
        assert!(!get("agy").unwrap().tool_preamble().is_empty());
    }
}
