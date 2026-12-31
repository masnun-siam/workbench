use async_trait::async_trait;

use crate::services::transcript;

use super::{AgentAdapter, Capabilities, LaunchReq, NormalizedEvent, PollCtx, PollOutcome, ResumeReq, SkillDelivery};

/// Tool mapping prepended to an inline `skill.md` for Antigravity.
pub const TOOL_PREAMBLE: &str = "\
You are running a skill written for Claude Code. You do not have some of its tools; use these instead:
- AskUserQuestion: ask the question in chat (with the options as a short list), then stop and wait for the user's reply.
- Agent / subagent / Task: do that work yourself, one step after another.
- Monitor, /loop, ScheduleWakeup: poll with shell commands (sleep, then re-check) until the condition holds.
- Skill tool and slash commands (/ns:name): use the skill index below: read that skill's SKILL.md and follow it.";

/// Antigravity: one SQLite file per conversation (protobuf steps), found by start time + workspace.
pub struct AgyAdapter;

#[async_trait]
impl AgentAdapter for AgyAdapter {
    fn id(&self) -> &'static str {
        "agy"
    }
    fn label(&self) -> &'static str {
        "Antigravity"
    }
    fn binary(&self) -> &'static str {
        "agy"
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities { usage: true, models: true, custom_model: false, efforts: super::AGY_EFFORTS }
    }
    fn skill_delivery(&self) -> SkillDelivery {
        SkillDelivery::Inline
    }
    fn tool_preamble(&self) -> &'static str {
        TOOL_PREAMBLE
    }
    fn idle_nudge_default(&self) -> String {
        crate::models::default_idle_nudge_prompt_agy()
    }
    fn terminal_argv(&self) -> Vec<String> {
        vec!["agy".into(), "--mode".into(), "auto".into()]
    }
    fn initial_cursor(&self) -> i64 {
        -1
    }

    fn launch_argv(&self, req: &LaunchReq) -> Vec<String> {
        let mut v: Vec<String> = vec!["agy".into()];
        v.extend(mode_args(req.permission_mode));
        v.extend(model_effort_args(req.model, req.effort));
        v.extend(["-i".into(), req.prompt.into()]);
        v
    }

    fn resume_argv(&self, req: &ResumeReq) -> Vec<String> {
        let mut v: Vec<String> = vec!["agy".into(), "--conversation".into(), req.session_id.into()];
        v.extend(mode_args(req.permission_mode));
        v.extend(model_effort_args(req.model, req.effort));
        if let Some(p) = req.prompt.filter(|p| !p.trim().is_empty()) {
            v.push("-i".into());
            v.push(p.into());
        }
        v
    }

    async fn transcript_end(&self, _engine: &str, _cwd: &str, session_id: &str, host: Option<&crate::services::hosts::HostCtx>) -> i64 {
        if host.is_some() {
            return 0;
        }
        match transcript::agy_conversations_dir() {
            Some(dir) => transcript::agy_max_idx(&dir.join(format!("{session_id}.db"))).await,
            None => -1,
        }
    }

    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>> {
        if ctx.host.is_some() {
            return Ok(None);
        }
        let Some(dir) = transcript::agy_conversations_dir() else { return Ok(None) };
        let run = ctx.run;
        let (conv_id, discovered) = match run.provider_session_id.clone().filter(|s| !s.is_empty()) {
            Some(id) => (id, None),
            None => {
                let since = run
                    .started_at
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| std::time::SystemTime::from(t) - std::time::Duration::from_secs(10))
                    .unwrap_or(std::time::UNIX_EPOCH);
                let Some(id) =
                    transcript::discover_agy_conversation(&run.repo_path, ctx.sent_prompt, since, ctx.claimed).await
                else {
                    return Ok(None);
                };
                (id.clone(), Some(id))
            }
        };
        let path = dir.join(format!("{conv_id}.db"));
        let mut out = poll_from_path(ctx.sent_prompt, &path, ctx.cursor).await?.unwrap_or(PollOutcome {
            session_id: None,
            events: Vec::new(),
            cursor: ctx.cursor,
        });
        out.session_id = discovered;
        Ok(Some(out))
    }
}

/// Maps the finished steps of a conversation file after `cursor`.
pub async fn poll_from_path(
    run_prompt: &str,
    path: &std::path::Path,
    cursor: i64,
) -> anyhow::Result<Option<PollOutcome>> {
    if !path.is_file() {
        return Ok(None);
    }
    let steps = transcript::agy_steps_after(path, cursor).await?;
    let mut events: Vec<(NormalizedEvent, Option<String>)> = Vec::new();
    let mut new_cursor = cursor;
    for (i, step) in steps.iter().enumerate() {
        // Stop at the first non-terminal step (pending=1, running=2, generating=8, waiting=9)
        // so we never advance the cursor past a half-written step or lose tool calls/output.
        // A non-terminal step that agy has already moved past (a later step is terminal) is
        // settled though: otherwise one odd status (e.g. 6) stalls ingestion for good.
        if !transcript::agy_step_is_terminal(step.status) && !transcript::agy_step_superseded(&steps[i + 1..]) {
            break;
        }
        new_cursor = step.idx;
        if let Some(ev) = transcript::map_agy_step(step, run_prompt) {
            events.push((ev, None));
        }
    }
    Ok(Some(PollOutcome { session_id: None, events, cursor: new_cursor }))
}

/// CLI flags selecting `mode`; bypass (yolo) also skips every permission prompt.
pub fn mode_args(mode: &str) -> Vec<String> {
    let mut v = vec!["--mode".to_string(), map_mode(mode).to_string()];
    if matches!(mode, "bypass" | "bypassPermissions") {
        v.push("--dangerously-skip-permissions".to_string());
    }
    v
}

/// `--model <id>` and `--effort <v>`; no `--effort` when the model id already carries one.
pub fn model_effort_args(model: Option<&str>, effort: Option<&str>) -> Vec<String> {
    let model = model.map(str::trim).filter(|m| !m.is_empty());
    let mut v = Vec::new();
    if let Some(m) = model {
        v.extend(["--model".to_string(), m.to_string()]);
    }
    if let Some(e) = effort.map(str::trim).filter(|e| !e.is_empty()) {
        if !model.is_some_and(super::effort_in_model_id) {
            v.extend(["--effort".to_string(), e.to_string()]);
        }
    }
    v
}

pub fn map_mode(mode: &str) -> &'static str {
    match mode {
        "auto" | "bypass" | "bypassPermissions" => "auto",
        "plan" => "plan",
        _ => "accept-edits",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_launch_and_resume_argv() {
        let a = AgyAdapter;
        let resume = |mode, prompt| {
            a.resume_argv(&ResumeReq { session_id: "c-9", permission_mode: mode, cwd: "/w", model: None, effort: None, prompt, run_dir: None })
        };
        let launch = |mode, prompt| {
            a.launch_argv(&LaunchReq { prompt, permission_mode: mode, cwd: "/w", model: None, effort: None, session_id: None, run_dir: None })
        };
        assert_eq!(resume("auto", None), ["agy", "--conversation", "c-9", "--mode", "auto"]);
        assert_eq!(resume("auto", Some("next")), ["agy", "--conversation", "c-9", "--mode", "auto", "-i", "next"]);
        assert_eq!(
            resume("bypass", None),
            ["agy", "--conversation", "c-9", "--mode", "auto", "--dangerously-skip-permissions"]
        );
        assert_eq!(launch("bypass", "go"), ["agy", "--mode", "auto", "--dangerously-skip-permissions", "-i", "go"]);
        assert_eq!(launch("plan", "hi"), ["agy", "--mode", "plan", "-i", "hi"]);
    }

    #[test]
    fn model_and_effort_flags_on_launch_and_resume() {
        let a = AgyAdapter;
        let launch = |model, effort| {
            a.launch_argv(&LaunchReq { prompt: "go", permission_mode: "plan", cwd: "/w", model, effort, session_id: None, run_dir: None })
        };
        let resume = |model, effort| {
            a.resume_argv(&ResumeReq { session_id: "c-9", permission_mode: "plan", cwd: "/w", model, effort, prompt: None, run_dir: None })
        };
        assert_eq!(
            launch(Some("claude-opus-5-5"), Some("high")),
            ["agy", "--mode", "plan", "--model", "claude-opus-5-5", "--effort", "high", "-i", "go"]
        );
        assert_eq!(launch(None, Some("max")), ["agy", "--mode", "plan", "--effort", "max", "-i", "go"]);
        // The id already carries the effort: --effort is not passed.
        assert_eq!(
            launch(Some("gemini-4-neon-high"), Some("low")),
            ["agy", "--mode", "plan", "--model", "gemini-4-neon-high", "-i", "go"]
        );
        assert_eq!(
            resume(Some("gemini-4-neon-high"), Some("low")),
            ["agy", "--conversation", "c-9", "--mode", "plan", "--model", "gemini-4-neon-high"]
        );
        assert_eq!(
            resume(Some("m"), Some("none")),
            ["agy", "--conversation", "c-9", "--mode", "plan", "--model", "m", "--effort", "none"]
        );
    }
}
