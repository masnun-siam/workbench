//! Qwen Code: an interactive TUI in the PTY, driven through its dual-output channel.
//!
//! A launch pre-assigns a UUIDv4 session id (`--session-id`), submits the prompt with `-i`, and
//! points `--json-file` at `<run dir>/qwen-events.jsonl`: Claude-shaped JSONL events (assistant /
//! user / result / control_request) that Workbench tails as the live transcript. Tool approvals
//! arrive as `control_request` events and are answered by appending `confirmation_response`
//! commands to `<run dir>/qwen-input.jsonl` (`--input-file`, which the TUI polls every 500 ms).
//! When the events file is not there (the bridge fails open), the session JSONL qwen records
//! under `~/.qwen/projects/<sanitized-cwd>/chats/<session>.jsonl` is read instead; its Gemini
//! style parts are mapped best-effort.

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde_json::{json, Value};

use crate::models::{PendingQuestion, QuestionOption};

use super::{
    claude, AgentAdapter, Capabilities, LaunchReq, NormalizedEvent, PollCtx, PollOutcome, ResumeReq, SkillDelivery,
};

/// Tool mapping prepended to an inline `skill.md` for Qwen Code.
pub const TOOL_PREAMBLE: &str = "\
You are running a skill written for Claude Code. Some of its tools are named differently here; use these instead:
- AskUserQuestion: use your `ask_user_question` tool (same shape: questions with options).
- Agent / subagent / Task: do that work yourself, one step after another.
- Monitor, /loop, ScheduleWakeup: poll with shell commands (sleep, then re-check) until the condition holds.
- Skill tool and slash commands (/ns:name): use the skill index below: read that skill's SKILL.md and follow it.";

/// Qwen Code.
pub struct QwenAdapter;

/// The dual-output events file of a launch (`--json-file`).
/// `-m <id>` when a model is set (launch and resume).
fn model_args(argv: &mut Vec<String>, model: Option<&str>) {
    if let Some(m) = model.map(str::trim).filter(|m| !m.is_empty()) {
        argv.extend(["-m".into(), m.into()]);
    }
}

/// Where qwen reads machine-wide settings (they rank above the user's, so a file there must
/// not lose its content to ours).
fn system_settings_paths() -> [&'static str; 2] {
    ["/Library/Application Support/QwenCode/settings.json", "/etc/qwen-code/settings.json"]
}

/// The system settings JSON carrying `model.reasoningEffort`, on top of `base` (an existing
/// system settings file's content) when it parses as a JSON object.
pub fn system_settings_json(base: Option<&str>, effort: &str) -> Value {
    let mut v = base.and_then(|b| serde_json::from_str::<Value>(b).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}));
    if !v.get("model").is_some_and(Value::is_object) {
        v["model"] = json!({});
    }
    v["model"]["reasoningEffort"] = json!(effort);
    v
}

/// Writes `qwen-system-settings.json` into the run dir and returns its path.
fn write_system_settings(run_dir: &Path, base: Option<&str>, effort: &str) -> anyhow::Result<PathBuf> {
    std::fs::create_dir_all(run_dir)?;
    let path = run_dir.join("qwen-system-settings.json");
    std::fs::write(&path, serde_json::to_vec_pretty(&system_settings_json(base, effort))?)?;
    Ok(path)
}

pub fn events_file(run_dir: &Path) -> PathBuf {
    run_dir.join("qwen-events.jsonl")
}

/// The remote-input command file of a launch (`--input-file`).
pub fn input_file(run_dir: &Path) -> PathBuf {
    run_dir.join("qwen-input.jsonl")
}

/// `~/.qwen/projects/<sanitizeCwd(cwd)>/chats/<session id>.jsonl` (under `$QWEN_HOME` when set).
pub fn session_transcript_path(cwd: &str, session_id: &str) -> Option<PathBuf> {
    let base = std::env::var_os("QWEN_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(dirs::home_dir()?.join(".qwen")))?;
    Some(
        base.join("projects")
            .join(sanitize_cwd(cwd))
            .join("chats")
            .join(format!("{session_id}.jsonl")),
    )
}

/// qwen's `sanitizeCwd`: the resolved path with every non-alphanumeric character replaced by `-`.
pub fn sanitize_cwd(cwd: &str) -> String {
    let path = Path::new(cwd);
    // `path.resolve` normalizes (`.` away, `..` collapsed) without resolving symlinks.
    let mut resolved = if path.is_absolute() {
        PathBuf::from("/")
    } else {
        std::env::current_dir().unwrap_or_default()
    };
    for comp in path.components() {
        match comp {
            std::path::Component::Normal(c) => resolved.push(c),
            std::path::Component::ParentDir => {
                resolved.pop();
            }
            _ => {}
        }
    }
    resolved
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Workbench permission modes to qwen `--approval-mode` values.
pub fn map_approval_mode(mode: &str) -> &'static str {
    match mode {
        "plan" => "plan",
        "auto" => "auto",
        "bypass" | "bypassPermissions" => "yolo",
        _ => "auto-edit",
    }
}

#[async_trait]
impl AgentAdapter for QwenAdapter {
    fn id(&self) -> &'static str {
        "qwen"
    }
    fn label(&self) -> &'static str {
        "Qwen Code"
    }
    fn binary(&self) -> &'static str {
        "qwen"
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities { usage: false, models: true, custom_model: true, efforts: super::AGY_EFFORTS }
    }
    fn skill_delivery(&self) -> SkillDelivery {
        SkillDelivery::Inline
    }
    fn tool_preamble(&self) -> &'static str {
        TOOL_PREAMBLE
    }
    fn idle_nudge_default(&self) -> String {
        "You have been idle for a while. Do not stop idle: continue the task if work remains; if you are \
         waiting on CI, a merge or a review, re-check it now and keep checking every few minutes until it \
         changes; if you need a decision, ask with ask_user_question; if you are done, end with a very \
         short table with check-mark emojis."
            .to_string()
    }
    fn assigns_session_id(&self) -> bool {
        true
    }
    fn terminal_argv(&self) -> Vec<String> {
        vec!["qwen".into()]
    }
    fn initial_cursor(&self) -> i64 {
        0
    }

    fn launch_argv(&self, req: &LaunchReq) -> Vec<String> {
        let mut v: Vec<String> = vec!["qwen".into()];
        // The run owns its session id from the start: the transcript file name is known before
        // launch and `--resume <id>` re-opens it later. UUIDv4 is the shape qwen accepts.
        if let Some(sid) = req.session_id {
            v.extend(["--session-id".into(), sid.into()]);
        }
        v.extend(["--approval-mode".into(), map_approval_mode(req.permission_mode).into()]);
        model_args(&mut v, req.model);
        if let Some(dir) = req.run_dir {
            v.extend(["--json-file".into(), events_file(dir).to_string_lossy().into_owned()]);
            v.extend(["--input-file".into(), input_file(dir).to_string_lossy().into_owned()]);
        }
        v.extend(["-i".into(), req.prompt.into()]);
        v
    }

    fn resume_argv(&self, req: &ResumeReq) -> Vec<String> {
        let mut v: Vec<String> = vec![
            "qwen".into(),
            "--resume".into(),
            req.session_id.into(),
            "--approval-mode".into(),
            map_approval_mode(req.permission_mode).into(),
        ];
        model_args(&mut v, req.model);
        if let Some(dir) = req.run_dir {
            v.extend(["--json-file".into(), events_file(dir).to_string_lossy().into_owned()]);
            v.extend(["--input-file".into(), input_file(dir).to_string_lossy().into_owned()]);
        }
        if let Some(p) = req.prompt.filter(|p| !p.trim().is_empty()) {
            v.extend(["-i".into(), p.into()]);
        }
        v
    }

    async fn extra_env(&self, ctx: &super::EnvCtx<'_>, run: &crate::models::RunRecord) -> anyhow::Result<Vec<(String, String)>> {
        let mut env = Vec::new();
        // `-y`/yolo prints a stderr warning without this; keep the transcript clean.
        if matches!(run.permission_mode.as_str(), "bypass" | "bypassPermissions") {
            env.push(("QWEN_CODE_SUPPRESS_YOLO_WARNING".to_string(), "1".to_string()));
        }
        // Reasoning effort has no flag: a system settings file deep-merges over the user's.
        let settings = crate::db::get_settings(ctx.pool).await.unwrap_or_default();
        let (_, effort) = super::effective_choice(&settings, "qwen", run.model.as_deref(), run.effort.as_deref());
        if let (Some(effort), Some(dir)) = (effort, super::run_dir(&run.id)) {
            let base = system_settings_paths().iter().find_map(|p| std::fs::read_to_string(p).ok());
            let path = write_system_settings(&dir, base.as_deref(), &effort)?;
            env.push(("QWEN_CODE_SYSTEM_SETTINGS_PATH".to_string(), path.to_string_lossy().into_owned()));
        }
        Ok(env)
    }

    async fn prepare_launch(&self, run_dir: &Path) -> anyhow::Result<()> {
        // qwen opens `--json-file` writing from byte 0 and `--input-file` skips whatever is
        // already in it: both start empty, or a relaunch would read stale bytes.
        std::fs::create_dir_all(run_dir)?;
        for path in [events_file(run_dir), input_file(run_dir)] {
            std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(path)?;
        }
        Ok(())
    }

    fn control_reply(&self, pq: &PendingQuestion, option_indices: &[usize]) -> Option<(&'static str, Value)> {
        if pq.source != "qwen_approval" {
            return None;
        }
        let request_id = pq.raw.as_ref()?.get("request_id")?.as_str()?;
        // The card offers Allow first, Deny second.
        let allowed = option_indices.first() == Some(&0);
        Some((
            "qwen-input.jsonl",
            json!({ "type": "confirmation_response", "request_id": request_id, "allowed": allowed }),
        ))
    }

    /// The session JSONL is the durable transcript: a resumed old run only adds what happens
    /// from here on (the events file of a new launch starts empty anyway).
    async fn transcript_end(&self, _engine: &str, cwd: &str, session_id: &str, host: Option<&crate::services::hosts::HostCtx>) -> i64 {
        if host.is_some() {
            return 0;
        }
        session_transcript_path(cwd, session_id)
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len() as i64)
            .unwrap_or(0)
    }

    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>> {
        if ctx.host.is_some() {
            return Ok(None);
        }
        let run = ctx.run;
        // Live channel: the dual-output events file of this launch. While it exists, it is the
        // single source: the session JSONL records the same turns, so reading both would
        // duplicate them.
        if let Some(dir) = super::run_dir(&run.id) {
            let path = events_file(&dir);
            if path.is_file() {
                return match tail_lines(&path, ctx.cursor, parse_event).await? {
                    Some((events, cursor)) => Ok(Some(PollOutcome {
                        session_id: None,
                        events: events.into_iter().map(|e| (e, None)).collect(),
                        cursor,
                    })),
                    None => Ok(None),
                };
            }
        }
        // Fallback (bridge failed open): the session JSONL qwen records regardless.
        let Some(sid) = run.provider_session_id.as_deref().filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let Some(path) = session_transcript_path(&run.repo_path, sid) else { return Ok(None) };
        match tail_lines(&path, ctx.cursor, parse_session_line).await? {
            Some((events, cursor)) => Ok(Some(PollOutcome {
                session_id: None,
                events: events.into_iter().map(|e| (e, None)).collect(),
                cursor,
            })),
            None => Ok(None),
        }
    }
}

/// Reads whole lines past `cursor` from `path` and maps them. A file smaller than the cursor was
/// reset by a new launch (the events file starts fresh every time), so the cursor restarts at 0.
async fn tail_lines(
    path: &Path,
    cursor: i64,
    map: fn(&str) -> Option<NormalizedEvent>,
) -> anyhow::Result<Option<(Vec<NormalizedEvent>, i64)>> {
    if !path.is_file() {
        return Ok(None);
    }
    let mut cursor = cursor;
    let len = tokio::fs::metadata(path).await?.len() as i64;
    if len < cursor {
        cursor = 0;
    }
    if len <= cursor {
        return Ok(None);
    }
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut f = tokio::fs::File::open(path).await?;
    f.seek(std::io::SeekFrom::Start(cursor as u64)).await?;
    let mut buf = Vec::with_capacity((len - cursor) as usize);
    f.take((len - cursor) as u64).read_to_end(&mut buf).await?;
    let Some(last_nl) = buf.iter().rposition(|b| *b == b'\n') else { return Ok(None) };
    let complete = &buf[..=last_nl];
    let mut events = Vec::new();
    for line in complete.split(|b| *b == b'\n') {
        let Ok(line) = std::str::from_utf8(line) else { continue };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(ev) = map(line) {
            events.push(ev);
        }
    }
    Ok(Some((events, cursor + complete.len() as i64)))
}

/// Maps one dual-output event line (Claude-shaped). `stream_event` token deltas are skipped:
/// Workbench renders completed turns, and the PTY already shows the live TUI text.
pub fn parse_event(line: &str) -> Option<NormalizedEvent> {
    let trimmed = line.trim();
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return Some(NormalizedEvent {
            event_type: "log".to_string(),
            payload: json!({ "text": trimmed }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        });
    };
    let session_id = val.get("session_id").and_then(Value::as_str).map(String::from);
    match val.get("type").and_then(Value::as_str).unwrap_or("unknown") {
        "system" => {
            let subtype = val.get("subtype").and_then(Value::as_str).unwrap_or("system");
            if subtype == "session_start" {
                let data = val.get("data");
                Some(NormalizedEvent {
                    event_type: "init".to_string(),
                    payload: json!({
                        "session_id": data
                            .and_then(|d| d.get("session_id"))
                            .cloned()
                            .or_else(|| session_id.as_deref().map(|s| json!(s))),
                        "cwd": data.and_then(|d| d.get("cwd")),
                        "protocol_version": data.and_then(|d| d.get("protocol_version")),
                    }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                })
            } else {
                Some(NormalizedEvent {
                    event_type: "system".to_string(),
                    payload: json!({ "subtype": subtype, "data": val.get("data") }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                })
            }
        }
        "assistant" => {
            let mut texts = Vec::new();
            let mut tool_uses = Vec::new();
            let mut thinking_len = 0usize;
            let mut pending_question: Option<PendingQuestion> = None;
            if let Some(blocks) = val.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) {
                for block in blocks {
                    match block.get("type").and_then(Value::as_str).unwrap_or("") {
                        "text" => {
                            if let Some(t) = block.get("text").and_then(Value::as_str) {
                                texts.push(t.to_string());
                            }
                        }
                        "thinking" => {
                            if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                                thinking_len += t.len();
                            }
                        }
                        "tool_use" => {
                            let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let input = block.get("input").cloned().unwrap_or(Value::Null);
                            if name == "ask_user_question" {
                                pending_question = claude::extract_ask_user_question(&input);
                            }
                            tool_uses.push(json!({ "id": block.get("id"), "name": name, "input": input }));
                        }
                        _ => {}
                    }
                }
            }
            let ev = if let Some(pq) = pending_question {
                NormalizedEvent {
                    event_type: "question".to_string(),
                    payload: json!({
                        "question": pq.question,
                        "options": pq.options,
                        "questions": pq.questions,
                        "tool_uses": tool_uses,
                    }),
                    session_id: None,
                    pending_question: Some(pq),
                    is_terminal_success: None,
                }
            } else if !tool_uses.is_empty() {
                NormalizedEvent {
                    event_type: "tool_use".to_string(),
                    payload: json!({ "tools": tool_uses, "text": texts.join("\n") }),
                    session_id: None,
                    pending_question: None,
                    is_terminal_success: None,
                }
            } else if !texts.is_empty() {
                NormalizedEvent {
                    event_type: "assistant".to_string(),
                    payload: json!({ "text": texts.join("\n") }),
                    session_id: None,
                    pending_question: None,
                    is_terminal_success: None,
                }
            } else {
                NormalizedEvent {
                    event_type: "thinking".to_string(),
                    payload: json!({ "chars": thinking_len }),
                    session_id: None,
                    pending_question: None,
                    is_terminal_success: None,
                }
            };
            Some(NormalizedEvent { session_id, ..ev })
        }
        "user" => {
            // Text blocks are the prompt echo (the runner already recorded it); only tool
            // results matter here.
            let mut results = Vec::new();
            if let Some(blocks) = val.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) {
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        results.push(json!({
                            "tool_use_id": block.get("tool_use_id"),
                            "is_error": block.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                            "content": block.get("content"),
                        }));
                    }
                }
            }
            if results.is_empty() {
                return None;
            }
            Some(NormalizedEvent {
                event_type: "tool_result".to_string(),
                payload: json!({ "results": results }),
                session_id,
                pending_question: None,
                is_terminal_success: None,
            })
        }
        "result" => {
            let is_error = val.get("is_error").and_then(Value::as_bool).unwrap_or(false);
            Some(NormalizedEvent {
                event_type: "result".to_string(),
                payload: json!({
                    "subtype": val.get("subtype"),
                    "is_error": is_error,
                    "result": val.get("result"),
                    "duration_ms": val.get("duration_ms"),
                    "num_turns": val.get("num_turns"),
                    "usage": val.get("usage"),
                    "terminal_reason": val.get("terminal_reason"),
                    "permission_denials": val.get("permission_denials"),
                }),
                session_id,
                pending_question: None,
                is_terminal_success: Some(!is_error),
            })
        }
        "control_request" => {
            // A tool-approval prompt: surface it as a Workbench question card; the answer goes
            // back through `control_reply` (the `--input-file` command channel).
            let request_id = val.get("request_id").and_then(Value::as_str);
            let request = val.get("request");
            if request.and_then(|r| r.get("subtype")).and_then(Value::as_str) != Some("can_use_tool") {
                return None;
            }
            let tool_name = request.and_then(|r| r.get("tool_name")).and_then(Value::as_str).unwrap_or("tool");
            if tool_name == "ask_user_question" {
                // qwen gates its own question tool too. The tool_use just before this already
                // opened the real question card; a `confirmation_response` carries no answers,
                // so the question is answered in the TUI picker instead.
                return None;
            }
            let tool_use_id = request.and_then(|r| r.get("tool_use_id")).and_then(Value::as_str);
            let input = request.and_then(|r| r.get("input")).cloned().unwrap_or(Value::Null);
            let pq = PendingQuestion {
                source: "qwen_approval".to_string(),
                question: format!("Qwen Code wants to run `{tool_name}`. Approve?"),
                options: vec![
                    QuestionOption { label: "Allow".to_string(), description: Some("Run the requested tool action".to_string()) },
                    QuestionOption { label: "Deny".to_string(), description: Some("Reject it and let the agent continue".to_string()) },
                ],
                raw: Some(json!({ "request_id": request_id, "tool_name": tool_name, "input": input })),
                ..Default::default()
            };
            Some(NormalizedEvent {
                event_type: "question".to_string(),
                payload: json!({
                    "question": pq.question,
                    "options": pq.options,
                    "tool_uses": [{ "id": tool_use_id, "name": tool_name, "input": input }],
                }),
                session_id,
                pending_question: Some(pq),
                is_terminal_success: None,
            })
        }
        "control_response" => {
            // The approval decision went through: render it as the user's reply and clear the
            // open card.
            let response = val.get("response");
            let allowed = response.and_then(|r| r.get("response")).and_then(|r| r.get("allowed")).and_then(Value::as_bool);
            Some(NormalizedEvent {
                event_type: "user_reply".to_string(),
                payload: json!({
                    "text": match allowed {
                        Some(true) => "Approved the requested tool".to_string(),
                        _ => "Denied the requested tool".to_string(),
                    },
                    "request_id": response.and_then(|r| r.get("request_id")),
                }),
                session_id,
                pending_question: None,
                is_terminal_success: None,
            })
        }
        // stream_event (token deltas, tool progress, goal state) and anything unknown: skipped.
        _ => None,
    }
}

/// Maps one line of the session JSONL fallback (Gemini-style `message.parts`). Best-effort: the
/// dual-output channel is the primary source; this keeps a run observable when the bridge fails.
pub fn parse_session_line(line: &str) -> Option<NormalizedEvent> {
    let Ok(val) = serde_json::from_str::<Value>(line.trim()) else { return None };
    let session_id = val.get("sessionId").and_then(Value::as_str).map(String::from);
    let msg_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    if msg_type == "system" {
        return None; // telemetry, snapshots, titles
    }
    let role = val.get("message").and_then(|m| m.get("role")).and_then(Value::as_str).unwrap_or("");
    let parts = val.get("message").and_then(|m| m.get("parts")).and_then(Value::as_array)?;
    let mut texts = Vec::new();
    let mut tool_uses = Vec::new();
    let mut results = Vec::new();
    let mut thinking_len = 0usize;
    let mut pending_question: Option<PendingQuestion> = None;
    for part in parts {
        if let Some(text) = part.get("text").and_then(Value::as_str) {
            if part.get("thought").and_then(Value::as_bool) == Some(true) {
                thinking_len += text.len();
            } else if role == "model" {
                texts.push(text.to_string());
            }
        }
        if let Some(call) = part.get("functionCall") {
            let name = call.get("name").and_then(Value::as_str).unwrap_or("tool");
            let args = call.get("args").cloned().unwrap_or(Value::Null);
            if name == "ask_user_question" {
                pending_question = claude::extract_ask_user_question(&args);
            }
            tool_uses.push(json!({ "id": null, "name": name, "input": args }));
        }
        if let Some(resp) = part.get("functionResponse") {
            let response = resp.get("response");
            let error = response.and_then(|r| r.get("error")).and_then(Value::as_str);
            results.push(json!({
                "tool_use_id": null,
                "is_error": error.is_some(),
                "content": response.unwrap_or(&Value::Null),
            }));
        }
    }
    let ev = if let Some(pq) = pending_question {
        NormalizedEvent {
            event_type: "question".to_string(),
            payload: json!({ "question": pq.question, "options": pq.options, "questions": pq.questions }),
            session_id: None,
            pending_question: Some(pq),
            is_terminal_success: None,
        }
    } else if !tool_uses.is_empty() {
        NormalizedEvent {
            event_type: "tool_use".to_string(),
            payload: json!({ "tools": tool_uses, "text": texts.join("\n") }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        }
    } else if !results.is_empty() {
        NormalizedEvent {
            event_type: "tool_result".to_string(),
            payload: json!({ "results": results }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        }
    } else if !texts.is_empty() {
        NormalizedEvent {
            event_type: "assistant".to_string(),
            payload: json!({ "text": texts.join("\n") }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        }
    } else if thinking_len > 0 {
        NormalizedEvent {
            event_type: "thinking".to_string(),
            payload: json!({ "chars": thinking_len }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        }
    } else {
        return None;
    };
    Some(NormalizedEvent { session_id, ..ev })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_permission_modes() {
        assert_eq!(map_approval_mode("plan"), "plan");
        assert_eq!(map_approval_mode("auto"), "auto");
        assert_eq!(map_approval_mode("accept-edits"), "auto-edit");
        assert_eq!(map_approval_mode("bypass"), "yolo");
    }

    #[test]
    fn builds_launch_and_resume_argv() {
        let a = QwenAdapter;
        let dir = Path::new("/home/u/.workbench/runs/r1");
        let launch = a.launch_argv(&LaunchReq {
            prompt: "do it",
            permission_mode: "bypass",
            cwd: "/repo",
            model: None,
            effort: None,
            session_id: Some("550e8400-e29b-41d4-a716-446655440000"),
            run_dir: Some(dir),
        });
        assert_eq!(
            launch,
            vec![
                "qwen",
                "--session-id",
                "550e8400-e29b-41d4-a716-446655440000",
                "--approval-mode",
                "yolo",
                "--json-file",
                "/home/u/.workbench/runs/r1/qwen-events.jsonl",
                "--input-file",
                "/home/u/.workbench/runs/r1/qwen-input.jsonl",
                "-i",
                "do it",
            ]
        );
        let resume = a.resume_argv(&ResumeReq {
            session_id: "s1",
            permission_mode: "auto",
            cwd: "/repo",
            model: None,
            effort: None,
            prompt: Some("next"),
            run_dir: None,
        });
        assert_eq!(resume, vec!["qwen", "--resume", "s1", "--approval-mode", "auto", "-i", "next"]);
    }

    #[test]
    fn model_flag_on_launch_and_resume_effort_stays_out_of_argv() {
        let a = QwenAdapter;
        let launch = a.launch_argv(&LaunchReq {
            prompt: "p",
            permission_mode: "plan",
            cwd: "/repo",
            model: Some("qwen3-coder-plus"),
            effort: Some("high"),
            session_id: None,
            run_dir: None,
        });
        assert_eq!(launch, vec!["qwen", "--approval-mode", "plan", "-m", "qwen3-coder-plus", "-i", "p"]);
        let resume = a.resume_argv(&ResumeReq {
            session_id: "s1",
            permission_mode: "plan",
            cwd: "/repo",
            model: Some("m"),
            effort: Some("low"),
            prompt: None,
            run_dir: None,
        });
        assert_eq!(resume, vec!["qwen", "--resume", "s1", "--approval-mode", "plan", "-m", "m"]);
    }

    #[test]
    fn system_settings_carry_the_effort_over_an_existing_file() {
        assert_eq!(system_settings_json(None, "high"), json!({ "model": { "reasoningEffort": "high" } }));
        let base = r#"{"theme":"x","model":{"name":"a","reasoningEffort":"low"}}"#;
        assert_eq!(
            system_settings_json(Some(base), "max"),
            json!({ "theme": "x", "model": { "name": "a", "reasoningEffort": "max" } })
        );
        assert_eq!(system_settings_json(Some("not json"), "low"), json!({ "model": { "reasoningEffort": "low" } }));
        let dir = tempfile::TempDir::new().unwrap();
        let path = write_system_settings(dir.path(), None, "medium").unwrap();
        assert!(path.ends_with("qwen-system-settings.json"));
        let written: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(written["model"]["reasoningEffort"], "medium");
    }

    #[test]
    fn approval_card_answers_through_the_input_file() {
        let a = QwenAdapter;
        let pq = PendingQuestion {
            source: "qwen_approval".to_string(),
            question: "Qwen Code wants to run `run_shell_command`. Approve?".to_string(),
            options: vec![],
            raw: Some(json!({ "request_id": "req-7", "tool_name": "run_shell_command" })),
            ..Default::default()
        };
        let (file, cmd) = a.control_reply(&pq, &[0]).unwrap();
        assert_eq!(file, "qwen-input.jsonl");
        assert_eq!(cmd, json!({ "type": "confirmation_response", "request_id": "req-7", "allowed": true }));
        let (_, cmd) = a.control_reply(&pq, &[1]).unwrap();
        assert_eq!(cmd["allowed"], json!(false));
        // Anything else is answered through the PTY.
        let other = PendingQuestion { source: "ask_user_question".to_string(), ..Default::default() };
        assert!(a.control_reply(&other, &[0]).is_none());
    }

    #[test]
    fn sanitizes_cwd_like_qwen_does() {
        assert_eq!(sanitize_cwd("/Users/siam"), "-Users-siam");
        assert_eq!(sanitize_cwd("/Users/siam/My Project"), "-Users-siam-My-Project");
        assert_eq!(sanitize_cwd("/a/b/../c"), "-a-c");
    }

    #[test]
    fn parses_dual_output_events() {
        let start = parse_event(
            r#"{"type":"system","subtype":"session_start","session_id":"s1","data":{"session_id":"s1","cwd":"/repo","protocol_version":2}}"#,
        )
        .unwrap();
        assert_eq!(start.event_type, "init");
        assert_eq!(start.payload["cwd"], json!("/repo"));

        let text = parse_event(
            r#"{"type":"assistant","session_id":"s1","message":{"role":"assistant","model":"qwen3-coder","content":[{"type":"text","text":"Hello"}]}}"#,
        )
        .unwrap();
        assert_eq!(text.event_type, "assistant");
        assert_eq!(text.payload["text"], json!("Hello"));

        let tools = parse_event(
            r#"{"type":"assistant","session_id":"s1","message":{"content":[{"type":"tool_use","id":"t1","name":"replace","input":{"target":"f.ts"}}]}}"#,
        )
        .unwrap();
        assert_eq!(tools.event_type, "tool_use");

        let ask = parse_event(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"ask_user_question","input":{"questions":[{"question":"Which db?","header":"DB","options":[{"label":"SQLite","description":"local"},{"label":"Postgres","description":"server"}]}]}}]}}"#,
        )
        .unwrap();
        assert_eq!(ask.event_type, "question");
        assert_eq!(ask.pending_question.as_ref().unwrap().source, "AskUserQuestion");

        let approval = parse_event(
            r#"{"type":"control_request","request_id":"req-1","request":{"subtype":"can_use_tool","tool_name":"run_shell_command","tool_use_id":"t3","input":{"command":"ls"}}}"#,
        )
        .unwrap();
        assert_eq!(approval.event_type, "question");
        let pq = approval.pending_question.unwrap();
        assert_eq!(pq.source, "qwen_approval");
        assert_eq!(pq.raw.as_ref().unwrap()["request_id"], json!("req-1"));
        assert_eq!(pq.options.len(), 2);

        let decided = parse_event(
            r#"{"type":"control_response","response":{"subtype":"success","request_id":"req-1","response":{"allowed":true}}}"#,
        )
        .unwrap();
        assert_eq!(decided.event_type, "user_reply");

        let result = parse_event(
            r#"{"type":"result","subtype":"success","session_id":"s1","is_error":false,"result":"done","duration_ms":10,"num_turns":2}"#,
        )
        .unwrap();
        assert_eq!(result.event_type, "result");
        assert_eq!(result.is_terminal_success, Some(true));

        assert!(parse_event(r#"{"type":"stream_event","event":{"type":"content_block_delta"}}"#).is_none());
        assert!(parse_event("not json").is_some()); // rendered as a log line
    }

    /// qwen gates its own `ask_user_question` behind a `can_use_tool` control request right
    /// after the tool_use. That request must not replace the real question card with a bare
    /// Allow/Deny one: Allow carries no answers ("No valid answers were provided").
    #[test]
    fn ask_user_question_approval_keeps_the_question_card() {
        let input = r#"{"questions":[{"question":"How should I proceed?","header":"Next step","options":[{"label":"Run full review instead (Recommended)","description":"review"},{"label":"Stop here","description":"end"}],"multiSelect":false}]}"#;
        let ask = parse_event(&format!(
            r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","id":"call_1","name":"ask_user_question","input":{input}}}]}}}}"#
        ))
        .unwrap();
        assert_eq!(ask.pending_question.as_ref().unwrap().question, "How should I proceed?");
        let gate = parse_event(&format!(
            r#"{{"type":"control_request","request_id":"req-9","request":{{"subtype":"can_use_tool","tool_name":"ask_user_question","tool_use_id":"call_1","input":{input},"permission_suggestions":[{{"type":"allow","label":"Allow"}}]}}}}"#
        ));
        assert!(
            gate.as_ref().and_then(|e| e.pending_question.as_ref()).is_none(),
            "the approval gate replaced the question card: {:?}",
            gate.and_then(|e| e.pending_question).map(|pq| pq.question)
        );
    }

    #[test]
    fn parses_session_jsonl_fallback() {
        let user = parse_session_line(
            r#"{"type":"user","sessionId":"s1","message":{"role":"user","parts":[{"text":"hi"}]}}"#,
        );
        assert!(user.is_none(), "the prompt echo is skipped");
        let asst = parse_session_line(
            r#"{"type":"assistant","sessionId":"s1","message":{"role":"model","parts":[{"text":"thinking hard","thought":true},{"text":"Done"}]}}"#,
        )
        .unwrap();
        assert_eq!(asst.event_type, "assistant");
        assert_eq!(asst.payload["text"], json!("Done"));
        let call = parse_session_line(
            r#"{"type":"assistant","sessionId":"s1","message":{"role":"model","parts":[{"functionCall":{"name":"read_file","args":{"path":"a.ts"}}}]}}"#,
        )
        .unwrap();
        assert_eq!(call.event_type, "tool_use");
        let resp = parse_session_line(
            r#"{"type":"user","sessionId":"s1","message":{"role":"user","parts":[{"functionResponse":{"name":"read_file","response":{"output":"ok"}}}]}}"#,
        )
        .unwrap();
        assert_eq!(resp.event_type, "tool_result");
        assert!(parse_session_line(r#"{"type":"system","subtype":"ui_telemetry","systemPayload":{}}"#).is_none());
    }

    #[tokio::test]
    async fn tail_resets_the_cursor_when_the_file_was_replaced() {
        let tmp = tempfile::TempDir::new().unwrap();
        let path = tmp.path().join("events.jsonl");
        std::fs::write(&path, "{\"type\":\"result\",\"is_error\":false}\n").unwrap();
        let (events, cursor) = tail_lines(&path, 0, parse_event).await.unwrap().unwrap();
        assert_eq!(events.len(), 1);
        assert!(cursor > 0);
        // A fresh launch truncates the file: a shorter one means the stale cursor restarts at 0.
        std::fs::write(&path, "{\"type\":\"result\"}\n").unwrap();
        let (events, cursor) = tail_lines(&path, cursor, parse_event).await.unwrap().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(cursor, 18);
    }
}