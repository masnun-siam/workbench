use std::path::PathBuf;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{DocCommentRecord, ProjectRecord},
    services::{
        notes::{self, MoveNoteResult, NoteEntry},
        runner::make_run_record,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct NotesTreeQuery {
    pub source: Option<String>, // "obsidian" | "meetings" | "project"
    pub project_id: Option<String>,
    pub q: Option<String>,
    pub limit: Option<usize>,
    /// Limit to this folder (relative to the source root).
    pub folder: Option<String>,
    /// `content`: answer `q` from the vault index (Obsidian only).
    pub scope: Option<String>,
    /// `true`: return `{entries, folders, mode}` instead of a bare array (epic #1 D1).
    pub envelope: Option<bool>,
}

/// Most results a content search returns.
const CONTENT_SEARCH_MAX: usize = 50;

#[derive(Debug, Deserialize)]
pub struct FilePathQuery {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct ResolveNoteQuery {
    pub path: String,
    pub repo_path: Option<String>,
    pub branch: Option<String>,
    pub run_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WriteNoteReq {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct MoveNoteReq {
    pub path: String,
    pub new_name: Option<String>,
    pub target_folder: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCommentReq {
    pub file_path: String,
    pub anchor_quote: Option<String>,
    pub anchor_prefix: Option<String>,
    pub anchor_suffix: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub body: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCommentReq {
    pub status: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DispatchCommentsReq {
    pub file_path: String,
    pub engine: Option<String>,
    pub permission_mode: Option<String>,
    pub extra_instructions: Option<String>,
    pub target_run_id: Option<String>,
    pub display_path: Option<String>,
    pub branch: Option<String>,
}

async fn load_allowed_roots(state: &AppState) -> AppResult<(crate::models::WorkbenchSettings, Vec<PathBuf>)> {
    let settings = db::get_settings(&state.pool).await?;
    let project_paths: Vec<(String,)> = sqlx::query_as("SELECT path FROM projects")
        .fetch_all(&state.pool)
        .await?;
    let run_paths: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT repo_path FROM runs WHERE repo_path != '' AND repo_path != '/'",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut paths: Vec<String> = project_paths.into_iter().map(|p| p.0).collect();
    for (rp,) in run_paths {
        if !paths.contains(&rp) {
            paths.push(rp);
        }
    }
    let roots = notes::allowed_roots(&settings, &paths);
    Ok((settings, roots))
}

pub async fn list_notes_tree(
    State(state): State<AppState>,
    Query(q): Query<NotesTreeQuery>,
) -> AppResult<Json<Value>> {
    let settings = db::get_settings(&state.pool).await?;
    let source = q.source.as_deref().unwrap_or("obsidian");
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let envelope = q.envelope.unwrap_or(false);
    let content = match q.scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("files") => false,
        Some("content") => true,
        Some(other) => return Err(AppError::BadRequest(format!("unknown scope '{other}'"))),
    };

    let is_obsidian = !matches!(source, "meetings" | "project");
    if content && !is_obsidian {
        return Err(AppError::BadRequest("scope=content is only available for the Obsidian source".into()));
    }

    if let Some(f) = q.folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        notes::check_subfolder_syntax(f).map_err(|e| AppError::BadRequest(e.to_string()))?;
    }

    let root = match source {
        "meetings" => PathBuf::from(&settings.meeting_manager_folder),
        "project" => {
            let pid = q
                .project_id
                .as_deref()
                .ok_or_else(|| AppError::BadRequest("project_id required for project source".to_string()))?;
            let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
                .bind(pid)
                .fetch_optional(&state.pool)
                .await?
                .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
            PathBuf::from(proj.path)
        }
        _ => PathBuf::from(&settings.obsidian_vault_path),
    };
    let wrap = |entries: Vec<NoteEntry>, folders: Vec<String>, mode: &str| -> AppResult<Json<Value>> {
        if envelope {
            Ok(Json(json!({ "entries": entries, "folders": folders, "mode": mode })))
        } else {
            Ok(Json(serde_json::to_value(entries).map_err(anyhow::Error::from)?))
        }
    };

    if content {
        return content_search(&state, &settings, &q, envelope).await;
    }

    if root.as_os_str().is_empty() || !root.is_dir() {
        return wrap(Vec::new(), Vec::new(), "files");
    }

    let folder = match q.folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        Some(f) => Some(notes::resolve_subfolder(&root, f).map_err(|e| AppError::BadRequest(e.to_string()))?),
        None => None,
    };

    let query_str = q.q.clone();
    let (entries, folders) = tokio::task::spawn_blocking(move || {
        let entries = notes::list_markdown_files_in(&root, folder.as_deref(), query_str.as_deref(), limit);
        let folders = if envelope { notes::top_level_folders(&root) } else { Vec::new() };
        (entries, folders)
    })
    .await
    .map_err(|e| anyhow::anyhow!("spawn_blocking failed: {e}"))?;

    wrap(entries, folders, "files")
}

/// `scope=content`: notes matching `q` from the vault index, best first, one
/// entry per note, dot-folder notes left out. 409 when the index is off or empty.
async fn content_search(
    state: &AppState,
    settings: &crate::models::WorkbenchSettings,
    q: &NotesTreeQuery,
    envelope: bool,
) -> AppResult<Json<Value>> {
    use crate::services::vault_rag;

    let unavailable = || AppError::Conflict("vault index unavailable".into());
    let root = PathBuf::from(settings.obsidian_vault_path.trim());
    if !settings.vault_rag_enabled || settings.obsidian_vault_path.trim().is_empty() || !root.is_dir() {
        return Err(unavailable());
    }
    if vault_rag::indexed_note_count(state).await? == 0 {
        return Err(unavailable());
    }
    let folder_rel = match q.folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        Some(f) => {
            notes::resolve_subfolder(&root, f).map_err(|e| AppError::BadRequest(e.to_string()))?;
            Some(f.trim_matches('/').to_string())
        }
        None => None,
    };
    let query = q.q.as_deref().map(str::trim).unwrap_or("").to_string();
    let folders = if envelope { notes::top_level_folders(&root) } else { Vec::new() };
    if query.is_empty() {
        return Ok(Json(if envelope {
            json!({ "entries": [], "folders": folders, "mode": "files" })
        } else {
            json!([])
        }));
    }
    let limit = q.limit.unwrap_or(CONTENT_SEARCH_MAX).clamp(1, CONTENT_SEARCH_MAX);
    let resp = vault_rag::search_capped(
        state,
        vault_rag::SearchParams { query, k: Some(limit), folder: folder_rel, tag: None, since: None },
        CONTENT_SEARCH_MAX,
        true,
    )
    .await?;
    let mode = content_mode(resp.mode);
    let entries: Vec<NoteEntry> = resp.results.into_iter().map(|h| hit_to_entry(&root, h)).collect();
    Ok(Json(if envelope {
        json!({ "entries": entries, "folders": folders, "mode": mode })
    } else {
        serde_json::to_value(entries).map_err(anyhow::Error::from)?
    }))
}

/// Envelope `mode` for a vault search mode: `hybrid` is `semantic`, `fts` is `keyword`.
pub fn content_mode(search_mode: &str) -> &'static str {
    if search_mode == "hybrid" {
        "semantic"
    } else {
        "keyword"
    }
}

fn hit_to_entry(root: &std::path::Path, h: crate::services::vault_rag::Hit) -> NoteEntry {
    let path = std::path::Path::new(&h.path);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let rel_path = path.strip_prefix(root).unwrap_or(path).to_string_lossy().to_string();
    let folder = std::path::Path::new(&rel_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let meta = std::fs::metadata(path).ok();
    let modified_at = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .map(|t| chrono::DateTime::<Utc>::from(t).to_rfc3339())
        .unwrap_or_default();
    let (meeting_date, meeting_time, meeting_title) = notes::parse_meeting_filename(&name);
    NoteEntry {
        path: h.path.clone(),
        rel_path,
        name,
        folder,
        modified_at,
        size_bytes: meta.map(|m| m.len()).unwrap_or(0),
        meeting_date,
        meeting_time,
        meeting_title,
        preview: h.snippet,
        title: notes::read_preview_and_title(path).1,
    }
}

pub async fn list_meetings(
    State(state): State<AppState>,
    Query(q): Query<NotesTreeQuery>,
) -> AppResult<Json<Vec<NoteEntry>>> {
    let settings = db::get_settings(&state.pool).await?;
    if settings.meeting_manager_folder.trim().is_empty() {
        return Ok(Json(Vec::new()));
    }
    let root = PathBuf::from(&settings.meeting_manager_folder);
    let query_str = q.q.clone();
    let limit = q.limit.unwrap_or(200).clamp(1, 500);

    let entries = tokio::task::spawn_blocking(move || {
        notes::list_markdown_files(&root, query_str.as_deref(), limit)
    })
    .await
    .map_err(|e| anyhow::anyhow!("spawn_blocking failed: {e}"))?;

    Ok(Json(entries))
}

/// jev insights for one meeting note (`?path=`): main project + whether it has action items for the author.
pub async fn meeting_insights(
    State(state): State<AppState>,
    Query(q): Query<FilePathQuery>,
) -> AppResult<Json<Value>> {
    let (_, roots) = load_allowed_roots(&state).await?;
    let safe_path = notes::ensure_path_in_roots(std::path::Path::new(&q.path), &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let content = std::fs::read_to_string(&safe_path)
        .map_err(|e| AppError::NotFound(format!("Could not read file: {e}")))?;
    let projects: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM projects ORDER BY name COLLATE NOCASE")
        .fetch_all(&state.pool)
        .await?;
    let insights = notes::meeting_insights(&state.pool, &projects, &content).await;
    Ok(Json(json!({ "insights": insights })))
}

pub async fn resolve_note_file(
    State(state): State<AppState>,
    Query(q): Query<ResolveNoteQuery>,
) -> AppResult<Json<notes::ResolvedNote>> {
    let (_, roots) = load_allowed_roots(&state).await?;

    let mut repo_path = q
        .repo_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    if repo_path.is_none() {
        if let Some(ref run_id) = q.run_id {
            let row: Option<(String,)> =
                sqlx::query_as("SELECT repo_path FROM runs WHERE id = ?")
                    .bind(run_id)
                    .fetch_optional(&state.pool)
                    .await?;
            if let Some((rp,)) = row {
                if !rp.trim().is_empty() {
                    repo_path = Some(PathBuf::from(rp));
                }
            }
        }
    }

    let gh_rows: Vec<(Option<String>, String)> =
        sqlx::query_as("SELECT github_repo, path FROM projects WHERE github_repo IS NOT NULL")
            .fetch_all(&state.pool)
            .await?;
    let gh_map: Vec<(String, String)> = gh_rows
        .into_iter()
        .filter_map(|(gh, p)| gh.map(|g| (g, p)))
        .collect();

    let raw_href = q.path.clone();
    let branch = q.branch.clone();
    let resolved = tokio::task::spawn_blocking(move || {
        notes::resolve_markdown_link(
            &raw_href,
            repo_path.as_deref(),
            branch.as_deref(),
            &roots,
            &gh_map,
        )
    })
    .await
    .map_err(|e| anyhow::anyhow!("spawn_blocking failed: {e}"))?
    .map_err(|e| {
        let msg = e.to_string();
        if msg.contains("Access denied") {
            AppError::BadRequest(msg)
        } else {
            AppError::NotFound(msg)
        }
    })?;

    Ok(Json(resolved))
}

pub async fn read_note_file(
    State(state): State<AppState>,
    Query(q): Query<FilePathQuery>,
) -> AppResult<Json<Value>> {
    let (_, roots) = load_allowed_roots(&state).await?;
    let target = notes::parse_note_target(&q.path, &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let key = target.canonical_key();
    let content = tokio::task::spawn_blocking(move || notes::read_note_target(&target))
        .await
        .map_err(|e| anyhow::anyhow!("spawn_blocking failed: {e}"))?
        .map_err(|e| AppError::NotFound(e.to_string()))?;

    Ok(Json(json!({
        "path": key,
        "content": content,
    })))
}

pub async fn write_note_file(
    State(state): State<AppState>,
    Json(req): Json<WriteNoteReq>,
) -> AppResult<Json<Value>> {
    let (_, roots) = load_allowed_roots(&state).await?;
    let safe_path = notes::ensure_path_in_roots(std::path::Path::new(&req.path), &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;

    std::fs::write(&safe_path, &req.content)
        .map_err(|e| AppError::BadRequest(format!("Failed to write note: {e}")))?;

    Ok(Json(json!({
        "saved": true,
        "path": safe_path.to_string_lossy(),
    })))
}

pub async fn move_note_file(
    State(state): State<AppState>,
    Json(req): Json<MoveNoteReq>,
) -> AppResult<Json<MoveNoteResult>> {
    let (settings, roots) = load_allowed_roots(&state).await?;
    let safe_path = notes::ensure_path_in_roots(std::path::Path::new(&req.path), &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    if !safe_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Note file not found: {}",
            safe_path.display()
        )));
    }

    let vault_root = if !settings.obsidian_vault_path.trim().is_empty() {
        Some(PathBuf::from(&settings.obsidian_vault_path))
    } else {
        None
    };

    let result = notes::move_or_rename_note(
        vault_root.as_deref(),
        &safe_path,
        req.new_name.as_deref(),
        req.target_folder.as_deref(),
    )
    .await
    .map_err(|e| AppError::BadRequest(e.to_string()))?;

    // Keep comments attached to the moved/renamed path
    let _ = sqlx::query("UPDATE doc_comments SET file_path = ? WHERE file_path = ?")
        .bind(&result.new_path)
        .bind(safe_path.to_string_lossy().as_ref())
        .execute(&state.pool)
        .await;

    Ok(Json(result))
}

pub async fn list_comments(
    State(state): State<AppState>,
    Query(q): Query<FilePathQuery>,
) -> AppResult<Json<Vec<DocCommentRecord>>> {
    let (_, roots) = load_allowed_roots(&state).await?;
    let target = notes::parse_note_target(&q.path, &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let canonical_str = target.canonical_key();

    let rows: Vec<DocCommentRecord> = sqlx::query_as(
        "SELECT * FROM doc_comments WHERE file_path = ? ORDER BY created_at ASC",
    )
    .bind(&canonical_str)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn create_comment(
    State(state): State<AppState>,
    Json(req): Json<CreateCommentReq>,
) -> AppResult<Json<DocCommentRecord>> {
    if req.body.trim().is_empty() {
        return Err(AppError::BadRequest("Comment body cannot be empty".to_string()));
    }
    let (_, roots) = load_allowed_roots(&state).await?;
    let target = notes::parse_note_target(&req.file_path, &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let canonical_str = target.canonical_key();

    sqlx::query(
        "INSERT INTO doc_comments (id, file_path, anchor_quote, anchor_prefix, anchor_suffix, start_line, end_line, body, status, dispatched_run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?)",
    )
    .bind(&id)
    .bind(&canonical_str)
    .bind(req.anchor_quote.unwrap_or_default())
    .bind(req.anchor_prefix)
    .bind(req.anchor_suffix)
    .bind(req.start_line)
    .bind(req.end_line)
    .bind(req.body.trim())
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let saved: DocCommentRecord = sqlx::query_as("SELECT * FROM doc_comments WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(saved))
}

pub async fn update_comment(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateCommentReq>,
) -> AppResult<Json<DocCommentRecord>> {
    let existing: DocCommentRecord = sqlx::query_as("SELECT * FROM doc_comments WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Comment not found".to_string()))?;

    let status = req.status.unwrap_or(existing.status);
    if !matches!(status.as_str(), "open" | "sent" | "resolved") {
        return Err(AppError::BadRequest(format!(
            "Invalid comment status: {status}"
        )));
    }
    let body = req.body.unwrap_or(existing.body);
    if body.trim().is_empty() {
        return Err(AppError::BadRequest("Comment body cannot be empty".to_string()));
    }

    sqlx::query("UPDATE doc_comments SET status = ?, body = ? WHERE id = ?")
        .bind(status)
        .bind(body)
        .bind(&id)
        .execute(&state.pool)
        .await?;

    let updated: DocCommentRecord = sqlx::query_as("SELECT * FROM doc_comments WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(updated))
}

pub async fn delete_comment(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM doc_comments WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "deleted": true })))
}

pub async fn dispatch_comments(
    State(state): State<AppState>,
    Json(req): Json<DispatchCommentsReq>,
) -> AppResult<Json<Value>> {
    let (settings, roots) = load_allowed_roots(&state).await?;
    let target = notes::parse_note_target(&req.file_path, &roots)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let canonical_str = target.canonical_key();

    let comments: Vec<DocCommentRecord> = sqlx::query_as(
        "SELECT * FROM doc_comments WHERE file_path = ? AND status = 'open' ORDER BY created_at ASC",
    )
    .bind(&canonical_str)
    .fetch_all(&state.pool)
    .await?;

    if comments.is_empty() {
        return Err(AppError::BadRequest(
            "No open comments on this file to dispatch".to_string(),
        ));
    }

    let target_for_read = target.clone();
    let snapshot_before = tokio::task::spawn_blocking(move || {
        notes::read_note_target(&target_for_read).unwrap_or_default()
    })
    .await
    .unwrap_or_default();

    // Send directly as a reply to an existing session (e.g. the PRD creation session).
    if let Some(target_run_id) = req
        .target_run_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let display_path = req
            .display_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&canonical_str);
        let prompt = notes::build_session_feedback_prompt(
            display_path,
            req.branch.as_deref(),
            &comments,
            req.extra_instructions.as_deref(),
        );
        let updated_run = state
            .runner
            .reply_run(target_run_id, prompt, Vec::new())
            .await?;

        sqlx::query(
            "UPDATE doc_comments SET status = 'sent', dispatched_run_id = ? WHERE file_path = ? AND status = 'open'",
        )
        .bind(&updated_run.id)
        .bind(&canonical_str)
        .execute(&state.pool)
        .await?;

        return Ok(Json(json!({
            "run": updated_run,
            "dispatched_count": comments.len(),
            "snapshot_before": snapshot_before,
        })));
    }

    let safe_path = match &target {
        notes::NoteTarget::File(p) => {
            if !p.is_file() {
                return Err(AppError::NotFound(format!(
                    "Note file not found: {}",
                    p.display()
                )));
            }
            p.clone()
        }
        notes::NoteTarget::GitRef { .. } => {
            return Err(AppError::BadRequest(
                "This file is read from a non-checked-out git branch; send feedback to the session or copy it instead.".to_string(),
            ));
        }
    };

    let engine = req.engine.unwrap_or(settings.default_engine);
    if !matches!(engine.as_str(), "claude" | "agy") {
        return Err(AppError::BadRequest(format!("Invalid engine: {engine}")));
    }
    let perm = req
        .permission_mode
        .unwrap_or_else(|| "auto".to_string());
    if !crate::models::is_valid_permission_mode(&perm) {
        return Err(AppError::BadRequest(format!(
            "Invalid permission_mode: {perm}"
        )));
    }

    let prompt = notes::build_revision_prompt(
        &canonical_str,
        &comments,
        req.extra_instructions.as_deref(),
    );

    let repo_path = safe_path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| settings.obsidian_vault_path.clone());

    let file_label = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("note.md");

    let run = make_run_record(
        None,
        repo_path,
        None,
        format!("Revise {file_label} ({} comments)", comments.len()),
        prompt,
        engine,
        perm,
        None,
        None,
        None,
        false,
    );
    let saved_run = state.runner.create_and_maybe_start(run, true).await?;

    sqlx::query(
        "UPDATE doc_comments SET status = 'sent', dispatched_run_id = ? WHERE file_path = ? AND status = 'open'",
    )
    .bind(&saved_run.id)
    .bind(&canonical_str)
    .execute(&state.pool)
    .await?;

    Ok(Json(json!({
        "run": saved_run,
        "dispatched_count": comments.len(),
        "snapshot_before": snapshot_before,
    })))
}
