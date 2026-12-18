use async_trait::async_trait;
use serde_json::{json, Value};

use crate::{
    models::{PendingQuestion, QuestionItem, QuestionOption},
    services::transcript,
};

use super::{AgentAdapter, Capabilities, LaunchReq, NormalizedEvent, PollCtx, PollOutcome, ResumeReq, SkillDelivery};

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
        model_effort_args(&mut argv, req.model, req.effort);
        if let Some(p) = req.prompt.filter(|p| !p.trim().is_empty()) {
            argv.push(p.into());
        }
        argv
    }

    async fn transcript_end(&self, cwd: &str, session_id: &str) -> i64 {
        transcript::claude_transcript_path(cwd, session_id)
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len() as i64)
            .unwrap_or(0)
    }

    /// The cursor is a byte offset into the session's JSONL file; only whole lines are read.
    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>> {
        let run = ctx.run;
        let cursor = ctx.cursor;
        let Some(sid) = run.provider_session_id.as_deref() else { return Ok(None) };
        let Some(path) = transcript::claude_transcript_path(&run.repo_path, sid) else { return Ok(None) };
        let len = tokio::fs::metadata(&path).await?.len() as i64;
        if len <= cursor {
            return Ok(None);
        }
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        let mut f = tokio::fs::File::open(&path).await?;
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
            if let Some(ev) = transcript::map_claude_line(line, ctx.sent_prompt) {
                events.push((ev, Some(line.to_string())));
            }
        }
        Ok(Some(PollOutcome { session_id: None, events, cursor: cursor + complete.len() as i64 }))
    }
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
