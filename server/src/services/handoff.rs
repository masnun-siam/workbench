//! Midpoint handoff: serializes an existing run's original prompt and conversation history into
//! a continuation prompt for a new run on another engine.
//!
//! Prompts within `INLINE_PROMPT_LIMIT_BYTES` are passed directly to the new agent. Larger
//! transcripts are written to `<run_dir>/handoff.md` and `sent_prompt` points the agent at that
//! file so CLI `ARG_MAX` limits are never exceeded.

use std::path::Path;

use serde_json::Value;

use crate::models::{PendingQuestion, RunEventRecord, RunRecord};

/// Maximum byte length of a handoff prompt passed inline on the agent CLI.
pub const INLINE_PROMPT_LIMIT_BYTES: usize = 48 * 1024;

/// Per-tool-result / tool-input character cap so a single huge file dump does not drown the prompt.
const MAX_TOOL_TEXT_CHARS: usize = 4_000;

#[derive(Debug, Clone)]
pub struct HandoffPrompt {
    /// Full Markdown handoff stored on `runs.prompt` (and shown in the run timeline).
    pub prompt: String,
    /// Short pointer prompt sent to the agent when `prompt` spilled to `handoff.md`.
    pub sent_prompt: Option<String>,
}

/// Builds the full handoff prompt and, if it exceeds `INLINE_PROMPT_LIMIT_BYTES`, spills it to
/// `~/.workbench/runs/<new_run_id>/handoff.md` and returns a short `sent_prompt` pointing to it.
pub fn prepare_handoff(
    new_run_id: &str,
    source: &RunRecord,
    events: &[RunEventRecord],
    note: Option<&str>,
) -> std::io::Result<HandoffPrompt> {
    let full = build_handoff_markdown(source, events, note);
    let dir = super::adapters::run_dir(new_run_id);
    prepare_handoff_with_limit(dir.as_deref(), full, &source.engine, note, INLINE_PROMPT_LIMIT_BYTES)
}

pub fn prepare_handoff_with_limit(
    run_dir: Option<&Path>,
    full: String,
    source_engine: &str,
    note: Option<&str>,
    inline_limit: usize,
) -> std::io::Result<HandoffPrompt> {
    if full.len() <= inline_limit {
        return Ok(HandoffPrompt {
            prompt: full,
            sent_prompt: None,
        });
    }
    let Some(dir) = run_dir else {
        return Ok(HandoffPrompt {
            prompt: full,
            sent_prompt: None,
        });
    };
    std::fs::create_dir_all(dir)?;
    let path = dir.join("handoff.md");
    std::fs::write(&path, &full)?;
    let engine_label = super::adapters::get(source_engine)
        .map(|a| a.label())
        .unwrap_or(source_engine);
    let mut short = format!(
        "You are continuing a previous {engine_label} session from a midpoint. \
         Read the full original prompt and conversation history in {} and continue the task from where it left off \
         without redoing already-completed work.",
        path.display()
    );
    if let Some(n) = note.map(str::trim).filter(|s| !s.is_empty()) {
        short.push_str("\n\nAdditional instructions: ");
        short.push_str(n);
    }
    Ok(HandoffPrompt {
        prompt: full,
        sent_prompt: Some(short),
    })
}

/// Renders the source run's original prompt and full conversation history as a Markdown prompt.
pub fn build_handoff_markdown(
    source: &RunRecord,
    events: &[RunEventRecord],
    note: Option<&str>,
) -> String {
    let engine_label = super::adapters::get(&source.engine)
        .map(|a| a.label())
        .unwrap_or(&source.engine);

    let mut out = String::new();
    out.push_str(&format!(
        "You are continuing a previous coding session that was started with {engine_label} (`{}`) \
         and is now being handed off to you at a midpoint in `{}`.\n\n\
         Review the original prompt and full conversation history below, inspect the current workspace \
         and git state if needed, and continue the task from where the previous agent left off. \
         Do not redo work that has already been completed.\n\n",
        source.engine, source.repo_path
    ));

    out.push_str("# Original Prompt\n\n");
    out.push_str(source.prompt.trim());
    out.push_str("\n\n# Conversation So Far\n\n");

    let mut sections: Vec<String> = Vec::new();
    for ev in events {
        if let Some(rendered) = render_event(&ev.event_type, &ev.payload_json) {
            sections.push(rendered);
        }
    }
    if sections.is_empty() {
        out.push_str("_No conversation turns recorded yet._\n");
    } else {
        out.push_str(&sections.join("\n\n"));
        out.push('\n');
    }

    if let Some(pq) = source
        .pending_question_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<PendingQuestion>(s).ok())
    {
        out.push_str("\n# Pending Question (Unanswered)\n\n");
        out.push_str("The previous agent paused waiting for an answer to:\n\n");
        out.push_str(pq.question.trim());
        if !pq.options.is_empty() {
            out.push('\n');
            for opt in &pq.options {
                if let Some(desc) = opt.description.as_deref().filter(|d| !d.trim().is_empty()) {
                    out.push_str(&format!("- **{}**: {}\n", opt.label.trim(), desc.trim()));
                } else {
                    out.push_str(&format!("- {}\n", opt.label.trim()));
                }
            }
        } else {
            out.push('\n');
        }
    }

    if let Some(n) = note.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("\n# Additional Instructions\n\n");
        out.push_str(n);
        out.push('\n');
    }

    out.push_str("\n---\n\nContinue the task from this point.\n");
    out
}

fn render_event(event_type: &str, payload_json: &str) -> Option<String> {
    let p: Value = serde_json::from_str(payload_json).unwrap_or(Value::Null);
    match event_type {
        "user_reply" => {
            let text = p.get("text").and_then(Value::as_str)?.trim();
            if text.is_empty() {
                return None;
            }
            Some(format!("## User\n\n{text}"))
        }
        "assistant" | "assistant_delta" => {
            let text = p.get("text").and_then(Value::as_str)?.trim();
            if text.is_empty() {
                return None;
            }
            Some(format!("## Assistant\n\n{text}"))
        }
        "tool_use" => {
            let mut lines: Vec<String> = Vec::new();
            if let Some(text) = p.get("text").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                lines.push(text.to_string());
            }
            if let Some(tools) = p.get("tools").and_then(Value::as_array) {
                for t in tools {
                    let name = t.get("name").and_then(Value::as_str).unwrap_or("tool");
                    let input = t.get("input").map(|v| v.to_string()).unwrap_or_default();
                    let clipped = clip_chars(&input, MAX_TOOL_TEXT_CHARS);
                    lines.push(format!("- **{name}**: `{clipped}`"));
                }
            }
            if lines.is_empty() {
                return None;
            }
            Some(format!("## Tool Call\n\n{}", lines.join("\n")))
        }
        "tool_result" => {
            let results = p.get("results").and_then(Value::as_array)?;
            let mut parts: Vec<String> = Vec::new();
            for r in results {
                let is_err = r.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                let text = extract_tool_result_text(r.get("content").unwrap_or(&Value::Null));
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let clipped = clip_chars(trimmed, MAX_TOOL_TEXT_CHARS);
                if is_err {
                    parts.push(format!("**Error:**\n```\n{clipped}\n```"));
                } else {
                    parts.push(format!("```\n{clipped}\n```"));
                }
            }
            if parts.is_empty() {
                return None;
            }
            Some(format!("## Tool Result\n\n{}", parts.join("\n\n")))
        }
        "question" => {
            let q = p.get("question").and_then(Value::as_str)?.trim();
            if q.is_empty() {
                return None;
            }
            let mut s = format!("## Question to User\n\n{q}");
            if let Some(opts) = p.get("options").and_then(Value::as_array) {
                for o in opts {
                    if let Some(label) = o.get("label").and_then(Value::as_str) {
                        s.push_str(&format!("\n- {label}"));
                    }
                }
            }
            Some(s)
        }
        "error" => {
            let msg = p
                .get("message")
                .or_else(|| p.get("text"))
                .and_then(Value::as_str)?
                .trim();
            if msg.is_empty() {
                return None;
            }
            Some(format!("## Error\n\n{msg}"))
        }
        _ => None,
    }
}

fn extract_tool_result_text(content: &Value) -> String {
    match content {
        Value::String(s) => {
            if s.starts_with("data:image/") {
                "[image omitted]".to_string()
            } else {
                s.clone()
            }
        }
        Value::Array(items) => {
            let mut out: Vec<String> = Vec::new();
            for item in items {
                match item {
                    Value::String(s) => {
                        if s.starts_with("data:image/") {
                            out.push("[image omitted]".to_string());
                        } else if !s.trim().is_empty() {
                            out.push(s.clone());
                        }
                    }
                    Value::Object(map) => {
                        let kind = map.get("type").and_then(Value::as_str).unwrap_or("");
                        if kind == "image" || kind == "image_url" || map.contains_key("source") {
                            out.push("[image omitted]".to_string());
                        } else if let Some(t) = map.get("text").and_then(Value::as_str) {
                            if !t.trim().is_empty() {
                                out.push(t.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
            out.join("\n")
        }
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn clip_chars(s: &str, max_chars: usize) -> String {
    let total = s.chars().count();
    if total <= max_chars {
        return s.to_string();
    }
    let head: String = s.chars().take(max_chars).collect();
    format!("{head}\n… (truncated {} chars)", total - max_chars)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{QuestionOption};
    use crate::services::runner::make_run_record;
    use serde_json::json;
    use tempfile::TempDir;

    fn sample_run() -> RunRecord {
        make_run_record(
            None,
            "/tmp/repo".into(),
            None,
            "Fix login bug".into(),
            "Fix the login redirect bug in auth.rs".into(),
            "claude".into(),
            "accept-edits".into(),
            None,
            None,
            None,
            false,
        )
    }

    fn ev(seq: i64, event_type: &str, payload: Value) -> RunEventRecord {
        RunEventRecord {
            id: seq,
            run_id: "r1".into(),
            seq,
            event_type: event_type.into(),
            payload_json: payload.to_string(),
            raw_json: None,
            created_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    #[test]
    fn builds_full_conversation_and_filters_noise() {
        let mut run = sample_run();
        run.pending_question_json = Some(
            serde_json::to_string(&PendingQuestion {
                source: "AskUserQuestion".into(),
                question: "Should we also update tests?".into(),
                options: vec![
                    QuestionOption { label: "Yes".into(), description: Some("Update unit tests".into()) },
                    QuestionOption { label: "No".into(), description: None },
                ],
                multi_select: false,
                raw: None,
                questions: vec![],
                current: 0,
            })
            .unwrap(),
        );

        let events = vec![
            ev(1, "user_prompt", json!({ "prompt": "Fix the login redirect bug in auth.rs" })),
            ev(2, "thinking", json!({ "text": "secret thoughts" })),
            ev(3, "terminal_started", json!({ "terminal": "t1" })),
            ev(4, "assistant", json!({ "text": "I will inspect auth.rs first." })),
            ev(5, "tool_use", json!({ "tools": [{ "name": "read_file", "input": { "path": "auth.rs" } }] })),
            ev(
                6,
                "tool_result",
                json!({
                    "results": [
                        {
                            "is_error": false,
                            "content": [
                                { "type": "text", "text": "fn login() {}" },
                                { "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": "iVBORw0KGgo=" } }
                            ]
                        }
                    ]
                }),
            ),
            ev(7, "user_reply", json!({ "text": "Also check middleware.rs" })),
        ];

        let md = build_handoff_markdown(&run, &events, Some("Focus on middleware.rs next."));
        assert!(md.contains("Claude Code (`claude`)"));
        assert!(md.contains("# Original Prompt\n\nFix the login redirect bug in auth.rs"));
        assert!(md.contains("## Assistant\n\nI will inspect auth.rs first."));
        assert!(md.contains("## Tool Call\n\n- **read_file**:"));
        assert!(md.contains("fn login() {}"));
        assert!(md.contains("[image omitted]"));
        assert!(!md.contains("iVBORw0KGgo="));
        assert!(!md.contains("secret thoughts"));
        assert!(md.contains("## User\n\nAlso check middleware.rs"));
        assert!(md.contains("# Pending Question (Unanswered)"));
        assert!(md.contains("Should we also update tests?"));
        assert!(md.contains("# Additional Instructions\n\nFocus on middleware.rs next."));
        assert!(md.ends_with("Continue the task from this point.\n"));
    }

    #[test]
    fn truncates_huge_tool_output() {
        let run = sample_run();
        let big = "x".repeat(MAX_TOOL_TEXT_CHARS + 250);
        let events = vec![ev(
            1,
            "tool_result",
            json!({ "results": [{ "is_error": false, "content": big }] }),
        )];
        let md = build_handoff_markdown(&run, &events, None);
        assert!(md.contains("… (truncated 250 chars)"));
    }

    #[test]
    fn spills_to_handoff_md_when_over_limit() {
        let tmp = TempDir::new().unwrap();
        let full = "a".repeat(200);
        let inline = prepare_handoff_with_limit(Some(tmp.path()), full.clone(), "claude", None, 500).unwrap();
        assert!(inline.sent_prompt.is_none());
        assert!(!tmp.path().join("handoff.md").exists());

        let spilled = prepare_handoff_with_limit(
            Some(tmp.path()),
            full.clone(),
            "claude",
            Some("Check tests"),
            100,
        )
        .unwrap();
        assert_eq!(spilled.prompt, full);
        let sent = spilled.sent_prompt.expect("should spill to handoff.md");
        assert!(sent.contains("handoff.md"));
        assert!(sent.contains("Additional instructions: Check tests"));
        assert_eq!(std::fs::read_to_string(tmp.path().join("handoff.md")).unwrap(), full);
    }
}
