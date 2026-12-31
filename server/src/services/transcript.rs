//! Builds a run's Pretty view from the agent's own on-disk transcript while it runs in a
//! terminal. Claude Code appends JSONL to `~/.claude/projects/<cwd>/<session>.jsonl`;
//! Antigravity (agy) keeps one SQLite file per conversation whose `steps` rows are protobuf.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection};

use crate::models::{PendingQuestion, QuestionItem, QuestionOption};

use super::adapters::{claude, NormalizedEvent};

// ---------------------------------------------------------------- Claude ---------

/// Claude's folder name for a working directory: every non-alphanumeric char as `-`.
pub fn claude_project_dir_name(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// Transcript of a run on another machine: `<home>/.claude/projects/<repo_path encoded>/<sid>.jsonl`.
/// No canonicalizing: a remote `repo_path` is already the `realpath` of the scan.
pub fn claude_remote_transcript_path(home: &str, repo_path: &str, session_id: &str) -> String {
    format!(
        "{}/.claude/projects/{}/{session_id}.jsonl",
        home.trim_end_matches('/'),
        claude_project_dir_name(repo_path)
    )
}

/// `~/.claude/projects/<canonical cwd with every non-alphanumeric char as '-'>/<sid>.jsonl`,
/// falling back to a scan of every project folder for `<sid>.jsonl`.
/// `engine` picks the account's config folder (`claude:<profile>` has its own).
pub fn claude_transcript_path(engine: &str, cwd: &str, session_id: &str) -> Option<PathBuf> {
    let root = super::adapters::profiles::config_dir(engine)?.join("projects");
    let file = format!("{session_id}.jsonl");
    let real = std::fs::canonicalize(cwd).unwrap_or_else(|_| PathBuf::from(cwd));
    let encoded: String = real
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let direct = root.join(encoded).join(&file);
    if direct.is_file() {
        return Some(direct);
    }
    std::fs::read_dir(&root)
        .ok()?
        .flatten()
        .map(|e| e.path().join(&file))
        .find(|p| p.is_file())
}

/// Maps one transcript line to a timeline event. `None` for bookkeeping lines (attachments,
/// api requests, queue operations, subagent sidechains, skill bodies injected as meta).
pub fn map_claude_line(line: &str, run_prompt: &str) -> Option<NormalizedEvent> {
    let val: Value = serde_json::from_str(line.trim()).ok()?;
    if val.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    match val.get("type").and_then(Value::as_str)? {
        "assistant" => {
            let ev = claude::parse_line(line);
            (ev.event_type != "thinking").then_some(ev)
        }
        "user" => {
            if val.get("isMeta").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            let content = val.get("message")?.get("content")?;
            let text = match content {
                Value::String(s) => s.clone(),
                Value::Array(blocks) => {
                    if blocks
                        .iter()
                        .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
                    {
                        return Some(claude::parse_line(line));
                    }
                    blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n")
                }
                _ => return None,
            };
            let text = clean_user_text(&text)?;
            if text.trim() == run_prompt.trim() {
                return None; // already recorded as the run's `user_prompt`
            }
            Some(NormalizedEvent {
                event_type: "user_reply".to_string(),
                payload: json!({ "text": text }),
                session_id: None,
                pending_question: None,
                is_terminal_success: None,
            })
        }
        _ => None,
    }
}

/// Slash commands are stored as `<command-name>/x</command-name><command-args>y</command-args>`;
/// local command output, interrupts and reminders are terminal chrome, not conversation.
fn clean_user_text(text: &str) -> Option<String> {
    let mut t = text.trim();
    // `hc send` from inside another hc terminal wraps the text as `<hc from="t1">…</hc>`.
    if t.starts_with("<hc from=") && t.ends_with("</hc>") {
        if let Some(open_end) = t.find('>') {
            t = t[open_end + 1..t.len() - "</hc>".len()].trim();
        }
    }
    if t.is_empty()
        || t.starts_with("<local-command")
        || t.starts_with("<system-reminder>")
        || t.starts_with("[Request interrupted")
        || t.starts_with("<bash-")
    {
        return None;
    }
    if let Some(name) = between(t, "<command-name>", "</command-name>") {
        let args = between(t, "<command-args>", "</command-args>").unwrap_or("");
        let cmd = if name.starts_with('/') { name.to_string() } else { format!("/{name}") };
        return Some(format!("{cmd} {args}").trim().to_string());
    }
    Some(t.to_string())
}

fn between<'a>(s: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = s.find(open)? + open.len();
    let end = s[start..].find(close)? + start;
    Some(s[start..end].trim())
}

/// Tool-use ids answered by a `tool_result` line (to clear a pending AskUserQuestion).
pub fn answered_tool_ids(ev: &NormalizedEvent) -> Vec<String> {
    ev.payload
        .get("results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|r| r.get("tool_use_id").and_then(Value::as_str).map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

// ---------------------------------------------------------------- agy ------------

pub fn agy_conversations_dir() -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".gemini/antigravity-cli/conversations"))
}

/// True when an agy step has reached a final state and its payload will no longer change.
/// Observed CortexStepStatus values:
/// 0 = unspecified, 1 = pending, 2 = running, 3 = done, 4 = canceled,
/// 5 = cleared, 7 = error, 8 = generating (streaming model response), 9 = waiting (approval).
pub fn agy_step_is_terminal(status: i64) -> bool {
    matches!(status, 3 | 4 | 5 | 7)
}

/// True when a later step has reached a final state: agy moved on, so an earlier step that is
/// still non-terminal (an unknown status, or one left pending) will not change any more.
pub fn agy_step_superseded(later: &[AgyStep]) -> bool {
    later.iter().any(|s| agy_step_is_terminal(s.status))
}

pub struct AgyStep {
    pub idx: i64,
    pub step_type: i64,
    pub status: i64,
    pub payload: Vec<u8>,
}

async fn open_ro(path: &Path) -> anyhow::Result<sqlx::SqliteConnection> {
    let opts = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .busy_timeout(std::time::Duration::from_millis(500))
        .disable_statement_logging();
    Ok(sqlx::SqliteConnection::connect_with(&opts).await?)
}

pub async fn agy_steps_after(path: &Path, after_idx: i64) -> anyhow::Result<Vec<AgyStep>> {
    let mut conn = open_ro(path).await?;
    let rows: Vec<(i64, i64, i64, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT idx, step_type, status, step_payload FROM steps WHERE idx > ? ORDER BY idx ASC LIMIT 500",
    )
    .bind(after_idx)
    .fetch_all(&mut conn)
    .await?;
    let _ = conn.close().await;
    Ok(rows
        .into_iter()
        .map(|(idx, step_type, status, payload)| AgyStep {
            idx,
            step_type,
            status,
            payload: payload.unwrap_or_default(),
        })
        .collect())
}

pub async fn agy_max_idx(path: &Path) -> i64 {
    let Ok(mut conn) = open_ro(path).await else { return -1 };
    let row: Option<(Option<i64>,)> = sqlx::query_as("SELECT MAX(idx) FROM steps")
        .fetch_optional(&mut conn)
        .await
        .ok()
        .flatten();
    let _ = conn.close().await;
    row.and_then(|r| r.0).unwrap_or(-1)
}

/// Finds the conversation an interactive `agy -i <prompt>` started: an unclaimed conversation
/// file touched since launch whose first user step carries the run's prompt (and workspace,
/// when agy recorded one).
pub async fn discover_agy_conversation(
    cwd: &str,
    prompt: &str,
    since: std::time::SystemTime,
    claimed: &[String],
) -> Option<String> {
    let dir = agy_conversations_dir()?;
    let real = std::fs::canonicalize(cwd).unwrap_or_else(|_| PathBuf::from(cwd));
    let want_uri = format!("file://{}", real.to_string_lossy());
    let want_uri_raw = format!("file://{cwd}");
    let mut candidates: Vec<(std::time::SystemTime, PathBuf, String)> = std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let id = p.file_name()?.to_str()?.strip_suffix(".db")?.to_string();
            if claimed.contains(&id) {
                return None;
            }
            let mut modified = e.metadata().ok()?.modified().ok()?;
            let wal = PathBuf::from(format!("{}-wal", p.to_string_lossy()));
            if let Ok(wal_mod) = std::fs::metadata(&wal).and_then(|m| m.modified()) {
                if wal_mod > modified {
                    modified = wal_mod;
                }
            }
            (modified >= since).then_some((modified, p, id))
        })
        .collect();
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path, id) in candidates {
        let Ok(steps) = agy_steps_after(&path, -1).await else { continue };
        let Some(first) = steps.iter().find(|s| s.step_type == 14) else { continue };
        let text = pb::first_str(&first.payload, &[19, 2]).unwrap_or_default();
        let uris = pb::strings_where(&first.payload, |s| s.starts_with("file://"));
        // agy records the workspace only sometimes (not for fresh, untracked folders); when it
        // does, it must match. Otherwise prompt + launch time + unclaimed has to do.
        let same_dir = uris.is_empty()
            || uris.iter().any(|u| {
                let u = u.trim_end_matches('/');
                u == want_uri || u == want_uri_raw
            });
        if same_dir && text.trim() == prompt.trim() {
            return Some(id);
        }
    }
    None
}

/// Maps one finished agy step. Step types seen: 14 user input, 15 model response (text in
/// 20.1, thinking summary in 20.3, tool calls in repeated 20.7{1 id, 2 name, 3 args json}),
/// 132 tool result (call in 5.4, output in 140.2.1), 101 system notice.
pub fn map_agy_step(step: &AgyStep, run_prompt: &str) -> Option<NormalizedEvent> {
    let p = &step.payload;
    let ev = |event_type: &str, payload: Value| NormalizedEvent {
        event_type: event_type.to_string(),
        payload,
        session_id: None,
        pending_question: None,
        is_terminal_success: None,
    };
    match step.step_type {
        14 => {
            let text = pb::first_str(p, &[19, 2])?;
            if text.trim().is_empty() || text.trim() == run_prompt.trim() {
                return None;
            }
            Some(ev("user_reply", json!({ "text": text })))
        }
        15 => {
            let text = pb::first_str(p, &[20, 1]).unwrap_or_default();
            let mut tools = Vec::new();
            let mut question: Option<PendingQuestion> = None;
            for call in pb::all_bytes(p, &[20, 7]) {
                let name = pb::first_str(call, &[2]).unwrap_or_else(|| "tool".to_string());
                let args = pb::first_str(call, &[3]).unwrap_or_default();
                let input: Value = serde_json::from_str(&args).unwrap_or(json!({ "args": args }));
                if name == "ask_question" {
                    question = Some(agy_question(&input));
                }
                tools.push(json!({ "id": pb::first_str(call, &[1]), "name": name, "input": input }));
            }
            if let Some(pq) = question {
                return Some(NormalizedEvent {
                    event_type: "question".to_string(),
                    payload: json!({
                        "question": pq.question,
                        "options": pq.options,
                        "questions": pq.questions,
                        "tool_uses": tools,
                    }),
                    session_id: None,
                    pending_question: Some(pq),
                    is_terminal_success: None,
                });
            }
            if !tools.is_empty() {
                return Some(ev("tool_use", json!({ "tools": tools, "text": text })));
            }
            (!text.trim().is_empty()).then(|| ev("assistant", json!({ "text": text })))
        }
        132 => {
            let id = pb::first_str(p, &[5, 4, 1]);
            let output = pb::first_str(p, &[140, 2, 1])
                .or_else(|| pb::first_str(p, &[31, 2]))
                .unwrap_or_default();
            let is_error = matches!(step.status, 4 | 7) || pb::first_str(p, &[31, 2]).is_some();
            let images = agy_step_images(p);
            let content = if images.is_empty() {
                Value::String(output)
            } else {
                let mut blocks = Vec::with_capacity(images.len() + 1);
                if !output.is_empty() {
                    blocks.push(json!({ "type": "text", "text": output }));
                }
                for (media_type, data) in images {
                    blocks.push(json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": media_type,
                            "data": data,
                        }
                    }));
                }
                Value::Array(blocks)
            };
            Some(ev(
                "tool_result",
                json!({ "results": [{ "tool_use_id": id, "is_error": is_error, "content": content }] }),
            ))
        }
        _ => None,
    }
}

fn parse_agy_options(val: Option<&Value>) -> Vec<QuestionOption> {
    val.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|o| match o {
                    Value::String(l) => Some(QuestionOption { label: l.clone(), description: None }),
                    Value::Object(m) => m
                        .get("label")
                        .or_else(|| m.get("Label"))
                        .and_then(Value::as_str)
                        .map(|l| QuestionOption {
                            label: l.to_string(),
                            description: m
                                .get("description")
                                .or_else(|| m.get("Description"))
                                .and_then(Value::as_str)
                                .map(String::from),
                        }),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

fn agy_question(input: &Value) -> PendingQuestion {
    let questions: Vec<QuestionItem> = input
        .get("questions")
        .or_else(|| input.get("Questions"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|q| {
                    let text = q.get("question").or_else(|| q.get("Question"))?.as_str()?.to_string();
                    let header = q
                        .get("header")
                        .or_else(|| q.get("Header"))
                        .and_then(Value::as_str)
                        .map(String::from);
                    let options = parse_agy_options(q.get("options").or_else(|| q.get("Options")));
                    let multi_select = q
                        .get("is_multi_select")
                        .or_else(|| q.get("multiSelect"))
                        .or_else(|| q.get("multi_select"))
                        .and_then(Value::as_bool)
                        == Some(true);
                    Some(QuestionItem { question: text, header, options, multi_select })
                })
                .collect()
        })
        .unwrap_or_default();

    if let Some(first) = questions.first().cloned() {
        return PendingQuestion {
            source: "ask_question".to_string(),
            question: first.question,
            options: first.options,
            multi_select: first.multi_select,
            raw: Some(input.clone()),
            questions,
            current: 0,
        };
    }

    let s = |k: &str| input.get(k).and_then(Value::as_str).map(String::from);
    let question = s("Question")
        .or_else(|| s("question"))
        .unwrap_or_else(|| "Antigravity is asking you".to_string());
    let options = parse_agy_options(input.get("Options").or_else(|| input.get("options")));
    PendingQuestion {
        source: "ask_question".to_string(),
        question,
        options,
        raw: Some(input.clone()),
        ..Default::default()
    }
}

/// Cap per-image attachment size embedded into `run_events` (10 MiB raw).
const MAX_TOOL_IMAGE_BYTES: usize = 10 * 1024 * 1024;

fn is_safe_image_mime(mime: &str) -> bool {
    let Some(sub) = mime.strip_prefix("image/").or_else(|| {
        mime.len()
            .ge(&6)
            .then(|| &mime[..6])
            .filter(|p| p.eq_ignore_ascii_case("image/"))
            .map(|_| &mime[6..])
    }) else {
        return false;
    };
    !sub.is_empty()
        && sub
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
}

fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Extracts image media attachments from an agy step 132 payload (`140.2.4{1: mime, 2: bytes}`).
fn agy_step_images(payload: &[u8]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for part in pb::all_bytes(payload, &[140, 2, 4]) {
        let Some(bytes) = pb::all_bytes(part, &[2]).into_iter().next() else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_TOOL_IMAGE_BYTES {
            continue;
        }
        let raw_mime = pb::first_str(part, &[1]).map(|s| s.trim().to_string());
        let mime = match raw_mime.as_deref() {
            Some(m) if !m.is_empty() => {
                if is_safe_image_mime(m) {
                    m.to_ascii_lowercase()
                } else {
                    continue;
                }
            }
            _ => match sniff_image_mime(bytes) {
                Some(m) => m.to_string(),
                None => continue,
            },
        };
        out.push((mime, encode_base64(bytes)));
    }
    out
}

/// One-shot startup backfill for agy `tool_result` events ingested before image attachments
/// (`140.2.4`) were extracted. Re-reads only the matching step from the agy conversation DB.
pub async fn backfill_agy_tool_result_images(pool: &sqlx::SqlitePool) {
    let Some(dir) = agy_conversations_dir() else { return };
    let rows: Vec<(i64, String, String)> = match sqlx::query_as(
        "SELECT e.id, r.provider_session_id, e.payload_json \
         FROM run_events e \
         JOIN runs r ON r.id = e.run_id \
         WHERE r.engine = 'agy' \
           AND r.provider_session_id IS NOT NULL \
           AND e.event_type = 'tool_result' \
           AND e.payload_json LIKE '%Showing binary file of type image/%' \
           AND e.payload_json NOT LIKE '%\"base64\"%'",
    )
    .fetch_all(pool)
    .await
    {
        Ok(r) => r,
        Err(_) => return,
    };
    if rows.is_empty() {
        return;
    }

    let mut by_session: std::collections::HashMap<String, Vec<(i64, String)>> =
        std::collections::HashMap::new();
    for (event_id, sid, payload_json) in rows {
        let Ok(val) = serde_json::from_str::<Value>(&payload_json) else { continue };
        let Some(tool_use_id) = val
            .get("results")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(|r| r.get("tool_use_id"))
            .and_then(Value::as_str)
            .map(String::from)
        else {
            continue;
        };
        by_session.entry(sid).or_default().push((event_id, tool_use_id));
    }

    let mut updated = 0usize;
    for (sid, targets) in by_session {
        let path = dir.join(format!("{sid}.db"));
        if !path.is_file() {
            continue;
        }
        let Ok(mut conn) = open_ro(&path).await else { continue };
        let steps: Vec<(i64, i64, Option<Vec<u8>>)> = match sqlx::query_as(
            "SELECT idx, status, step_payload FROM steps WHERE step_type = 132",
        )
        .fetch_all(&mut conn)
        .await
        {
            Ok(s) => s,
            Err(_) => {
                let _ = conn.close().await;
                continue;
            }
        };
        let _ = conn.close().await;

        let mut mapped_by_tool_id: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        for (idx, status, payload) in steps {
            let Some(payload) = payload else { continue };
            let Some(tid) = pb::first_str(&payload, &[5, 4, 1]) else { continue };
            if !targets.iter().any(|(_, want)| want == &tid) {
                continue;
            }
            let step = AgyStep { idx, step_type: 132, status, payload };
            if let Some(ev) = map_agy_step(&step, "") {
                if let Ok(json) = serde_json::to_string(&ev.payload) {
                    if json.contains("\"base64\"") {
                        mapped_by_tool_id.insert(tid, json);
                    }
                }
            }
        }

        for (event_id, tid) in targets {
            if let Some(new_payload) = mapped_by_tool_id.get(&tid) {
                if sqlx::query("UPDATE run_events SET payload_json = ? WHERE id = ?")
                    .bind(new_payload)
                    .bind(event_id)
                    .execute(pool)
                    .await
                    .is_ok()
                {
                    updated += 1;
                }
            }
        }
    }
    if updated > 0 {
        tracing::info!(updated, "backfilled agy tool_result images");
    }
}

/// Minimal schema-less protobuf wire reader: walks length-delimited fields by number path.
pub mod pb {
    fn varint(b: &[u8], i: &mut usize) -> Option<u64> {
        let mut r = 0u64;
        let mut shift = 0;
        loop {
            let x = *b.get(*i)?;
            *i += 1;
            r |= u64::from(x & 0x7f) << shift;
            if x < 0x80 {
                return Some(r);
            }
            shift += 7;
            if shift > 63 {
                return None;
            }
        }
    }

    /// Top-level `(field, bytes)` pairs of length-delimited fields; `None` if `b` is not a
    /// well-formed message.
    pub fn fields(b: &[u8]) -> Option<Vec<(u64, &[u8])>> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < b.len() {
            let key = varint(b, &mut i)?;
            let (field, wire) = (key >> 3, key & 7);
            if field == 0 {
                return None;
            }
            match wire {
                0 => {
                    varint(b, &mut i)?;
                }
                1 => i += 8,
                5 => i += 4,
                2 => {
                    let len = varint(b, &mut i)? as usize;
                    let end = i.checked_add(len)?;
                    out.push((field, b.get(i..end)?));
                    i = end;
                }
                _ => return None,
            }
        }
        (i == b.len()).then_some(out)
    }

    pub fn all_bytes<'a>(b: &'a [u8], path: &[u64]) -> Vec<&'a [u8]> {
        let Some((head, rest)) = path.split_first() else { return vec![b] };
        let Some(fs) = fields(b) else { return vec![] };
        fs.into_iter()
            .filter(|(f, _)| f == head)
            .flat_map(|(_, sub)| all_bytes(sub, rest))
            .collect()
    }

    pub fn first_str(b: &[u8], path: &[u64]) -> Option<String> {
        all_bytes(b, path)
            .into_iter()
            .find_map(|s| std::str::from_utf8(s).ok().map(String::from))
    }

    /// Every UTF-8 string anywhere in the message tree that matches `pred`.
    pub fn strings_where(b: &[u8], pred: impl Fn(&str) -> bool + Copy) -> Vec<String> {
        let mut out = Vec::new();
        walk(b, pred, &mut out, 0);
        out
    }

    fn walk(b: &[u8], pred: impl Fn(&str) -> bool + Copy, out: &mut Vec<String>, depth: usize) {
        let Some(fs) = fields(b) else { return };
        for (_, sub) in fs {
            if let Ok(s) = std::str::from_utf8(sub) {
                if pred(s) {
                    out.push(s.to_string());
                }
            }
            if depth < 16 && !sub.is_empty() {
                walk(sub, pred, out, depth + 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_claude_transcript_path_encodes_the_repo_path_without_canonicalizing() {
        assert_eq!(
            claude_remote_transcript_path("/home/siam/", "/home/siam/code/my.app_v2", "abc-123"),
            "/home/siam/.claude/projects/-home-siam-code-my-app-v2/abc-123.jsonl"
        );
        assert_eq!(claude_project_dir_name("/a b/c"), "-a-b-c");
    }

    fn varint(mut n: u64, out: &mut Vec<u8>) {
        while n >= 0x80 {
            out.push((n as u8) | 0x80);
            n >>= 7;
        }
        out.push(n as u8);
    }

    fn ld(field: u64, body: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        varint((field << 3) | 2, &mut v);
        varint(body.len() as u64, &mut v);
        v.extend_from_slice(body);
        v
    }

    #[test]
    fn maps_claude_transcript_lines() {
        let prompt = "/blubird:implement-issue 12";
        let first = r#"{"type":"user","message":{"role":"user","content":"<command-message>blubird:implement-issue</command-message>\n<command-name>/blubird:implement-issue</command-name>\n<command-args>12</command-args>"}}"#;
        assert!(map_claude_line(first, prompt).is_none(), "initial prompt is not repeated");

        let wrapped = r#"{"type":"user","message":{"content":"<hc from=\"t2\">ship it</hc>"}}"#;
        assert_eq!(map_claude_line(wrapped, prompt).unwrap().payload["text"], "ship it");

        let reply = r#"{"type":"user","message":{"role":"user","content":"looks good, go on"}}"#;
        let ev = map_claude_line(reply, prompt).unwrap();
        assert_eq!(ev.event_type, "user_reply");
        assert_eq!(ev.payload["text"], "looks good, go on");

        let meta = r#"{"type":"user","isMeta":true,"message":{"content":[{"type":"text","text":"Base directory for this skill"}]}}"#;
        assert!(map_claude_line(meta, prompt).is_none());

        let side = r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}"#;
        assert!(map_claude_line(side, prompt).is_none());

        let asst = r#"{"type":"assistant","sessionId":"s","message":{"content":[{"type":"text","text":"Done."}]}}"#;
        assert_eq!(map_claude_line(asst, prompt).unwrap().event_type, "assistant");

        let thinking = r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hm"}]}}"#;
        assert!(map_claude_line(thinking, prompt).is_none());

        let result = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu_1","content":"ok"}]}}"#;
        let ev = map_claude_line(result, prompt).unwrap();
        assert_eq!(ev.event_type, "tool_result");
        assert_eq!(answered_tool_ids(&ev), vec!["tu_1".to_string()]);

        assert!(map_claude_line(r#"{"type":"attachment"}"#, prompt).is_none());
        assert!(map_claude_line("not json", prompt).is_none());
    }

    #[test]
    fn maps_agy_steps_from_protobuf() {
        // user step: 19 { 2: "hello" }
        let user = AgyStep { idx: 3, step_type: 14, status: 3, payload: ld(19, &ld(2, b"hello")) };
        let ev = map_agy_step(&user, "first prompt").unwrap();
        assert_eq!(ev.event_type, "user_reply");
        assert_eq!(ev.payload["text"], "hello");
        let same = AgyStep { idx: 0, step_type: 14, status: 3, payload: ld(19, &ld(2, b"first prompt")) };
        assert!(map_agy_step(&same, "first prompt").is_none());

        // response step: 20 { 1: text, 7: { 1: id, 2: name, 3: args } }
        let mut call = ld(1, b"call_1");
        call.extend(ld(2, b"run_command"));
        call.extend(ld(3, br#"{"CommandLine":"ls"}"#));
        let mut body = ld(1, b"Listing files");
        body.extend(ld(7, &call));
        let resp = AgyStep { idx: 4, step_type: 15, status: 3, payload: ld(20, &body) };
        let ev = map_agy_step(&resp, "").unwrap();
        assert_eq!(ev.event_type, "tool_use");
        assert_eq!(ev.payload["tools"][0]["name"], "run_command");
        assert_eq!(ev.payload["tools"][0]["input"]["CommandLine"], "ls");

        // tool result: 5 { 4 { 1: id } }, 140 { 2 { 1: output } }
        let mut res = ld(5, &ld(4, &ld(1, b"call_1")));
        res.extend(ld(140, &ld(2, &ld(1, b"a.txt"))));
        let tr = AgyStep { idx: 5, step_type: 132, status: 3, payload: res };
        let ev = map_agy_step(&tr, "").unwrap();
        assert_eq!(ev.payload["results"][0]["tool_use_id"], "call_1");
        assert_eq!(ev.payload["results"][0]["content"], "a.txt");

        // tool result with image media attachment: 140 { 2 { 1: output, 4: { 1: mime, 2: bytes } } }
        let png_bytes = b"\x89PNG\r\n\x1a\nhello";
        let mut media = ld(1, b"image/png");
        media.extend(ld(2, png_bytes));
        let mut out_msg = ld(1, b"Showing binary file of type image/png");
        out_msg.extend(ld(4, &media));
        let mut img_res = ld(5, &ld(4, &ld(1, b"call_img")));
        img_res.extend(ld(140, &ld(2, &out_msg)));
        let img_tr = AgyStep { idx: 7, step_type: 132, status: 3, payload: img_res };
        let ev = map_agy_step(&img_tr, "").unwrap();
        assert_eq!(ev.payload["results"][0]["tool_use_id"], "call_img");
        let blocks = ev.payload["results"][0]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "Showing binary file of type image/png");
        assert_eq!(blocks[1]["type"], "image");
        assert_eq!(blocks[1]["source"]["type"], "base64");
        assert_eq!(blocks[1]["source"]["media_type"], "image/png");
        assert_eq!(blocks[1]["source"]["data"], encode_base64(png_bytes));

        // tool result with non-image binary attachment (e.g. PDF) stays plain text
        let mut pdf_media = ld(1, b"application/pdf");
        pdf_media.extend(ld(2, b"%PDF-1.7"));
        let mut pdf_out = ld(1, b"Showing binary file of type application/pdf");
        pdf_out.extend(ld(4, &pdf_media));
        let mut pdf_res = ld(5, &ld(4, &ld(1, b"call_pdf")));
        pdf_res.extend(ld(140, &ld(2, &pdf_out)));
        let pdf_tr = AgyStep { idx: 8, step_type: 132, status: 3, payload: pdf_res };
        let ev = map_agy_step(&pdf_tr, "").unwrap();
        assert_eq!(
            ev.payload["results"][0]["content"],
            "Showing binary file of type application/pdf"
        );

        // plain answer
        let text = AgyStep { idx: 6, step_type: 15, status: 3, payload: ld(20, &ld(1, b"All done")) };
        assert_eq!(map_agy_step(&text, "").unwrap().event_type, "assistant");
    }

    #[test]
    fn encode_base64_matches_rfc4648() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(encode_base64(b"\x89PNG\r\n\x1a\n"), "iVBORw0KGgo=");
    }

    #[test]
    fn pb_rejects_garbage() {
        assert!(pb::fields(&[0xff, 0xff]).is_none());
        assert!(pb::first_str(b"plain text", &[1]).is_none());
    }

    #[test]
    fn agy_terminal_status_rejects_generating_and_waiting() {
        assert!(!agy_step_is_terminal(0)); // unspecified
        assert!(!agy_step_is_terminal(1)); // pending
        assert!(!agy_step_is_terminal(2)); // running
        assert!(agy_step_is_terminal(3));  // done
        assert!(agy_step_is_terminal(4));  // canceled
        assert!(agy_step_is_terminal(5));  // cleared
        assert!(agy_step_is_terminal(7));  // error
        assert!(!agy_step_is_terminal(8)); // generating
        assert!(!agy_step_is_terminal(9)); // waiting for approval
        let st = |status| AgyStep { idx: 0, step_type: 15, status, payload: vec![] };
        assert!(agy_step_superseded(&[st(1), st(3)]));
        assert!(!agy_step_superseded(&[st(8)]));
        assert!(!agy_step_superseded(&[]));
    }

    #[test]
    fn agy_question_parses_questions_array_and_flat_schema() {
        // agy's actual ask_question tool schema
        let input = json!({
            "questions": [
                {
                    "question": "Which mode?",
                    "options": ["(Recommended) Fast", "Thorough"],
                    "is_multi_select": true
                },
                {
                    "question": "Deploy after?",
                    "options": ["Yes", "No"]
                }
            ]
        });
        let pq = agy_question(&input);
        assert_eq!(pq.question, "Which mode?");
        assert!(pq.multi_select);
        assert_eq!(pq.options.len(), 2);
        assert_eq!(pq.options[0].label, "(Recommended) Fast");
        assert_eq!(pq.questions.len(), 2);
        assert_eq!(pq.questions[1].question, "Deploy after?");

        // Flat fallback schema
        let flat = json!({ "Question": "Continue?", "Options": ["Yes", "No"] });
        let pq2 = agy_question(&flat);
        assert_eq!(pq2.question, "Continue?");
        assert_eq!(pq2.options.len(), 2);
    }
}

#[cfg(test)]
mod real_data {
    /// `AGY_DB=~/.gemini/antigravity-cli/conversations/<id>.db cargo test real_agy -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn real_agy_conversation_maps() {
        let path = std::env::var("AGY_DB").expect("AGY_DB");
        let steps = super::agy_steps_after(std::path::Path::new(&path), -1).await.unwrap();
        let mut kinds = std::collections::BTreeMap::new();
        for s in &steps {
            if let Some(ev) = super::map_agy_step(s, "") {
                *kinds.entry(ev.event_type.clone()).or_insert(0) += 1;
                if ev.event_type != "tool_result" {
                    println!("{} {} {}", s.idx, ev.event_type, ev.payload.to_string().chars().take(120).collect::<String>());
                }
            }
        }
        println!("{kinds:?}");
        assert!(kinds.contains_key("assistant") || kinds.contains_key("tool_use"));
    }
}
