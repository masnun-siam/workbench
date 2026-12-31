//! opencode: an interactive TUI in the PTY, run against OpenAI-compatible endpoints that
//! Workbench owns (Settings > Agent endpoints). Its transcript is read by polling
//! `opencode session export <id>` and mapping messages and parts into run events.
//!
//! opencode v2.4.3's TUI takes no `--model` or `--agent` flag (only `opencode run` does), so the
//! model and the agent (`plan` / `build`) are set through the inline config in
//! `OPENCODE_CONFIG_CONTENT` (`model`, `default_agent`).

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde_json::{json, Value};
use tokio::process::Command;

use crate::{models::RunRecord, services::agent_endpoints};

use super::{
    claude, AgentAdapter, Capabilities, EnvCtx, LaunchReq, NormalizedEvent, PollCtx, PollOutcome, ResumeReq,
    SkillDelivery,
};

pub const TOOL_PREAMBLE: &str = "\
You are running a skill written for Claude Code. Some of its tools are named differently here; use these instead:
- AskUserQuestion: use your `question` tool.
- Agent / subagent / Task: use your `subagent` tool.
- Monitor, /loop, ScheduleWakeup: poll with shell commands (sleep, then re-check) until the condition holds.
- Skill tool and slash commands (/ns:name): use the skill index below: read that skill's SKILL.md and follow it.";

pub struct OpenCodeAdapter;

/// A caller-chosen opencode session id: `ses_` plus 26 alphanumerics (what opencode itself
/// generates; verified that `opencode --session <id>` creates a session with it).
pub fn new_session_id() -> String {
    let hex = uuid::Uuid::new_v4().simple().to_string();
    format!("ses_{}", &hex[..26])
}

/// `plan` -> the plan agent; everything else builds. Auto/bypass also auto-approve permissions.
fn agent_for(mode: &str) -> &'static str {
    if mode == "plan" {
        "plan"
    } else {
        "build"
    }
}

fn auto_approve(mode: &str) -> bool {
    matches!(mode, "auto" | "bypass" | "bypassPermissions")
}

#[async_trait]
impl AgentAdapter for OpenCodeAdapter {
    fn id(&self) -> &'static str {
        "opencode"
    }
    fn label(&self) -> &'static str {
        "opencode"
    }
    fn binary(&self) -> &'static str {
        "opencode"
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities { usage: true, models: true, custom_model: false, efforts: super::OPENCODE_EFFORTS }
    }
    fn skill_delivery(&self) -> SkillDelivery {
        SkillDelivery::Inline
    }
    fn tool_preamble(&self) -> &'static str {
        TOOL_PREAMBLE
    }
    fn idle_nudge_default(&self) -> String {
        "You have been idle for a while. Do not stop idle: continue the task if work remains; if you are \
         waiting on CI, a merge or a review, re-check it with shell commands now and keep checking every few \
         minutes until it changes; if you need a decision, ask with your question tool; if you are done, end \
         with a very short table with check-mark emojis."
            .to_string()
    }
    fn assigns_session_id(&self) -> bool {
        true
    }
    fn new_session_id(&self) -> String {
        new_session_id()
    }
    fn terminal_argv(&self) -> Vec<String> {
        vec!["opencode".into(), "--standalone".into()]
    }
    fn initial_cursor(&self) -> i64 {
        0
    }

    fn launch_argv(&self, req: &LaunchReq) -> Vec<String> {
        let mut v: Vec<String> = vec!["opencode".into(), req.cwd.into(), "--standalone".into()];
        // `--session <id>` creates the session when it does not exist, so the run owns its id
        // from the start and nothing has to be discovered afterwards.
        if let Some(sid) = req.session_id {
            v.extend(["--session".into(), sid.into()]);
        }
        v.extend(["--prompt".into(), req.prompt.into()]);
        if auto_approve(req.permission_mode) {
            v.push("--auto".into());
        }
        v
    }

    fn resume_argv(&self, req: &ResumeReq) -> Vec<String> {
        let mut v: Vec<String> =
            vec!["opencode".into(), req.cwd.into(), "--standalone".into(), "--session".into(), req.session_id.into()];
        if let Some(p) = req.prompt.filter(|p| !p.trim().is_empty()) {
            v.extend(["--prompt".into(), p.into()]);
        }
        if auto_approve(req.permission_mode) {
            v.push("--auto".into());
        }
        v
    }

    async fn extra_env(&self, ctx: &EnvCtx<'_>, run: &RunRecord) -> anyhow::Result<Vec<(String, String)>> {
        let keys = ctx.config.map(|c| c.agent_endpoint_api_keys()).unwrap_or_default();
        let endpoints = agent_endpoints::resolved(ctx.pool, &keys).await?;
        let settings = crate::db::get_settings(ctx.pool).await.unwrap_or_default();
        let default_model = settings.default_model("opencode").unwrap_or_default();
        let (_, effort) = super::effective_choice(&settings, "opencode", run.model.as_deref(), run.effort.as_deref());
        let (config, key_env) =
            build_env(&endpoints, run.model.as_deref(), default_model, effort.as_deref(), &run.permission_mode);
        let mut env = vec![
            ("OPENCODE_DISABLE_CLAUDE_CODE".to_string(), "1".to_string()),
            ("OPENCODE_CONFIG_CONTENT".to_string(), config.to_string()),
        ];
        env.extend(key_env);
        Ok(env)
    }

    async fn transcript_end(&self, _engine: &str, cwd: &str, session_id: &str, host: Option<&crate::services::hosts::HostCtx>) -> i64 {
        if host.is_some() {
            return 0;
        }
        match export_session(cwd, session_id).await {
            Some(v) => flatten(&v, "").len() as i64,
            None => 0,
        }
    }

    async fn poll(&self, ctx: &PollCtx<'_>) -> anyhow::Result<Option<PollOutcome>> {
        if ctx.host.is_some() {
            return Ok(None);
        }
        let run = ctx.run;
        let (session_id, discovered) = match run.provider_session_id.clone().filter(|s| !s.is_empty()) {
            Some(id) => (id, None),
            None => {
                let since_ms = run
                    .started_at
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp_millis() - 10_000)
                    .unwrap_or(0);
                let Some(list) = run_json(&run.repo_path, &["session", "list", "--format", "json", "--standalone"]).await
                else {
                    return Ok(None);
                };
                let Some(id) = pick_session(&list, &run.repo_path, since_ms, ctx.claimed) else { return Ok(None) };
                (id.clone(), Some(id))
            }
        };
        let Some(mut export) = export_session(&run.repo_path, &session_id).await else {
            return Ok(discovered.map(|id| PollOutcome { session_id: Some(id), events: Vec::new(), cursor: ctx.cursor }));
        };
        // The export leaves out the message still being generated, which is where an open
        // `question` call lives until it is answered: add it from opencode's own database.
        if let Some(rows) = in_flight_rows(&session_id).await {
            append_in_flight(&mut export, rows);
        }
        let mut out = poll_export(&export, ctx.sent_prompt, ctx.cursor);
        out.session_id = discovered;
        Ok(Some(out))
    }
}

/// The inline config JSON and the API-key environment for a launch. Only the selected
/// endpoint's key is passed when a model is chosen. A run without a model uses
/// `default_model` (the setting) when it still resolves to an existing endpoint and model.
/// `effort` (low/medium/high) rides on the build and plan agents' model as `<model>#<effort>`,
/// only when a model resolves; the top-level `model` stays plain.
pub fn build_env(
    endpoints: &[agent_endpoints::ResolvedEndpoint],
    model: Option<&str>,
    default_model: &str,
    effort: Option<&str>,
    permission_mode: &str,
) -> (Value, Vec<(String, String)>) {
    let mut config = json!({
        "providers": agent_endpoints::opencode_providers(endpoints),
        "default_agent": agent_for(permission_mode),
    });
    let model = model
        .filter(|m| agent_endpoints::split_model(m).is_some())
        .or_else(|| agent_endpoints::resolve_default(endpoints, default_model));
    let chosen = model.and_then(agent_endpoints::split_model).map(|(ep, _)| ep);
    if let Some(m) = model {
        config["model"] = json!(m);
        if let Some(e) = effort.map(str::trim).filter(|e| !e.is_empty()) {
            let with_effort = format!("{m}#{e}");
            config["agent"] = json!({ "build": { "model": with_effort }, "plan": { "model": with_effort } });
        }
    }
    let key_env = endpoints
        .iter()
        .filter(|e| chosen.is_none_or(|c| c == e.id))
        .filter_map(|e| Some((agent_endpoints::api_key_env_var(&e.id), e.api_key.clone()?)))
        .collect();
    (config, key_env)
}

async fn run_json(cwd: &str, args: &[&str]) -> Option<Value> {
    let out = Command::new("opencode").args(args).current_dir(cwd).output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    serde_json::from_slice(&out.stdout).ok()
}

async fn export_session(cwd: &str, session_id: &str) -> Option<Value> {
    run_json(cwd, &["session", "export", session_id, "--standalone"]).await
}

/// opencode's database (`$XDG_DATA_HOME/opencode/opencode.db`, default `~/.local/share`).
fn opencode_db_path() -> Option<PathBuf> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".local/share")))?;
    let path = data.join("opencode/opencode.db");
    path.is_file().then_some(path)
}

/// A `session_message` row with its parts' JSON in order.
pub struct MessageRow {
    pub id: String,
    pub kind: String,
    pub data: String,
    pub parts: Vec<String>,
}

/// The session's messages straight from opencode's database (read-only), in `seq` order.
/// `None` when the database or its tables are not there (another opencode version).
async fn in_flight_rows(session_id: &str) -> Option<Vec<MessageRow>> {
    use sqlx::{sqlite::SqliteConnectOptions, Connection, Row};
    let opts = SqliteConnectOptions::new().filename(opencode_db_path()?).read_only(true);
    let mut conn = sqlx::SqliteConnection::connect_with(&opts).await.ok()?;
    let rows = sqlx::query("SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq")
        .bind(session_id)
        .fetch_all(&mut conn)
        .await
        .ok()?;
    let parts = sqlx::query("SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal")
        .bind(session_id)
        .fetch_all(&mut conn)
        .await
        .ok()?;
    let _ = conn.close().await;
    let mut by_msg: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    for p in parts {
        by_msg.entry(p.try_get("message_id").ok()?).or_default().push(p.try_get("data").ok()?);
    }
    rows.into_iter()
        .map(|r| {
            let id: String = r.try_get("id").ok()?;
            Some(MessageRow { parts: by_msg.remove(&id).unwrap_or_default(), kind: r.try_get("type").ok()?, data: r.try_get("data").ok()?, id })
        })
        .collect()
}

/// Appends to `export` the database messages that come after its last exported one and are
/// missing from it, shaped like exported messages (`data` + `id` + `type`, `content` = parts).
/// Does nothing when none of the exported messages is found in `rows`, so a schema change
/// cannot reorder or duplicate the transcript.
pub fn append_in_flight(export: &mut Value, rows: Vec<MessageRow>) {
    let exported: std::collections::HashSet<String> = export
        .get("messages")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from)).collect())
        .unwrap_or_default();
    let start = match rows.iter().rposition(|r| exported.contains(&r.id)) {
        Some(i) => i + 1,
        None if exported.is_empty() => 0,
        None => return,
    };
    let extra: Vec<Value> = rows[start..]
        .iter()
        .filter(|r| !exported.contains(&r.id))
        .filter_map(|r| {
            let mut m: Value = serde_json::from_str(&r.data).ok()?;
            let obj = m.as_object_mut()?;
            obj.insert("id".into(), json!(r.id));
            obj.insert("type".into(), json!(r.kind));
            let parts: Vec<Value> = r.parts.iter().filter_map(|p| serde_json::from_str(p).ok()).collect();
            obj.insert("content".into(), Value::Array(parts));
            Some(m)
        })
        .collect();
    if extra.is_empty() {
        return;
    }
    if !export.get("messages").is_some_and(Value::is_array) {
        export["messages"] = json!([]);
    }
    if let Some(a) = export["messages"].as_array_mut() {
        a.extend(extra);
    }
}

/// Fallback for runs without a pre-assigned id (started before ids were assigned): the earliest unclaimed session in the run's
/// directory created after the launch.
pub fn pick_session(list: &Value, cwd: &str, since_ms: i64, claimed: &[String]) -> Option<String> {
    let real = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.into());
    list.as_array()?
        .iter()
        .filter(|s| {
            let dir = s.get("directory").and_then(Value::as_str).unwrap_or("");
            let same = dir == cwd || Path::new(dir) == real || std::fs::canonicalize(dir).is_ok_and(|d| d == real);
            same && s.get("created").and_then(Value::as_i64).unwrap_or(0) >= since_ms
        })
        .filter_map(|s| Some((s.get("created")?.as_i64()?, s.get("id")?.as_str()?)))
        .filter(|(_, id)| !claimed.iter().any(|c| c == id))
        .min_by_key(|(created, _)| *created)
        .map(|(_, id)| id.to_string())
}

/// One flattened transcript entry: a step of the cursor. Entries only count once `settled`.
pub struct Entry {
    pub settled: bool,
    pub event: Option<NormalizedEvent>,
}

fn ev(event_type: &str, payload: Value) -> NormalizedEvent {
    NormalizedEvent {
        event_type: event_type.to_string(),
        payload,
        session_id: None,
        pending_question: None,
        is_terminal_success: None,
    }
}

/// Claude Code tool names the Pretty view knows how to summarise.
fn display_name(name: &str) -> String {
    match name {
        "bash" | "shell" => "Bash".to_string(),
        other => other.to_string(),
    }
}

fn normalize_input(input: &Value) -> Value {
    let mut input = input.clone();
    if let Some(m) = input.as_object_mut() {
        for (from, to) in [("filePath", "file_path"), ("oldString", "old_string"), ("newString", "new_string")] {
            if let Some(v) = m.get(from).cloned() {
                m.entry(to.to_string()).or_insert(v);
            }
        }
    }
    input
}

/// Text of a tool state's `content` parts (or its `error`/`output`).
fn tool_output(state: &Value) -> String {
    let from_parts = state
        .get("content")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| c.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    if !from_parts.is_empty() {
        return from_parts;
    }
    ["error", "output"]
        .iter()
        .find_map(|k| state.get(*k).and_then(Value::as_str))
        .unwrap_or_default()
        .to_string()
}

/// Flattens an exported session into ordered entries. Per assistant message: one entry per
/// reasoning/text part and two per tool part (the call, and its result once finished).
pub fn flatten(export: &Value, sent_prompt: &str) -> Vec<Entry> {
    let mut out = Vec::new();
    let messages = export.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    for m in &messages {
        let mtype = m.get("type").and_then(Value::as_str).unwrap_or("");
        match mtype {
            "user" => {
                let text = m.get("text").and_then(Value::as_str).unwrap_or("");
                let skip = text.trim().is_empty() || text.trim() == sent_prompt.trim();
                out.push(Entry { settled: true, event: (!skip).then(|| ev("user_reply", json!({ "text": text }))) });
            }
            "assistant" => {
                let done = m.get("time").and_then(|t| t.get("completed")).is_some_and(|c| !c.is_null());
                let msg_id = m.get("id").cloned().unwrap_or(Value::Null);
                let parts = m.get("content").and_then(Value::as_array).cloned().unwrap_or_default();
                for (j, part) in parts.iter().enumerate() {
                    let last = j + 1 == parts.len();
                    match part.get("type").and_then(Value::as_str).unwrap_or("") {
                        "reasoning" => {
                            let chars = part.get("text").and_then(Value::as_str).map_or(0, str::len);
                            out.push(Entry { settled: done || !last, event: Some(ev("thinking", json!({ "chars": chars }))) });
                        }
                        "text" => {
                            let text = part.get("text").and_then(Value::as_str).unwrap_or("");
                            let event = (!text.trim().is_empty())
                                .then(|| ev("assistant", json!({ "text": text, "message_id": msg_id })));
                            out.push(Entry { settled: done || !last, event });
                        }
                        "tool" => push_tool(part, &mut out),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn push_tool(part: &Value, out: &mut Vec<Entry>) {
    let name = part.get("name").and_then(Value::as_str).unwrap_or("tool");
    let id = part.get("id").cloned().unwrap_or(Value::Null);
    let state = part.get("state").cloned().unwrap_or(Value::Null);
    let status = state.get("status").and_then(Value::as_str).unwrap_or("");
    let input = normalize_input(state.get("input").unwrap_or(&Value::Null));
    let tool = json!({ "id": id, "name": display_name(name), "input": input });

    let call = if name == "question" {
        match claude::extract_ask_user_question(&input) {
            Some(pq) => NormalizedEvent {
                event_type: "question".to_string(),
                payload: json!({
                    "question": pq.question,
                    "options": pq.options,
                    "questions": pq.questions,
                    "tool_uses": [tool],
                }),
                session_id: None,
                pending_question: Some(pq),
                is_terminal_success: None,
            },
            None => ev("tool_use", json!({ "tools": [tool], "text": "" })),
        }
    } else {
        ev("tool_use", json!({ "tools": [tool], "text": "" }))
    };
    // A call whose input is still streaming in (only seen in in-flight messages read from the
    // database) waits, so a `question` is not emitted early as a bare tool_use.
    let started = !matches!(status, "pending" | "streaming");
    out.push(Entry { settled: started, event: Some(call) });

    let finished = matches!(status, "completed" | "error");
    let result = ev(
        "tool_result",
        json!({ "results": [{
            "tool_use_id": id,
            "is_error": status == "error",
            "content": tool_output(&state),
        }] }),
    );
    out.push(Entry { settled: finished, event: finished.then_some(result) });
}

/// Events of the entries from `cursor` on, up to the first unsettled one.
pub fn poll_export(export: &Value, sent_prompt: &str, cursor: i64) -> PollOutcome {
    let entries = flatten(export, sent_prompt);
    let start = cursor.max(0) as usize;
    let mut events = Vec::new();
    let mut next = start;
    for e in entries.into_iter().skip(start) {
        if !e.settled {
            break;
        }
        next += 1;
        if let Some(event) = e.event {
            events.push((event, None));
        }
    }
    PollOutcome { session_id: None, events, cursor: next as i64 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::agent_endpoints::ResolvedEndpoint;

    fn export() -> Value {
        json!({
            "info": { "id": "ses_1" },
            "messages": [
                { "id": "m1", "type": "user", "time": {"created": 1}, "text": "Read and follow the skill instructions in /w/skill.md." },
                { "id": "m2", "type": "assistant", "time": {"created": 2, "completed": 9}, "content": [
                    { "type": "reasoning", "text": "think" },
                    { "type": "text", "text": "Looking." },
                    { "type": "tool", "id": "c1", "name": "bash", "state": { "status": "completed",
                        "input": {"command": "ls"}, "content": [{"type": "text", "text": "a\nb"}] } },
                    { "type": "tool", "id": "c2", "name": "read", "state": { "status": "completed",
                        "input": {"filePath": "/x.md"}, "content": [{"type": "text", "text": "hi"}] } },
                ]},
                { "id": "m3", "type": "assistant", "time": {"created": 10}, "content": [
                    { "type": "text", "text": "partial answer" },
                ]},
            ]
        })
    }

    #[test]
    fn launch_and_resume_argv_map_permissions() {
        let a = OpenCodeAdapter;
        let l = |mode| a.launch_argv(&LaunchReq { prompt: "do it", permission_mode: mode, cwd: "/w", model: None, effort: None, session_id: None, run_dir: None });
        let with_id = a.launch_argv(&LaunchReq { prompt: "p", permission_mode: "plan", cwd: "/w", model: None, effort: None, session_id: Some("ses_x"), run_dir: None });
        assert_eq!(with_id, ["opencode", "/w", "--standalone", "--session", "ses_x", "--prompt", "p"]);
        assert_eq!(l("plan"), ["opencode", "/w", "--standalone", "--prompt", "do it"]);
        assert_eq!(l("accept-edits"), ["opencode", "/w", "--standalone", "--prompt", "do it"]);
        assert_eq!(l("auto"), ["opencode", "/w", "--standalone", "--prompt", "do it", "--auto"]);
        assert_eq!(l("bypass").last().unwrap(), "--auto");
        let r = a.resume_argv(&ResumeReq { session_id: "ses_1", permission_mode: "auto", cwd: "/w", model: None, effort: None, prompt: Some("go on"), run_dir: None });
        assert_eq!(r, ["opencode", "/w", "--standalone", "--session", "ses_1", "--prompt", "go on", "--auto"]);
        assert_eq!(agent_for("plan"), "plan");
        assert_eq!(agent_for("auto"), "build");
    }

    #[test]
    fn env_config_selects_model_agent_and_key() {
        let eps = vec![
            ResolvedEndpoint { id: "a".into(), name: "A".into(), base_url: "http://a/v1".into(), models: vec!["m".into()], api_key: Some("sk-key-a".into()) },
            ResolvedEndpoint { id: "b".into(), name: "B".into(), base_url: "http://b/v1".into(), models: vec!["n".into()], api_key: Some("sk-key-b".into()) },
        ];
        let (cfg, keys) = build_env(&eps, Some("a/m"), "", None, "plan");
        assert_eq!(cfg["model"], "a/m");
        assert_eq!(cfg["default_agent"], "plan");
        assert!(cfg["providers"]["a"].is_object() && cfg["providers"]["b"].is_object());
        assert!(!cfg.to_string().contains("sk-key"));
        assert_eq!(keys, vec![("WORKBENCH_ENDPOINT_A_API_KEY".to_string(), "sk-key-a".to_string())]);
        let (cfg, keys) = build_env(&eps, None, "", None, "auto");
        assert!(cfg.get("model").is_none());
        assert_eq!(cfg["default_agent"], "build");
        assert_eq!(keys.len(), 2);
    }

    fn two_eps() -> Vec<ResolvedEndpoint> {
        vec![
            ResolvedEndpoint { id: "a".into(), name: "A".into(), base_url: "http://a/v1".into(), models: vec!["m".into()], api_key: Some("ka".into()) },
            ResolvedEndpoint { id: "b".into(), name: "B".into(), base_url: "http://b/v1".into(), models: vec!["n".into()], api_key: Some("kb".into()) },
        ]
    }

    #[test]
    fn default_model_used_when_run_has_none() {
        let (cfg, keys) = build_env(&two_eps(), None, "b/n", None, "auto");
        assert_eq!(cfg["model"], "b/n");
        assert_eq!(keys, vec![("WORKBENCH_ENDPOINT_B_API_KEY".to_string(), "kb".to_string())]);
    }

    #[test]
    fn run_model_overrides_default() {
        let (cfg, keys) = build_env(&two_eps(), Some("a/m"), "b/n", None, "auto");
        assert_eq!(cfg["model"], "a/m");
        assert_eq!(keys, vec![("WORKBENCH_ENDPOINT_A_API_KEY".to_string(), "ka".to_string())]);
    }

    #[test]
    fn effort_rides_on_build_and_plan_models_only_when_a_model_resolves() {
        let (cfg, _) = build_env(&two_eps(), Some("a/m"), "", Some("high"), "auto");
        assert_eq!(cfg["model"], "a/m", "top-level model stays plain");
        assert_eq!(cfg["agent"]["build"]["model"], "a/m#high");
        assert_eq!(cfg["agent"]["plan"]["model"], "a/m#high");
        // Default model + effort.
        let (cfg, _) = build_env(&two_eps(), None, "b/n", Some("low"), "plan");
        assert_eq!(cfg["agent"]["build"]["model"], "b/n#low");
        // No model resolves: effort has nothing to attach to.
        let (cfg, _) = build_env(&two_eps(), None, "gone/x", Some("high"), "auto");
        assert!(cfg.get("agent").is_none() && cfg.get("model").is_none());
        // No effort: no agent block.
        let (cfg, _) = build_env(&two_eps(), Some("a/m"), "", None, "auto");
        assert!(cfg.get("agent").is_none());
    }

    #[test]
    fn native_opencode_model_selects_without_endpoint_keys() {
        let (cfg, keys) = build_env(&two_eps(), Some("opencode-go/deepseek-v4.1-flash"), "", Some("high"), "auto");
        assert_eq!(cfg["model"], "opencode-go/deepseek-v4.1-flash");
        assert_eq!(cfg["agent"]["build"]["model"], "opencode-go/deepseek-v4.1-flash#high");
        assert!(keys.is_empty());
    }

    #[test]
    fn dangling_default_is_ignored() {
        for d in ["gone/n", "b/missing", "garbage", ""] {
            let (cfg, keys) = build_env(&two_eps(), None, d, None, "auto");
            assert!(cfg.get("model").is_none(), "{d}");
            assert_eq!(keys.len(), 2);
        }
    }

    #[test]
    fn maps_messages_and_parts_incrementally() {
        let e = export();
        // First poll: prompt message skipped, reasoning/text/tools settle; the open last text part waits.
        let out = poll_export(&e, "Read and follow the skill instructions in /w/skill.md.", 0);
        let types: Vec<&str> = out.events.iter().map(|(ev, _)| ev.event_type.as_str()).collect();
        assert_eq!(types, ["thinking", "assistant", "tool_use", "tool_result", "tool_use", "tool_result"]);
        assert_eq!(out.cursor, 7); // user + reasoning + text + 2x(call, result); m3's text is unsettled
        let bash = &out.events[2].0.payload["tools"][0];
        assert_eq!(bash["name"], "Bash");
        assert_eq!(out.events[3].0.payload["results"][0]["content"], "a\nb");
        assert_eq!(out.events[4].0.payload["tools"][0]["input"]["file_path"], "/x.md");

        // Nothing new until the message completes, then the text arrives exactly once.
        let again = poll_export(&e, "", out.cursor);
        assert!(again.events.is_empty());
        assert_eq!(again.cursor, out.cursor);
        let mut e2 = e.clone();
        e2["messages"][2]["time"]["completed"] = json!(20);
        let done = poll_export(&e2, "", out.cursor);
        assert_eq!(done.events.len(), 1);
        assert_eq!(done.events[0].0.payload["text"], "partial answer");
        assert_eq!(done.cursor, 8);
    }

    #[test]
    fn running_tool_blocks_until_finished_and_question_is_pending() {
        let q = json!({ "messages": [
            { "id": "m", "type": "assistant", "time": {"created": 1}, "content": [
                { "type": "tool", "id": "q1", "name": "question", "state": { "status": "running",
                    "input": { "questions": [{ "question": "Which?", "header": "H",
                        "options": [{"label": "A", "description": "a"}, {"label": "B"}] }] } } },
            ]}
        ]});
        let out = poll_export(&q, "", 0);
        assert_eq!(out.events.len(), 1);
        let (ev0, _) = &out.events[0];
        assert_eq!(ev0.event_type, "question");
        assert_eq!(ev0.pending_question.as_ref().unwrap().question, "Which?");
        assert_eq!(ev0.payload["tool_uses"][0]["id"], "q1");
        assert_eq!(out.cursor, 1); // the call is out; the result waits

        let mut q2 = q.clone();
        q2["messages"][0]["content"][0]["state"]["status"] = json!("completed");
        q2["messages"][0]["content"][0]["state"]["content"] = json!([{ "type": "text", "text": "A" }]);
        let out2 = poll_export(&q2, "", out.cursor);
        assert_eq!(out2.events.len(), 1);
        assert_eq!(out2.events[0].0.event_type, "tool_result");
    }

    #[test]
    fn tool_errors_and_user_replies() {
        let x = json!({ "messages": [
            { "id": "u", "type": "user", "time": {"created": 1}, "text": "first" },
            { "id": "u2", "type": "user", "time": {"created": 2}, "text": "follow-up" },
            { "id": "s", "type": "system", "time": {"created": 3}, "text": "tools changed" },
            { "id": "a", "type": "assistant", "time": {"created": 4, "completed": 5}, "content": [
                { "type": "tool", "id": "t", "name": "bash", "state": { "status": "error", "input": {}, "error": "boom" } },
            ]}
        ]});
        let out = poll_export(&x, "first", 0);
        let types: Vec<&str> = out.events.iter().map(|(e, _)| e.event_type.as_str()).collect();
        assert_eq!(types, ["user_reply", "tool_use", "tool_result"]);
        assert_eq!(out.events[0].0.payload["text"], "follow-up");
        assert_eq!(out.events[2].0.payload["results"][0]["is_error"], true);
        assert_eq!(out.events[2].0.payload["results"][0]["content"], "boom");
    }

    #[test]
    fn assigned_session_ids_are_unique_and_well_formed() {
        let a = new_session_id();
        assert!(a.starts_with("ses_") && a.len() == 30);
        assert!(a[4..].chars().all(|c| c.is_ascii_alphanumeric()));
        assert_ne!(a, new_session_id());
        assert!(OpenCodeAdapter.assigns_session_id());
    }

    #[test]
    fn picks_earliest_unclaimed_session_in_the_directory_after_launch() {
        let list = json!([
            { "id": "ses_new2", "created": 3000, "directory": "/nonexistent/w" },
            { "id": "ses_new1", "created": 2000, "directory": "/nonexistent/w" },
            { "id": "ses_other", "created": 2500, "directory": "/nonexistent/other" },
            { "id": "ses_old", "created": 100, "directory": "/nonexistent/w" },
        ]);
        assert_eq!(pick_session(&list, "/nonexistent/w", 1000, &[]).as_deref(), Some("ses_new1"));
        assert_eq!(pick_session(&list, "/nonexistent/w", 1000, &["ses_new1".to_string()]).as_deref(), Some("ses_new2"));
        assert_eq!(pick_session(&list, "/nonexistent/w", 9000, &[]), None);
    }

    fn row(id: &str, kind: &str, data: Value, parts: &[Value]) -> MessageRow {
        MessageRow { id: id.into(), kind: kind.into(), data: data.to_string(), parts: parts.iter().map(Value::to_string).collect() }
    }

    /// Reproduces #32: the export omits the open message holding a running `question` call.
    #[test]
    fn in_flight_question_from_db_becomes_pending() {
        let prompt = "Pick one";
        let mut export = json!({ "info": {"id": "ses_1"}, "messages": [
            { "id": "u1", "type": "user", "time": {"created": 1}, "text": prompt },
        ]});
        let question = json!({ "type": "tool", "id": "call_q", "name": "question", "state": { "status": "running",
            "input": { "questions": [{ "question": "Pick a color", "header": "Color",
                "options": [{"label": "Red", "description": "r"}, {"label": "Blue"}] }] } } });
        let rows = vec![
            row("u0", "user", json!({"text": "older"}), &[]),
            row("u1", "user", json!({"text": prompt}), &[]),
            row("a1", "assistant", json!({"time": {"created": 2}}), &[json!({"type": "reasoning", "text": "hm"}), question.clone()]),
        ];
        // While its input still streams, the call waits.
        let mut streaming = question.clone();
        streaming["state"] = json!({ "status": "streaming", "input": {} });
        let mut early = export.clone();
        append_in_flight(&mut early, vec![row("u1", "user", json!({"text": prompt}), &[]),
            row("a1", "assistant", json!({"time": {"created": 2}}), &[json!({"type": "reasoning", "text": "hm"}), streaming])]);
        let out0 = poll_export(&early, prompt, 0);
        assert_eq!(out0.events.iter().map(|(e, _)| e.event_type.as_str()).collect::<Vec<_>>(), ["thinking"]);
        assert_eq!(out0.cursor, 2);

        // Without the supplement nothing surfaces while the question is open.
        assert!(poll_export(&export, prompt, 0).events.is_empty());
        append_in_flight(&mut export, rows);
        let out = poll_export(&export, prompt, 0);
        let types: Vec<&str> = out.events.iter().map(|(e, _)| e.event_type.as_str()).collect();
        assert_eq!(types, ["thinking", "question"]);
        let pq = out.events[1].0.pending_question.as_ref().unwrap();
        assert_eq!(pq.question, "Pick a color");
        assert_eq!(pq.options.len(), 2);
        assert_eq!(out.events[1].0.payload["tool_uses"][0]["id"], "call_q");
        assert_eq!(out.cursor, 3); // user + reasoning + call; the result waits

        // Once answered, the export carries the completed message with the same parts: only
        // the result is new, so nothing is emitted twice.
        let mut answered = question;
        answered["state"]["status"] = json!("completed");
        answered["state"]["output"] = json!("Red");
        let done = json!({ "messages": [
            { "id": "u1", "type": "user", "time": {"created": 1}, "text": prompt },
            { "id": "a1", "type": "assistant", "time": {"created": 2, "completed": 3},
              "content": [{"type": "reasoning", "text": "hm"}, answered] },
        ]});
        let out2 = poll_export(&done, prompt, out.cursor);
        let types: Vec<&str> = out2.events.iter().map(|(e, _)| e.event_type.as_str()).collect();
        assert_eq!(types, ["tool_result"]);
        assert_eq!(out2.events[0].0.payload["results"][0]["tool_use_id"], "call_q");
    }

    #[test]
    fn in_flight_supplement_skips_exported_and_unknown_sessions() {
        let base = json!({ "messages": [{ "id": "u1", "type": "user", "text": "x" }] });
        // Already exported: unchanged.
        let mut e = base.clone();
        append_in_flight(&mut e, vec![row("u1", "user", json!({"text": "x"}), &[])]);
        assert_eq!(e, base);
        // No exported id found among the rows: refuse rather than guess the order.
        let mut e = base.clone();
        append_in_flight(&mut e, vec![row("zz", "assistant", json!({}), &[])]);
        assert_eq!(e, base);
        // Empty export: everything is appended.
        let mut e = json!({ "info": {} });
        append_in_flight(&mut e, vec![row("a", "assistant", json!({"time": {}}), &[json!({"type": "text", "text": "hi"})])]);
        assert_eq!(e["messages"][0]["id"], "a");
        assert_eq!(e["messages"][0]["content"][0]["text"], "hi");
    }

    /// `OPENCODE_EXPORT=<file from 'opencode session export'> cargo test real_opencode -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_opencode_export_maps() {
        let path = std::env::var("OPENCODE_EXPORT").expect("OPENCODE_EXPORT");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let out = poll_export(&v, "", 0);
        let mut counts = std::collections::BTreeMap::new();
        for (e, _) in &out.events {
            *counts.entry(e.event_type.clone()).or_insert(0) += 1;
        }
        println!("cursor {} of {} entries; {counts:?}", out.cursor, flatten(&v, "").len());
        assert!(!out.events.is_empty());
    }

    /// `OPENCODE_SESSION=<id> OPENCODE_CWD=<dir> cargo test real_opencode_in_flight -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn real_opencode_in_flight_maps() {
        let sid = std::env::var("OPENCODE_SESSION").expect("OPENCODE_SESSION");
        let cwd = std::env::var("OPENCODE_CWD").unwrap_or_else(|_| ".".into());
        let mut v = export_session(&cwd, &sid).await.expect("export");
        let before = poll_export(&v, "", 0).events.len();
        append_in_flight(&mut v, in_flight_rows(&sid).await.expect("db rows"));
        let out = poll_export(&v, "", 0);
        for (e, _) in &out.events {
            println!("{} {}", e.event_type, e.pending_question.as_ref().map(|q| q.question.as_str()).unwrap_or(""));
        }
        println!("events without supplement: {before}, with: {}", out.events.len());
    }
}
