use std::path::Path;

use async_trait::async_trait;
use serde_json::{json, Value};

use crate::{
    models::{PendingQuestion, QuestionItem, QuestionOption},
    services::transcript,
};

use crate::services::hosts::{self, HostCtx};
use super::{claude_permission, AgentAdapter, Capabilities, LaunchReq, NormalizedEvent, PollCtx, PollOutcome, ResumeReq, SkillDelivery};

/// Claude Code: runs skills natively and appends JSONL to `~/.claude/projects/...`.
pub struct ClaudeAdapter;

#[async_trait]
impl AgentAdapter for ClaudeAdapter {
    fn id(&self) -> &'static str {
        "claude"
    }
    fn label(&self) -> &'static str {
        "Claude Code"
    }
    fn binary(&self) -> &'static str {
        "claude"
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities { usage: true, models: true, custom_model: true, efforts: super::CLAUDE_EFFORTS }
    }
    fn skill_delivery(&self) -> SkillDelivery {
        SkillDelivery::Native
    }
    fn idle_nudge_default(&self) -> String {
        crate::models::default_idle_nudge_prompt()
    }
    fn terminal_argv(&self) -> Vec<String> {
        vec!["claude".into(), "--permission-mode".into(), "auto".into()]
    }
    fn assigns_session_id(&self) -> bool {
        true
    }
    fn initial_cursor(&self) -> i64 {
        0
    }

    fn launch_argv(&self, req: &LaunchReq) -> Vec<String> {
        let mut argv: Vec<String> =
            vec!["claude".into(), "--permission-mode".into(), map_permission_mode(req.permission_mode).into()];
        if let Some(sid) = req.session_id {
            argv.push("--session-id".into());
            argv.push(sid.into());
        }
        question_hook_args(&mut argv, req.run_dir);
        model_effort_args(&mut argv, req.model, req.effort);
        argv.push(req.prompt.into());
        argv
    }

    fn resume_argv(&self, req: &ResumeReq) -> Vec<String> {
        let mut argv: Vec<String> = vec![
            "claude".into(),
            "--resume".into(),
            req.session_id.into(),
            "--permission-mode".into(),
            map_permission_mode(req.permission_mode).into(),
        ];
        question_hook_args(&mut argv, req.run_dir);
        model_effort_args(&mut argv, req.model, req.effort);
        if let Some(p) = req.prompt.filter(|p| !p.trim().is_empty()) {
            argv.push(p.into());
        }
        argv
    }

    async fn prepare_launch(&self, run_dir: &Path) -> anyhow::Result<()> {
        write_question_plugin(run_dir)?;
        claude_permission::reset(run_dir)?;
        // A question the previous terminal left open is gone with it.
        match std::fs::remove_file(run_dir.join(QUESTION_FILE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    async fn transcript_end(&self, engine: &str, cwd: &str, session_id: &str, host: Option<&HostCtx>) -> i64 {
        if let Some(h) = host {
            let path = transcript::claude_remote_transcript_path(&h.home, cwd, session_id);
            return hosts::remote_file_len(&h.name, &path).await.map(|n| n as i64).unwrap_or(0);
        }
        transcript::claude_transcript_path(engine, cwd, session_id)
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len() as i64)
            .unwrap_or(0)
    }

    /// The cursor is a byte offset into the session's JSONL file; only whole lines are read.
    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>> {
        let run = ctx.run;
        let cursor = ctx.cursor;
        let Some(sid) = run.provider_session_id.as_deref() else { return Ok(None) };
        let buf = if let Some(h) = ctx.host {
            let path = transcript::claude_remote_transcript_path(&h.home, &run.repo_path, sid);
            match hosts::remote_read_bytes_from(&h.name, &path, cursor.max(0) as u64, REMOTE_READ_MAX).await {
                Ok(b) => b,
                // No file yet (the session has not written), or the machine is unreachable.
                Err(_) => return Ok(None),
            }
        } else {
            let Some(path) = transcript::claude_transcript_path(&run.engine, &run.repo_path, sid) else { return Ok(None) };
            let len = tokio::fs::metadata(&path).await?.len() as i64;
            if len <= cursor {
                return Ok(None);
            }
            use tokio::io::{AsyncReadExt, AsyncSeekExt};
            let mut f = tokio::fs::File::open(&path).await?;
            f.seek(std::io::SeekFrom::Start(cursor as u64)).await?;
            let mut buf = Vec::with_capacity((len - cursor) as usize);
            f.take((len - cursor) as u64).read_to_end(&mut buf).await?;
            buf
        };
        Ok(outcome_from_bytes(&buf, cursor, ctx.sent_prompt))
    }

    async fn take_question(&self, ctx: &PollCtx<'_>) -> Option<PendingQuestion> {
        if let Some(h) = ctx.host {
            let path = format!("{}/{QUESTION_FILE}", hosts::remote_run_dir(&h.home, &ctx.run.id));
            let script = "[ -f \"$1\" ] && cat \"$1\" && rm -f \"$1\"";
            let out = hosts::remote_exec(&h.name, None, &["sh", "-c", script, "sh", &path], 20).await.ok()?;
            return if out.ok() { question_from_hook(out.text().as_bytes()) } else { None };
        }
        take_question_file(&super::run_dir(&ctx.run.id)?)
    }
}

/// Claude Code (2.1.358+) writes an AskUserQuestion to its transcript only once it is answered,
/// so a run also loads a small plugin whose PreToolUse hook drops the question in the run dir.
/// (A plugin, not `--settings`: cc-profile refuses that flag for profiles with an endpoint.)
const QUESTION_PLUGIN_DIR: &str = "claude-plugin";
const QUESTION_FILE: &str = "question.json";

fn question_hook_args(argv: &mut Vec<String>, run_dir: Option<&Path>) {
    if let Some(dir) = run_dir {
        argv.extend(["--plugin-dir".into(), dir.join(QUESTION_PLUGIN_DIR).to_string_lossy().into_owned()]);
    }
}

fn write_question_plugin(run_dir: &Path) -> anyhow::Result<()> {
    let root = run_dir.join(QUESTION_PLUGIN_DIR);
    std::fs::create_dir_all(root.join(".claude-plugin"))?;
    std::fs::create_dir_all(root.join("hooks"))?;
    let manifest = json!({
        "name": "workbench-run",
        "version": "1.0.0",
        "description": "Shows this run's open questions in Workbench",
    });
    // Relative to the plugin, so the copy on another machine works unchanged. Written aside and
    // renamed: Workbench never reads half a question. Never fails, so it cannot block the tool.
    let command = format!(
        "d=\"${{CLAUDE_PLUGIN_ROOT}}/..\"; cat > \"$d/{QUESTION_FILE}.tmp\" && mv -f \"$d/{QUESTION_FILE}.tmp\" \"$d/{QUESTION_FILE}\" || true"
    );
    let hooks = json!({ "hooks": { "PreToolUse": [{
        "matcher": "AskUserQuestion",
        "hooks": [{ "type": "command", "command": command, "timeout": 5 }],
    }], "PermissionRequest": [{
        "matcher": "",
        "hooks": [{
            "type": "command",
            "command": "sh \"${CLAUDE_PLUGIN_ROOT}/permission.sh\"",
            "timeout": claude_permission::HOOK_TIMEOUT_SECS,
        }],
    }] } });
    std::fs::write(root.join("permission.sh"), claude_permission::HOOK_SCRIPT)?;
    std::fs::write(root.join(".claude-plugin/plugin.json"), manifest.to_string())?;
    std::fs::write(root.join("hooks/hooks.json"), hooks.to_string())?;
    Ok(())
}

fn take_question_file(run_dir: &Path) -> Option<PendingQuestion> {
    let path = run_dir.join(QUESTION_FILE);
    let bytes = std::fs::read(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    question_from_hook(&bytes)
}

/// The question in a PreToolUse hook's input, tagged with the tool call that will answer it.
fn question_from_hook(bytes: &[u8]) -> Option<PendingQuestion> {
    let val: Value = serde_json::from_slice(bytes).ok()?;
    if val.get("tool_name").and_then(Value::as_str) != Some("AskUserQuestion") {
        return None;
    }
    let mut pq = extract_ask_user_question(val.get("tool_input")?)?;
    if let (Some(Value::Object(raw)), Some(id)) = (pq.raw.as_mut(), val.get("tool_use_id")) {
        raw.insert("_tool_use_id".to_string(), id.clone());
    }
    Some(pq)
}

/// Most bytes read from a remote transcript per poll.
const REMOTE_READ_MAX: usize = 4 * 1024 * 1024;

/// Whole lines of `buf` (read from byte `cursor`) as events; the cursor moves past the last
/// complete line only.
fn outcome_from_bytes(buf: &[u8], cursor: i64, sent_prompt: &str) -> Option<PollOutcome> {
    let last_nl = buf.iter().rposition(|b| *b == b'\n')?;
    let complete = &buf[..=last_nl];
    let mut events = Vec::new();
    for line in complete.split(|b| *b == b'\n') {
        let Ok(line) = std::str::from_utf8(line) else { continue };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(ev) = transcript::map_claude_line(line, sent_prompt) {
            events.push((ev, Some(line.to_string())));
        }
    }
    Some(PollOutcome { session_id: None, events, cursor: cursor + complete.len() as i64 })
}

/// `--model <id> --effort <v>` for whatever is set.
fn model_effort_args(argv: &mut Vec<String>, model: Option<&str>, effort: Option<&str>) {
    if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
        argv.extend(["--model".into(), m.into()]);
    }
    if let Some(e) = effort.filter(|e| !e.trim().is_empty()) {
        argv.extend(["--effort".into(), e.into()]);
    }
}

pub fn map_permission_mode(mode: &str) -> &'static str {
    match mode {
        "auto" => "auto",
        "plan" => "plan",
        "bypassPermissions" | "bypass" => "bypassPermissions",
        "dontAsk" => "dontAsk",
        "manual" => "manual",
        _ => "acceptEdits",
    }
}

pub fn parse_line(line: &str) -> NormalizedEvent {
    let trimmed = line.trim();
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return NormalizedEvent {
            event_type: "log".to_string(),
            payload: json!({ "text": trimmed }),
            session_id: None,
            pending_question: None,
            is_terminal_success: None,
        };
    };

    let session_id = val
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("unknown");

    match msg_type {
        "system" => {
            let subtype = val
                .get("subtype")
                .and_then(|v| v.as_str())
                .unwrap_or("system");
            if subtype == "init" {
                NormalizedEvent {
                    event_type: "init".to_string(),
                    payload: json!({
                        "session_id": session_id,
                        "model": val.get("model"),
                        "cwd": val.get("cwd"),
                        "permission_mode": val.get("permissionMode"),
                    }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                }
            } else {
                NormalizedEvent {
                    event_type: "system".to_string(),
                    payload: json!({ "subtype": subtype, "hook_name": val.get("hook_name") }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                }
            }
        }
        "assistant" => {
            let mut texts = Vec::new();
            let mut tool_uses = Vec::new();
            let mut thinking_len = 0usize;
            let mut pending_question: Option<PendingQuestion> = None;

            if let Some(blocks) = val
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            {
                for block in blocks {
                    let btype = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    match btype {
                        "text" => {
                            if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                                texts.push(t.to_string());
                            }
                        }
                        "thinking" => {
                            if let Some(t) = block.get("thinking").and_then(|v| v.as_str()) {
                                thinking_len += t.len();
                            }
                        }
                        "tool_use" => {
                            let name = block
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("tool");
                            let input = block.get("input").cloned().unwrap_or(Value::Null);
                            if name == "AskUserQuestion" {
                                pending_question = extract_ask_user_question(&input);
                            }
                            tool_uses.push(json!({
                                "id": block.get("id"),
                                "name": name,
                                "input": input,
                            }));
                        }
                        _ => {}
                    }
                }
            }

            if let Some(pq) = pending_question {
                return NormalizedEvent {
                    event_type: "question".to_string(),
                    payload: json!({
                        "question": pq.question,
                        "options": pq.options,
                        "questions": pq.questions,
                        "tool_uses": tool_uses,
                    }),
                    session_id,
                    pending_question: Some(pq),
                    is_terminal_success: None,
                };
            }

            if !tool_uses.is_empty() {
                return NormalizedEvent {
                    event_type: "tool_use".to_string(),
                    payload: json!({
                        "tools": tool_uses,
                        "text": texts.join("\n"),
                    }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                };
            }

            if !texts.is_empty() {
                return NormalizedEvent {
                    event_type: "assistant".to_string(),
                    payload: json!({
                        "text": texts.join("\n"),
                        "message_id": val.get("message").and_then(|m| m.get("id")),
                    }),
                    session_id,
                    pending_question: None,
                    is_terminal_success: None,
                };
            }

            NormalizedEvent {
                event_type: "thinking".to_string(),
                payload: json!({ "chars": thinking_len }),
                session_id,
                pending_question: None,
                is_terminal_success: None,
            }
        }
        "user" => {
            let mut results = Vec::new();
            if let Some(blocks) = val
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            {
                for block in blocks {
                    if block.get("type").and_then(|v| v.as_str()) == Some("tool_result") {
                        results.push(json!({
                            "tool_use_id": block.get("tool_use_id"),
                            "is_error": block.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false),
                            "content": block.get("content"),
                        }));
                    }
                }
            }
            NormalizedEvent {
                event_type: "tool_result".to_string(),
                payload: json!({ "results": results }),
                session_id,
                pending_question: None,
                is_terminal_success: None,
            }
        }
        "result" => {
            let is_error = val
                .get("is_error")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let denials = val
                .get("permission_denials")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let pending_question = if !denials.is_empty() {
                let tools_desc = denials
                    .iter()
                    .filter_map(|d| d.get("tool_name").and_then(|v| v.as_str()))
                    .collect::<Vec<_>>()
                    .join(", ");
                Some(PendingQuestion {
                    source: "permission_denial".to_string(),
                    question: format!(
                        "Claude Code needed permission for: {}. Reply to continue or approve.",
                        if tools_desc.is_empty() {
                            "requested tool action"
                        } else {
                            &tools_desc
                        }
                    ),
                    options: vec![
                        QuestionOption {
                            label: "Proceed with permission".to_string(),
                            description: Some("Resume session and allow continuing".to_string()),
                        },
                        QuestionOption {
                            label: "Skip this step".to_string(),
                            description: None,
                        },
                    ],
                    raw: Some(Value::Array(denials)),
                    ..Default::default()
                })
            } else {
                None
            };

            NormalizedEvent {
                event_type: "result".to_string(),
                payload: json!({
                    "subtype": val.get("subtype"),
                    "is_error": is_error,
                    "result": val.get("result"),
                    "duration_ms": val.get("duration_ms"),
                    "total_cost_usd": val.get("total_cost_usd"),
                    "num_turns": val.get("num_turns"),
                }),
                session_id,
                pending_question,
                is_terminal_success: Some(!is_error),
            }
        }
        other => NormalizedEvent {
            event_type: other.to_string(),
            payload: val,
            session_id,
            pending_question: None,
            is_terminal_success: None,
        },
    }
}

fn parse_options(arr: Option<&Vec<Value>>) -> Vec<QuestionOption> {
    arr.map(|arr| {
        arr.iter()
            .filter_map(|item| match item {
                Value::String(s) => Some(QuestionOption {
                    label: s.clone(),
                    description: None,
                }),
                Value::Object(obj) => obj.get("label").and_then(|v| v.as_str()).map(|lbl| {
                    QuestionOption {
                        label: lbl.to_string(),
                        description: obj
                            .get("description")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                    }
                }),
                _ => None,
            })
            .collect()
    })
    .unwrap_or_default()
}

pub(crate) fn extract_ask_user_question(input: &Value) -> Option<PendingQuestion> {
    let questions: Vec<QuestionItem> = input
        .get("questions")
        .and_then(|q| q.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|q| {
                    Some(QuestionItem {
                        question: q.get("question")?.as_str()?.to_string(),
                        header: q.get("header").and_then(|v| v.as_str()).map(String::from),
                        options: parse_options(q.get("options").and_then(|v| v.as_array())),
                        multi_select: q.get("multiSelect").and_then(Value::as_bool) == Some(true),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    if let Some(first) = questions.first().cloned() {
        return Some(PendingQuestion {
            source: "AskUserQuestion".to_string(),
            question: first.question,
            options: first.options,
            multi_select: first.multi_select,
            raw: Some(input.clone()),
            questions,
            current: 0,
        });
    }

    Some(PendingQuestion {
        source: "AskUserQuestion".to_string(),
        question: input
            .get("question")
            .and_then(|v| v.as_str())
            .unwrap_or("Agent asked a question")
            .to_string(),
        options: parse_options(input.get("options").and_then(|v| v.as_array())),
        raw: Some(input.clone()),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::hc_stub;

    /// A run on a machine: new transcript bytes come over `hc exec`, only whole lines count, and
    /// the cursor stops before a half-written line.
    #[tokio::test]
    async fn remote_poll_reads_whole_lines_through_hc() {
        let _g = hc_stub::lock().await;
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_string_lossy().to_string();
        let repo = "/srv/code/app";
        let file = std::path::PathBuf::from(transcript::claude_remote_transcript_path(&home, repo, "sid1"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let l1 = r#"{"type":"user","message":{"role":"user","content":"please add a test"}}"#;
        let l2 = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Done."}]}}"#;
        std::fs::write(&file, format!("{l1}\n{l2}\n{{\"type\":\"user\",\"mess")).unwrap();

        let mut run = crate::services::runner::make_run_record(None, repo.into(), None, "t".into(), "p".into(), "claude".into(), "plan".into(), None, None, None, false);
        run.provider_session_id = Some("sid1".into());
        let host = HostCtx { id: "h1".into(), name: "testbox".into(), home };
        let ctx = PollCtx { run: &run, cursor: 0, claimed: &[], sent_prompt: "p", host: Some(&host) };
        let out = ClaudeAdapter.poll(&ctx).await.unwrap().unwrap();
        assert_eq!(out.events.len(), 2);
        assert_eq!(out.events[0].0.event_type, "user_reply");
        assert_eq!(out.cursor, (l1.len() + l2.len() + 2) as i64);
        // Nothing new: no outcome. The end of the file is where a resumed run starts.
        let ctx = PollCtx { cursor: out.cursor, ..ctx };
        assert!(ClaudeAdapter.poll(&ctx).await.unwrap().is_none());
        let end = ClaudeAdapter.transcript_end("claude", repo, "sid1", Some(&host)).await;
        assert_eq!(end, std::fs::metadata(&file).unwrap().len() as i64);
        // Other engines have no remote reader: terminal-only.
        let q = crate::services::adapters::get("qwen").unwrap();
        assert!(q.poll(&ctx).await.unwrap().is_none());
        assert_eq!(q.transcript_end("qwen", repo, "s", Some(&host)).await, 0);
    }

    /// Runs the hook command the way Claude Code does and reads the question back, once.
    #[tokio::test]
    async fn question_hook_hands_over_the_open_question() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("it's a run");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(QUESTION_FILE), "stale").unwrap();
        ClaudeAdapter.prepare_launch(&dir).await.unwrap();
        assert!(!dir.join(QUESTION_FILE).exists());

        let argv = ClaudeAdapter.launch_argv(&LaunchReq { prompt: "hi", permission_mode: "plan", cwd: "/w", model: None, effort: None, session_id: None, run_dir: Some(&dir) });
        let root = dir.join(QUESTION_PLUGIN_DIR);
        assert_eq!(argv, ["claude", "--permission-mode", "plan", "--plugin-dir", root.to_str().unwrap(), "hi"]);

        let hooks: Value = serde_json::from_slice(&std::fs::read(root.join("hooks/hooks.json")).unwrap()).unwrap();
        let hook = &hooks["hooks"]["PreToolUse"][0];
        assert_eq!(hook["matcher"], "AskUserQuestion");
        let input = r#"{"tool_name":"AskUserQuestion","tool_use_id":"tu_1","tool_input":{"questions":[{"question":"Tea?","options":[{"label":"Yes"},{"label":"No"}]},{"question":"Milk?","options":[]}]}}"#;
        std::fs::write(tmp.path().join("in.json"), input).unwrap();
        let ok = std::process::Command::new("sh")
            .args(["-c", hook["hooks"][0]["command"].as_str().unwrap()])
            .env("CLAUDE_PLUGIN_ROOT", &root)
            .stdin(std::fs::File::open(tmp.path().join("in.json")).unwrap())
            .status()
            .unwrap();
        assert!(ok.success());

        let pq = take_question_file(&dir).unwrap();
        assert_eq!((pq.question.as_str(), pq.options.len(), pq.questions.len()), ("Tea?", 2, 2));
        assert_eq!(pq.raw.unwrap()["_tool_use_id"], "tu_1");
        assert!(take_question_file(&dir).is_none());
    }

    #[test]
    fn model_and_effort_flags_go_before_the_prompt() {
        let a = ClaudeAdapter;
        let launch = |model, effort| {
            a.launch_argv(&LaunchReq { prompt: "hi", permission_mode: "plan", cwd: "/w", model, effort, session_id: Some("s1"), run_dir: None })
        };
        let resume = |model, effort, prompt| {
            a.resume_argv(&ResumeReq { session_id: "s1", permission_mode: "plan", cwd: "/w", model, effort, prompt, run_dir: None })
        };
        assert_eq!(launch(None, None), ["claude", "--permission-mode", "plan", "--session-id", "s1", "hi"]);
        assert_eq!(
            launch(Some("opus"), Some("xhigh")),
            ["claude", "--permission-mode", "plan", "--session-id", "s1", "--model", "opus", "--effort", "xhigh", "hi"]
        );
        assert_eq!(launch(None, Some("low")), ["claude", "--permission-mode", "plan", "--session-id", "s1", "--effort", "low", "hi"]);
        assert_eq!(resume(None, None, None), ["claude", "--resume", "s1", "--permission-mode", "plan"]);
        assert_eq!(
            resume(Some("claude-opus-5-5"), Some("max"), Some("go")),
            ["claude", "--resume", "s1", "--permission-mode", "plan", "--model", "claude-opus-5-5", "--effort", "max", "go"]
        );
    }

    #[test]
    fn keeps_every_question_of_one_ask_user_question_call() {
        let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu_9","name":"AskUserQuestion","input":{"questions":[{"question":"File the follow-up?","header":"Follow-up","options":[{"label":"File it"},{"label":"Skip"}]},{"question":"Which areas?","header":"Areas","multiSelect":true,"options":[{"label":"API"},{"label":"UI"},{"label":"DB"}]}]}}]}}"#;
        let ev = parse_line(line);
        assert_eq!(ev.event_type, "question");
        assert_eq!(ev.payload["questions"].as_array().unwrap().len(), 2);
        let mut pq = ev.pending_question.unwrap();
        assert_eq!(pq.question, "File the follow-up?");
        assert!(!pq.multi_select);
        assert!(pq.advance());
        assert_eq!((pq.current, pq.question.as_str(), pq.options.len()), (1, "Which areas?", 3));
        assert!(pq.multi_select);
        assert!(!pq.advance(), "no question after the last");
    }

    #[test]
    fn parses_real_claude_init_assistant_and_result() {
        let init = r#"{"type":"system","subtype":"init","cwd":"/tmp","session_id":"4089df81-1688-4eff-a6df-7bc9cb71f21d","model":"claude-opus-5-5","permissionMode":"plan"}"#;
        let ev = parse_line(init);
        assert_eq!(ev.event_type, "init");
        assert_eq!(
            ev.session_id.as_deref(),
            Some("4089df81-1688-4eff-a6df-7bc9cb71f21d")
        );

        let asst = r#"{"type":"assistant","session_id":"4089df81-1688-4eff-a6df-7bc9cb71f21d","message":{"id":"msg_1","content":[{"type":"text","text":"PONG"}]}}"#;
        let ev2 = parse_line(asst);
        assert_eq!(ev2.event_type, "assistant");
        assert_eq!(ev2.payload.get("text").and_then(|v| v.as_str()), Some("PONG"));

        let res = r#"{"type":"result","subtype":"success","is_error":false,"result":"PONG","duration_ms":2065,"session_id":"4089df81-1688-4eff-a6df-7bc9cb71f21d"}"#;
        let ev3 = parse_line(res);
        assert_eq!(ev3.event_type, "result");
        assert_eq!(ev3.is_terminal_success, Some(true));
    }

    #[test]
    fn detects_ask_user_question_tool_use() {
        let line = r#"{"type":"assistant","session_id":"s1","message":{"content":[{"type":"tool_use","id":"tu_1","name":"AskUserQuestion","input":{"questions":[{"question":"Which database?","options":[{"label":"SQLite"},{"label":"Postgres"}]}]}}]}}"#;
        let ev = parse_line(line);
        assert_eq!(ev.event_type, "question");
        let pq = ev.pending_question.expect("pending question");
        assert_eq!(pq.question, "Which database?");
        assert_eq!(pq.options.len(), 2);
        assert_eq!(pq.options[0].label, "SQLite");
    }
}
