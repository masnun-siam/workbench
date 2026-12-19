//! `@` mentions in agent inputs: project file suggestions and `@frontdoor` hand-offs.
//!
//! A message that mentions `@frontdoor` is never sent to the run's agent. It goes to the
//! run's linked front-door chat instead, with run context (title, project, the last agent
//! output) and the contents of any referenced files, because the front door has no file
//! access. The hand-off is recorded on the run as a Workbench-only `frontdoor_request`
//! event: the UI renders it as a card, and agents never see it.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::process::Command;

use crate::{
    error::{AppError, AppResult},
    models::{ProjectRecord, RunRecord},
    services::{frontdoor, hosts::{self, HostCtx}},
    state::AppState,
};

/// Run event kind for an `@frontdoor` hand-off (UI only; never typed into a terminal).
pub const FRONTDOOR_REQUEST_EVENT: &str = "frontdoor_request";

const MAX_LISTED: usize = 60_000;
const MAX_RESULTS: usize = 50;
/// About 8k tokens of the last agent output.
const MAX_OUTPUT_CHARS: usize = 32_000;
const MAX_FILE_BYTES: usize = 50 * 1024;
const MAX_FILES_BYTES: usize = 150 * 1024;
const MAX_DIR_ENTRIES: usize = 200;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MentionFile {
    /// Path relative to the root, `/`-separated. Folders end without a slash.
    pub path: String,
    /// `file` | `dir`
    pub kind: &'static str,
}

// ---------------------------------------------------------------------------
// Roots
// ---------------------------------------------------------------------------

async fn load_run(state: &AppState, id: &str) -> AppResult<RunRecord> {
    sqlx::query_as::<_, RunRecord>("SELECT * FROM runs WHERE id = ? AND mode != 'frontdoor'")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".into()))
}

async fn load_project(state: &AppState, id: &str) -> AppResult<ProjectRecord> {
    sqlx::query_as::<_, ProjectRecord>("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".into()))
}

/// Where `@` looks for files: a folder on the hub, or one on a machine.
#[derive(Debug, Clone)]
pub enum MentionRoot {
    Local(PathBuf),
    Remote { host: HostCtx, path: String },
}

impl MentionRoot {
    /// The folder as shown to the UI (`root` of `GET /api/mentions/files`).
    pub fn display(&self) -> String {
        match self {
            MentionRoot::Local(p) => p.to_string_lossy().into_owned(),
            MentionRoot::Remote { path, .. } => path.clone(),
        }
    }
    pub fn host_name(&self) -> Option<String> {
        match self {
            MentionRoot::Local(_) => None,
            MentionRoot::Remote { host, .. } => Some(host.name.clone()),
        }
    }
}

/// The root of a run or project: a run on a machine searches there; a project searches its
/// hub checkout, else (remote-only) its default / first machine location. A hub folder that is
/// not there gives no root.
async fn root_of(state: &AppState, run: Option<&RunRecord>, project: Option<&ProjectRecord>) -> Option<MentionRoot> {
    if let Some(r) = run {
        return match hosts::ctx_for(&state.pool, r.host_id.as_deref()).await {
            Some(host) => Some(MentionRoot::Remote { host, path: r.repo_path.clone() }),
            None if r.host_id.is_some() => None,
            None => Some(PathBuf::from(&r.repo_path)).filter(|p| p.is_dir()).map(MentionRoot::Local),
        };
    }
    let p = project?;
    if !super::projects::is_remote_only(p) {
        return Some(PathBuf::from(&p.path)).filter(|p| p.is_dir()).map(MentionRoot::Local);
    }
    let locs = hosts::project_locations(&state.pool, &p.id).await.ok()?;
    let loc = locs
        .iter()
        .find(|l| p.default_host_id.as_deref() == Some(l.host_id.as_str()))
        .or_else(|| locs.first())?;
    let host = hosts::ctx_for(&state.pool, Some(&loc.host_id)).await?;
    Some(MentionRoot::Remote { host, path: loc.path.clone() })
}

/// The folder `@` searches: the run's working directory, else the project's folder.
pub async fn resolve_root(state: &AppState, run_id: Option<&str>, project_id: Option<&str>) -> AppResult<Option<MentionRoot>> {
    if let Some(id) = run_id.filter(|s| !s.is_empty()) {
        let run = load_run(state, id).await?;
        return Ok(root_of(state, Some(&run), None).await);
    }
    if let Some(id) = project_id.filter(|s| !s.is_empty()) {
        let proj = load_project(state, id).await?;
        return Ok(root_of(state, None, Some(&proj)).await);
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// File suggestions
// ---------------------------------------------------------------------------

/// Tracked and untracked-but-not-ignored files (`git ls-files`); a plain walk outside git.
async fn list_all(root: &Path) -> Vec<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new("git")
            .arg("-C")
            .arg(root)
            .args(["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    if let Ok(Ok(o)) = out {
        if o.status.success() {
            let mut files: Vec<String> = o
                .stdout
                .split(|b| *b == 0)
                .filter(|s| !s.is_empty())
                .map(|s| String::from_utf8_lossy(s).into_owned())
                .collect();
            files.sort();
            files.dedup();
            files.truncate(MAX_LISTED);
            return files;
        }
    }
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || walk(&root)).await.unwrap_or_default()
}

fn walk(root: &Path) -> Vec<String> {
    const SKIP: &[&str] = &["node_modules", "target", "dist", "build", "vendor", "__pycache__"];
    walkdir::WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            e.depth() == 0 || !(name.starts_with('.') || SKIP.contains(&name.as_ref()))
        })
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.path().strip_prefix(root).ok().map(|p| p.to_string_lossy().replace('\\', "/")))
        .take(MAX_LISTED)
        .collect()
}

/// Files plus the folders that hold them.
fn with_dirs(files: Vec<String>) -> Vec<MentionFile> {
    let mut dirs = std::collections::BTreeSet::new();
    for f in &files {
        let mut p = f.as_str();
        while let Some(i) = p.rfind('/') {
            p = &p[..i];
            if !dirs.insert(p.to_string()) {
                break;
            }
        }
    }
    dirs.into_iter()
        .map(|path| MentionFile { path, kind: "dir" })
        .chain(files.into_iter().map(|path| MentionFile { path, kind: "file" }))
        .collect()
}

/// Higher is better; 0 = no match. Case-insensitive on the path and its last segment.
pub fn score(path: &str, q: &str) -> u32 {
    if q.is_empty() {
        return 1;
    }
    let p = path.to_lowercase();
    let name = p.rsplit('/').next().unwrap_or(&p);
    if name == q {
        return 1000;
    }
    if name.starts_with(q) {
        return 800;
    }
    if name.contains(q) {
        return 600;
    }
    if p.starts_with(q) {
        return 500;
    }
    if p.contains(q) {
        return 400;
    }
    // Subsequence on the path ("srvmen" → server/src/services/mentions.rs); tighter is better.
    match tightest_span(&p, q) {
        Some(span) => 100 + 99u32.saturating_sub((span - q.chars().count()) as u32),
        None => 0,
    }
}

/// Length of the shortest stretch of `hay` holding `q` as a subsequence (greedy per start).
fn tightest_span(hay: &str, q: &str) -> Option<usize> {
    let h: Vec<char> = hay.chars().collect();
    let q: Vec<char> = q.chars().collect();
    let first = *q.first()?;
    let mut best: Option<usize> = None;
    for start in (0..h.len()).filter(|&i| h[i] == first) {
        let mut qi = 1;
        let mut end = start;
        for (i, c) in h.iter().enumerate().skip(start + 1) {
            if qi == q.len() {
                break;
            }
            if *c == q[qi] {
                qi += 1;
                end = i;
            }
        }
        if qi == q.len() {
            let span = end - start + 1;
            best = Some(best.map_or(span, |b| b.min(span)));
        }
    }
    best
}

pub fn rank(entries: Vec<MentionFile>, query: &str, limit: usize) -> Vec<MentionFile> {
    let q = query.trim().trim_start_matches("./").to_lowercase();
    let mut scored: Vec<(u32, MentionFile)> = entries
        .into_iter()
        .filter_map(|e| {
            let s = score(&e.path, &q);
            (s > 0).then_some((s, e))
        })
        .collect();
    // Best score, then shallower paths, then alphabetical.
    scored.sort_by(|(sa, a), (sb, b)| {
        sb.cmp(sa)
            .then(a.path.matches('/').count().cmp(&b.path.matches('/').count()))
            .then(a.path.len().cmp(&b.path.len()))
            .then(a.path.cmp(&b.path))
    });
    scored.into_iter().take(limit).map(|(_, e)| e).collect()
}

pub async fn suggest(root: &MentionRoot, query: &str, limit: Option<usize>) -> Vec<MentionFile> {
    let files = match root {
        MentionRoot::Local(p) => list_all(p).await,
        MentionRoot::Remote { host, path } => list_remote(host, path).await,
    };
    rank(with_dirs(files), query, limit.unwrap_or(MAX_RESULTS).clamp(1, 200))
}

/// How long a machine's file list is reused (one SSH round trip per listing).
const REMOTE_LIST_TTL: Duration = Duration::from_secs(30);

fn remote_cache() -> &'static dashmap::DashMap<(String, String), (std::time::Instant, Vec<String>)> {
    static C: std::sync::OnceLock<dashmap::DashMap<(String, String), (std::time::Instant, Vec<String>)>> = std::sync::OnceLock::new();
    C.get_or_init(dashmap::DashMap::new)
}

/// Files of a folder on a machine: `git ls-files`, else a shallow `find`; cached 30s per
/// (machine, folder).
async fn list_remote(host: &HostCtx, path: &str) -> Vec<String> {
    let key = (host.id.clone(), path.to_string());
    if let Some(hit) = remote_cache().get(&key) {
        if hit.0.elapsed() < REMOTE_LIST_TTL {
            return hit.1.clone();
        }
    }
    let git = hosts::remote_exec(&host.name, Some(path), &["git", "ls-files"], 20).await;
    let text = match git {
        Ok(o) if o.ok() => Some(o.text()),
        _ => hosts::remote_exec(&host.name, Some(path), &["find", ".", "-maxdepth", "4", "-type", "f"], 20)
            .await
            .ok()
            .filter(|o| o.ok())
            .map(|o| o.text()),
    };
    let mut files: Vec<String> = text
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().trim_start_matches("./").to_string())
        .filter(|l| !l.is_empty())
        .collect();
    files.sort();
    files.dedup();
    files.truncate(MAX_LISTED);
    remote_cache().insert(key, (std::time::Instant::now(), files.clone()));
    files
}

// ---------------------------------------------------------------------------
// @frontdoor hand-off
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct FrontdoorMentionReq {
    #[serde(default)]
    pub message: String,
    pub run_id: Option<String>,
    pub project_id: Option<String>,
    /// Referenced paths relative to the run's (or project's) folder.
    #[serde(default)]
    pub files: Vec<String>,
    /// The front-door engine/model picked in the UI; a linked chat keeps its own engine.
    pub engine: Option<String>,
    pub model: Option<String>,
}

const FRONTDOOR_TOKEN: &[u8] = b"@frontdoor";

/// Byte ranges of `@frontdoor` used as its own word (case-insensitive).
fn frontdoor_tokens(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let n = FRONTDOOR_TOKEN.len();
    let mut out = Vec::new();
    let mut i = 0;
    while i + n <= b.len() {
        let starts_word = i == 0 || b[i - 1].is_ascii_whitespace();
        let ends_word = i + n == b.len() || !(b[i + n].is_ascii_alphanumeric() || matches!(b[i + n], b'_' | b'-' | b'.' | b'@'));
        if starts_word && ends_word && b[i..i + n].eq_ignore_ascii_case(FRONTDOOR_TOKEN) {
            out.push((i, i + n));
            i += n;
        } else {
            i += 1;
        }
    }
    out
}

/// `@frontdoor` anywhere in the text, as its own word.
#[cfg(test)]
pub fn mentions_frontdoor(text: &str) -> bool {
    !frontdoor_tokens(text).is_empty()
}

/// The message without the `@frontdoor` token(s), spacing tidied.
pub fn strip_frontdoor(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (s, e) in frontdoor_tokens(text) {
        out.push_str(&text[last..s]);
        last = e;
        // Drop one following space so "a @frontdoor b" → "a b".
        if text[last..].starts_with(' ') {
            last += 1;
        }
    }
    out.push_str(&text[last..]);
    out.trim().to_string()
}

/// The chat an earlier `@frontdoor` from this run went to, if it still exists.
async fn linked_chat(state: &AppState, run_id: &str) -> Option<String> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT payload_json FROM run_events WHERE run_id = ? AND event_type = ? ORDER BY seq DESC LIMIT 20",
    )
    .bind(run_id)
    .bind(FRONTDOOR_REQUEST_EVENT)
    .fetch_all(&state.pool)
    .await
    .ok()?;
    for (payload,) in rows {
        let Some(chat) = serde_json::from_str::<Value>(&payload)
            .ok()
            .and_then(|v| v.get("chat_id").and_then(Value::as_str).map(str::to_string))
        else {
            continue;
        };
        let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM runs WHERE id = ? AND mode = 'frontdoor'")
            .bind(&chat)
            .fetch_optional(&state.pool)
            .await
            .ok()?;
        if exists.is_some() {
            return Some(chat);
        }
    }
    None
}

/// The agent's latest output: the assistant messages after the last user prompt or reply.
pub async fn last_agent_output(state: &AppState, run_id: &str) -> String {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT event_type, payload_json FROM run_events
         WHERE run_id = ? AND event_type IN ('assistant', 'user_reply', 'user_prompt')
         ORDER BY seq DESC LIMIT 400",
    )
    .bind(run_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let mut parts = Vec::new();
    for (kind, payload) in rows {
        if kind != "assistant" {
            if parts.is_empty() {
                continue;
            }
            break;
        }
        let text = serde_json::from_str::<Value>(&payload)
            .ok()
            .and_then(|v| v.get("text").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        if !text.trim().is_empty() {
            parts.push(text);
        }
    }
    parts.reverse();
    tail_chars(&parts.join("\n\n"), MAX_OUTPUT_CHARS)
}

fn tail_chars(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let tail: String = s.chars().skip(n - max).collect();
    format!("[…earlier output cut]\n{tail}")
}

/// `rel` inside `root`, or an error (no `..` escapes, no symlinks out of the root).
fn safe_join(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let rel = rel.trim().trim_start_matches("./");
    if rel.is_empty() || Path::new(rel).is_absolute() {
        return Err(AppError::BadRequest(format!("Invalid file reference '{rel}'")));
    }
    let root = root.canonicalize().map_err(|e| AppError::Internal(e.into()))?;
    let full = root
        .join(rel)
        .canonicalize()
        .map_err(|_| AppError::BadRequest(format!("File not found: {rel}")))?;
    if !full.starts_with(&root) {
        return Err(AppError::BadRequest(format!("File is outside the project: {rel}")));
    }
    Ok(full)
}

/// Referenced files as text blocks, within the per-file and total caps.
pub fn file_blocks(root: &Path, files: &[String]) -> AppResult<String> {
    let mut out = String::new();
    let mut total = 0usize;
    let mut seen = std::collections::HashSet::new();
    for rel in files {
        let rel = rel.trim().trim_start_matches("./").trim_end_matches('/').to_string();
        if rel.is_empty() || !seen.insert(rel.clone()) {
            continue;
        }
        let path = match safe_join(root, &rel) {
            Ok(p) => p,
            Err(AppError::BadRequest(why)) if why.starts_with("File not found") => {
                out.push_str(&format!("--- @{rel}: no such file in the project (maybe not a file reference) ---\n\n"));
                continue;
            }
            Err(e) => return Err(e),
        };
        if path.is_dir() {
            let mut names: Vec<String> = std::fs::read_dir(&path)
                .map(|rd| {
                    rd.filter_map(Result::ok)
                        .map(|e| {
                            let n = e.file_name().to_string_lossy().into_owned();
                            if e.path().is_dir() { format!("{n}/") } else { n }
                        })
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            let more = names.len().saturating_sub(MAX_DIR_ENTRIES);
            names.truncate(MAX_DIR_ENTRIES);
            out.push_str(&format!("--- folder: {rel}/ ---\n{}\n", names.join("\n")));
            if more > 0 {
                out.push_str(&format!("[… {more} more entries]\n"));
            }
            out.push_str("--- end folder ---\n\n");
            continue;
        }
        let budget = MAX_FILE_BYTES.min(MAX_FILES_BYTES.saturating_sub(total));
        if budget == 0 {
            out.push_str(&format!("--- file: {rel} (left out: total size cap reached) ---\n\n"));
            continue;
        }
        let bytes = std::fs::read(&path).map_err(|e| AppError::Internal(e.into()))?;
        if bytes.iter().take(8000).any(|b| *b == 0) {
            out.push_str(&format!("--- file: {rel} (binary, {} bytes; contents left out) ---\n\n", bytes.len()));
            continue;
        }
        let cut = bytes.len() > budget;
        let mut end = bytes.len().min(budget);
        while end > 0 && end < bytes.len() && (bytes[end] & 0xC0) == 0x80 {
            end -= 1;
        }
        let text = String::from_utf8_lossy(&bytes[..end]);
        total += end;
        let note = if cut { format!(" (cut to the first {end} of {} bytes)", bytes.len()) } else { String::new() };
        out.push_str(&format!("--- file: {rel}{note} ---\n{text}\n--- end file ---\n\n"));
    }
    Ok(out.trim_end().to_string())
}

/// `rel` as a path under a remote root: no absolute paths, no `..`.
fn remote_rel(rel: &str) -> AppResult<String> {
    let rel = rel.trim().trim_start_matches("./").trim_end_matches('/');
    if rel.is_empty() || rel.starts_with('/') || rel.split('/').any(|c| c == "..") {
        return Err(AppError::BadRequest(format!("Invalid file reference '{rel}'")));
    }
    Ok(rel.to_string())
}

/// Referenced files of a folder on a machine as text blocks (same caps as `file_blocks`),
/// read with `hc file read`.
pub async fn file_blocks_remote(host: &HostCtx, root: &str, files: &[String]) -> AppResult<String> {
    let mut out = String::new();
    let mut total = 0usize;
    let mut seen = std::collections::HashSet::new();
    for raw in files {
        let rel = remote_rel(raw)?;
        if !seen.insert(rel.clone()) {
            continue;
        }
        let full = format!("{}/{rel}", root.trim_end_matches('/'));
        // D<newline>listing for a folder, F for a file, N for nothing.
        let probe = "if [ -d \"$1\" ]; then echo D; ls -1Ap -- \"$1\"; elif [ -f \"$1\" ]; then echo F; else echo N; fi";
        let kind = hosts::remote_exec(&host.name, Some(root), &["sh", "-c", probe, "sh", &rel], 20)
            .await
            .map_err(|e| AppError::BadGateway(e.to_string()))?
            .text();
        let mut lines = kind.lines();
        match lines.next() {
            Some("D") => {
                let mut names: Vec<String> = lines.map(String::from).collect();
                names.sort();
                let more = names.len().saturating_sub(MAX_DIR_ENTRIES);
                names.truncate(MAX_DIR_ENTRIES);
                out.push_str(&format!("--- folder: {rel}/ ---\n{}\n", names.join("\n")));
                if more > 0 {
                    out.push_str(&format!("[… {more} more entries]\n"));
                }
                out.push_str("--- end folder ---\n\n");
            }
            Some("F") => {
                let budget = MAX_FILE_BYTES.min(MAX_FILES_BYTES.saturating_sub(total));
                if budget == 0 {
                    out.push_str(&format!("--- file: {rel} (left out: total size cap reached) ---\n\n"));
                    continue;
                }
                let bytes = hosts::remote_read_file(&host.name, &full, budget + 1)
                    .await
                    .map_err(|e| AppError::BadGateway(e.to_string()))?;
                out.push_str(&render_file_block(&rel, &bytes, budget, &mut total));
            }
            _ => out.push_str(&format!("--- @{rel}: no such file in the project (maybe not a file reference) ---\n\n")),
        }
    }
    Ok(out.trim_end().to_string())
}

/// One `--- file: … ---` block of `bytes` within `budget`; adds the bytes used to `total`.
fn render_file_block(rel: &str, bytes: &[u8], budget: usize, total: &mut usize) -> String {
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return format!("--- file: {rel} (binary, {} bytes; contents left out) ---\n\n", bytes.len());
    }
    let cut = bytes.len() > budget;
    let mut end = bytes.len().min(budget);
    while end > 0 && end < bytes.len() && (bytes[end] & 0xC0) == 0x80 {
        end -= 1;
    }
    let text = String::from_utf8_lossy(&bytes[..end]);
    *total += end;
    let note = if cut { format!(" (cut to the first {end} bytes)") } else { String::new() };
    format!("--- file: {rel}{note} ---\n{text}\n--- end file ---\n\n")
}

/// Referenced files of any root as text blocks.
pub async fn file_blocks_for(root: &MentionRoot, files: &[String]) -> AppResult<String> {
    match root {
        MentionRoot::Local(p) => file_blocks(p, files),
        MentionRoot::Remote { host, path } => file_blocks_remote(host, path, files).await,
    }
}

/// What frontdoor receives on top of the user's words.
fn build_extra(run: Option<&RunRecord>, project: Option<&ProjectRecord>, output: &str, files: &str) -> String {
    let mut s = String::new();
    if let Some(r) = run {
        s.push_str(&format!(
            "[source run] id={} title=\"{}\" engine={} status={}{} link=/?tab=runs&run={}\n",
            r.id,
            r.title.replace('"', "'"),
            r.engine,
            r.status,
            project.map(|p| format!(" project=\"{}\" project_id={}", p.name, p.id)).unwrap_or_default(),
            r.id,
        ));
        s.push_str(&format!(
            "The user sent this from inside that agent run. Do not message the run. When you create something from it, link it back: \
             quick_notes_write create takes context {{\"run_id\":\"{id}\",{proj}\"label\":\"Run: {title}\"}}; \
             for tasks_update create, end the notes with \"Source run: /?tab=runs&run={id}\".\n",
            id = r.id,
            proj = project.map(|p| format!("\"project_id\":\"{}\",\"project_name\":\"{}\",", p.id, p.name)).unwrap_or_default(),
            title = r.title.replace('"', "'").chars().take(80).collect::<String>(),
        ));
        if output.trim().is_empty() {
            s.push_str("\n(The run has no agent output yet.)\n");
        } else {
            s.push_str(&format!(
                "\n\"This\" in the user's message usually means the agent's latest output:\n--- latest agent output ---\n{output}\n--- end agent output ---\n"
            ));
        }
    } else if let Some(p) = project {
        s.push_str(&format!("[source project] name=\"{}\" project_id={}\n", p.name, p.id));
    }
    if !files.is_empty() {
        s.push_str(&format!("\nReferenced files (read by Workbench for you):\n{files}\n"));
    }
    s.trim().to_string()
}

/// Sends an `@frontdoor` message: to the run's linked chat (or a new one), or a new chat from home.
pub async fn send_to_frontdoor(state: &AppState, req: FrontdoorMentionReq) -> AppResult<(RunRecord, bool)> {
    let text = strip_frontdoor(&req.message);
    if text.is_empty() && req.files.is_empty() {
        return Err(AppError::BadRequest("Tell frontdoor what to do after @frontdoor".into()));
    }
    let run = match req.run_id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => Some(load_run(state, id).await?),
        None => None,
    };
    let project_id = run.as_ref().and_then(|r| r.project_id.clone()).or(req.project_id.clone()).filter(|s| !s.is_empty());
    let project = match project_id.as_deref() {
        Some(id) => load_project(state, id).await.ok(),
        None => None,
    };
    let root = match &run {
        Some(r) => root_of(state, Some(r), None).await,
        None => match project.as_ref() {
            Some(p) => root_of(state, None, Some(p)).await,
            None => None,
        },
    };
    let files = match (&root, req.files.is_empty()) {
        (_, true) => String::new(),
        (Some(root), false) => file_blocks_for(root, &req.files).await?,
        (None, false) => return Err(AppError::BadRequest("Pick a project to reference files".into())),
    };
    let output = match &run {
        Some(r) => last_agent_output(state, &r.id).await,
        None => String::new(),
    };
    let extra = build_extra(run.as_ref(), project.as_ref(), &output, &files);
    let shown = if text.is_empty() { "Look at the referenced files.".to_string() } else { text.clone() };

    let mut context = json!({ "page": if run.is_some() { "runs" } else { "home" } });
    if let Some(r) = &run {
        context["run"] = json!(r.id);
    }
    if let Some(p) = &project {
        context["project"] = json!(p.name);
    }
    let mention = json!({ "run_id": run.as_ref().map(|r| r.id.clone()), "files": req.files });

    let existing = match &run {
        Some(r) => linked_chat(state, &r.id).await,
        None => None,
    };
    let (chat, created) = match existing {
        Some(chat_id) => {
            let chat: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?").bind(&chat_id).fetch_one(&state.pool).await?;
            // Hermes chats ignore the model; a Claude chat takes the picked Claude model.
            let model = if chat.engine == "hermes" { None } else { req.model.as_deref() };
            frontdoor::start_turn_with(state, &chat_id, &shown, Some(&extra), Some(mention), None, model, Some(context), vec![]).await?;
            let chat: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?").bind(&chat_id).fetch_one(&state.pool).await?;
            (chat, false)
        }
        None => {
            let title = run.as_ref().map(|r| format!("From run: {}", r.title.chars().take(60).collect::<String>()));
            let chat = frontdoor::create_chat_with(
                state,
                &shown,
                Some(&extra),
                Some(mention),
                title,
                req.engine.as_deref(),
                req.model.as_deref(),
                Some(context),
                vec![],
            )
            .await?;
            (chat, true)
        }
    };

    if let Some(r) = &run {
        let seq = state.runner.next_seq(&r.id).await;
        let _ = state
            .runner
            .record_event(
                &r.id,
                seq,
                FRONTDOOR_REQUEST_EVENT,
                json!({ "text": req.message.trim(), "chat_id": chat.id, "files": req.files, "new_chat": created }),
                None,
            )
            .await;
    }
    Ok((chat, created))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_frontdoor_mentions() {
        assert_eq!(strip_frontdoor("@frontdoor save this as a note"), "save this as a note");
        assert_eq!(strip_frontdoor("save this @frontdoor as a note"), "save this as a note");
        assert_eq!(strip_frontdoor("save @FrontDoor"), "save");
        assert!(mentions_frontdoor("hey @frontdoor"));
        assert!(!mentions_frontdoor("email me@frontdoor.dev"));
        assert!(!mentions_frontdoor("@frontdoors are nice"));
        assert!(!mentions_frontdoor("@frontdoor-x"));
    }

    #[test]
    fn ranks_name_matches_first() {
        let all = with_dirs(vec![
            "server/src/services/mentions.rs".into(),
            "web/src/components/MentionMenu.tsx".into(),
            "README.md".into(),
        ]);
        let r = rank(all.clone(), "mention", 10);
        assert_eq!(r[0].path, "server/src/services/mentions.rs");
        assert!(r.iter().any(|e| e.path == "web/src/components/MentionMenu.tsx"));
        assert!(!r.iter().any(|e| e.path == "README.md"));
        let dirs = rank(all.clone(), "services", 10);
        assert_eq!(dirs[0], MentionFile { path: "server/src/services".into(), kind: "dir" });
        assert_eq!(rank(all, "srvmen", 10)[0].path, "server/src/services/mentions.rs");
        let noisy = with_dirs(vec!["server/migrations/0010_auto_end.sql".into(), "server/src/services/mentions.rs".into()]);
        assert_eq!(rank(noisy, "srvmen", 10)[0].path, "server/src/services/mentions.rs");
    }

    #[test]
    fn file_blocks_stay_in_root_and_cap_size() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "hello").unwrap();
        std::fs::write(dir.path().join("big.txt"), "x".repeat(MAX_FILE_BYTES + 10)).unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub/b.rs"), "fn b() {}").unwrap();
        let out = file_blocks(dir.path(), &["a.txt".into(), "big.txt".into(), "sub".into()]).unwrap();
        assert!(out.contains("--- file: a.txt ---\nhello"));
        assert!(out.contains("big.txt (cut to the first"));
        assert!(out.contains("--- folder: sub/ ---\nb.rs"));
        assert!(file_blocks(dir.path(), &["missing.txt".into()]).unwrap().contains("no such file"));
        assert!(file_blocks(dir.path(), &["../../../../../../etc/passwd".into()]).is_err());
        assert!(file_blocks(dir.path(), &["/etc/passwd".into()]).is_err());
    }

    #[test]
    fn extra_carries_run_context_and_link_back() {
        let mut run = crate::services::runner::make_run_record(
            Some("p1".into()), "/repo".into(), None, "Fix \"login\"".into(), "x".into(), "claude".into(),
            "accept-edits".into(), None, None, None, false,
        );
        run.id = "r1".into();
        let x = build_extra(Some(&run), None, "Decision: use JWT.", "--- file: a.rs ---\nfn a() {}\n--- end file ---");
        assert!(x.starts_with("[source run] id=r1 title=\"Fix 'login'\" engine=claude"));
        assert!(x.contains("quick_notes_write create takes context {\"run_id\":\"r1\","));
        assert!(x.contains("Source run: /?tab=runs&run=r1"));
        assert!(x.contains("--- latest agent output ---\nDecision: use JWT.\n--- end agent output ---"));
        assert!(x.contains("Referenced files (read by Workbench for you):\n--- file: a.rs ---"));
        assert!(build_extra(Some(&run), None, "  ", "").contains("(The run has no agent output yet.)"));
    }

    #[test]
    fn tail_keeps_the_end() {
        let s = "a".repeat(10) + "END";
        let t = tail_chars(&s, 5);
        assert!(t.ends_with("aaEND"));
        assert!(t.starts_with("[…earlier output cut]"));
    }
}
