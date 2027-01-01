//! Claude Code permission prompts as question cards. A `PermissionRequest` hook in the run's plugin
//! (`permission.sh`) writes each prompt to `<run dir>/permissions/<id>.json` and waits for
//! `<id>.answer`. An answer can therefore only reach the prompt it was written for, and the dialog in
//! the terminal keeps working. The request file exists exactly as long as the prompt can be answered.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::models::{PendingQuestion, QuestionOption};

pub const SOURCE: &str = "claude_permission";
pub const HOOK_SCRIPT: &str = include_str!("permission.sh");
/// Longest a prompt stays answerable from Workbench; after that only in the terminal.
pub const HOOK_TIMEOUT_SECS: u32 = 6 * 3600;
const DIR: &str = "permissions";

/// An empty request folder: prompts of a previous terminal are gone with it.
pub fn reset(run_dir: &Path) -> std::io::Result<()> {
    clear_all(run_dir);
    std::fs::create_dir_all(run_dir.join(DIR))
}

/// Drops every open request (their hooks then exit).
pub fn clear_all(run_dir: &Path) {
    for e in std::fs::read_dir(run_dir.join(DIR)).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(e.path());
    }
}

fn request_id(pq: &PendingQuestion) -> Option<&str> {
    let id = pq.raw.as_ref()?.get("request_id")?.as_str()?;
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_digit() || c == '-')).then_some(id)
}

fn request_file(run_dir: &Path, pq: &PendingQuestion) -> Option<PathBuf> {
    Some(run_dir.join(DIR).join(format!("{}.json", request_id(pq)?)))
}

pub fn is_open(run_dir: &Path, pq: &PendingQuestion) -> bool {
    request_file(run_dir, pq).is_some_and(|p| p.is_file())
}

pub fn clear(run_dir: &Path, pq: &PendingQuestion) {
    if let Some(p) = request_file(run_dir, pq) {
        let _ = std::fs::remove_file(p);
    }
}

/// The oldest open request as a card.
pub fn oldest(run_dir: &Path) -> Option<PendingQuestion> {
    let mut ids: Vec<(u64, String)> = std::fs::read_dir(run_dir.join(DIR))
        .ok()?
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_str()?.strip_suffix(".json")?.to_string();
            Some((id.split('-').next()?.parse().ok()?, id))
        })
        .collect();
    ids.sort();
    ids.into_iter().find_map(|(_, id)| {
        let bytes = std::fs::read(run_dir.join(DIR).join(format!("{id}.json"))).ok()?;
        card(&id, &serde_json::from_slice(&bytes).ok()?)
    })
}

fn card(id: &str, hook: &Value) -> Option<PendingQuestion> {
    let tool = hook.get("tool_name").and_then(Value::as_str)?;
    Some(PendingQuestion {
        source: SOURCE.to_string(),
        question: format!("Claude wants to use `{tool}`. Allow it?"),
        options: vec![
            QuestionOption { label: "Allow once".into(), description: None },
            QuestionOption { label: "Deny".into(), description: None },
        ],
        raw: Some(json!({ "request_id": id, "tool_name": tool, "input": hook.get("tool_input") })),
        ..Default::default()
    })
}

/// Hands the answer to the waiting hook and checks that it took it.
pub async fn answer(run_dir: &Path, pq: &PendingQuestion, allow: bool) -> anyhow::Result<()> {
    let gone = "This permission prompt is no longer open";
    let file = request_file(run_dir, pq).ok_or_else(|| anyhow::anyhow!(gone))?;
    anyhow::ensure!(file.is_file(), gone);
    let decision = if allow {
        json!({ "behavior": "allow" })
    } else {
        json!({ "behavior": "deny", "message": "The user denied this. Do not retry it; continue without it or ask." })
    };
    let out = json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } });
    let answer = file.with_extension("answer");
    let tmp = file.with_extension("answer-tmp");
    tokio::fs::write(&tmp, out.to_string()).await?;
    tokio::fs::rename(&tmp, &answer).await?;
    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        if !answer.exists() {
            return Ok(());
        }
    }
    let _ = tokio::fs::remove_file(&answer).await;
    let _ = tokio::fs::remove_file(&file).await;
    anyhow::bail!("The prompt did not take the answer; answer it in the terminal")
}

/// Id of the call this prompt is about, when `payload` (a transcript event) carries it.
pub fn tool_call_id(pq: &PendingQuestion, payload: &Value) -> Option<String> {
    let raw = pq.raw.as_ref()?;
    payload.get("tools")?.as_array()?.iter().find_map(|t| {
        let same = t.get("name") == raw.get("tool_name") && t.get("input") == raw.get("input");
        same.then(|| t.get("id")?.as_str().map(String::from)).flatten()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    fn start_hook(run_dir: &Path, input: &Value) -> std::process::Child {
        use std::io::Write;
        let script = run_dir.join("permission.sh");
        std::fs::write(&script, HOOK_SCRIPT).unwrap();
        let mut c = Command::new("sh")
            .arg(&script)
            .env("CLAUDE_PLUGIN_ROOT", run_dir.join("claude-plugin"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        c.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
        c
    }

    async fn wait_card(dir: &Path) -> PendingQuestion {
        for _ in 0..50 {
            if let Some(pq) = oldest(dir) {
                return pq;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("no request");
    }

    fn setup() -> tempfile::TempDir {
        let tmp = tempfile::TempDir::new().unwrap();
        std::fs::create_dir_all(tmp.path().join("claude-plugin")).unwrap();
        reset(tmp.path()).unwrap();
        tmp
    }

    #[tokio::test]
    async fn answers_reach_the_waiting_hook() {
        let tmp = setup();
        for (allow, want) in [(true, "allow"), (false, "deny")] {
            let child = start_hook(tmp.path(), &json!({ "tool_name": "Bash", "tool_input": { "command": "ls" } }));
            let pq = wait_card(tmp.path()).await;
            assert_eq!(pq.raw.as_ref().unwrap()["input"]["command"], "ls");
            assert!(!pq.question.contains("ls"), "the command never goes into the question text");
            answer(tmp.path(), &pq, allow).await.unwrap();
            let out: Value = serde_json::from_slice(&child.wait_with_output().unwrap().stdout).unwrap();
            assert_eq!(out["hookSpecificOutput"]["decision"]["behavior"], want);
            assert!(!is_open(tmp.path(), &pq));
            assert!(answer(tmp.path(), &pq, true).await.is_err());
        }
    }

    #[tokio::test]
    async fn a_settled_prompt_releases_its_hook_and_pickers_are_left_alone() {
        let tmp = setup();
        let child = start_hook(tmp.path(), &json!({ "tool_name": "Write", "tool_input": {} }));
        clear(tmp.path(), &wait_card(tmp.path()).await);
        assert!(child.wait_with_output().unwrap().stdout.is_empty());
        for tool in ["AskUserQuestion", "ExitPlanMode"] {
            let out = start_hook(tmp.path(), &json!({ "tool_name": tool })).wait_with_output().unwrap();
            assert!(out.stdout.is_empty() && oldest(tmp.path()).is_none());
        }
    }

    #[test]
    fn matches_the_transcript_call_by_tool_and_input() {
        let pq = card("1-2", &json!({ "tool_name": "Bash", "tool_input": { "command": "ls" } })).unwrap();
        let ev = json!({ "tools": [
            { "id": "a", "name": "Bash", "input": { "command": "pwd" } },
            { "id": "b", "name": "Bash", "input": { "command": "ls" } },
        ] });
        assert_eq!(tool_call_id(&pq, &ev).as_deref(), Some("b"));
        assert_eq!(tool_call_id(&pq, &json!({ "text": "x" })), None);
    }
}
