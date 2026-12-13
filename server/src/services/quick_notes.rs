use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{QuickNote, QuickNoteAssetRecord, QuickNoteContext, QuickNotePromotion, QuickNoteRow},
    state::AppState,
};

pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024; // 10 MB
pub const TRASH_RETENTION_DAYS: i64 = 30;
pub const VALID_COLORS: &[&str] = &["none", "indigo", "amber", "emerald", "rose"];

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ListQuickNotesQuery {
    /// "all" (default, non-archived & non-trashed) | "pinned" | "archived" | "trash" | "every"
    pub view: Option<String>,
    pub q: Option<String>,
    pub tag: Option<String>,
    pub project_id: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateQuickNoteInput {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub context: Option<QuickNoteContext>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateQuickNoteInput {
    pub title: Option<String>,
    pub body: Option<String>,
    /// Manual tags (merged with inline `#tags` extracted from body).
    pub manual_tags: Option<Vec<String>>,
    pub color: Option<String>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
    /// `Some(None)` clears context, `Some(Some(ctx))` sets context, `None` leaves unchanged.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub context: Option<Option<QuickNoteContext>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AppendQuickNoteInput {
    pub text: String,
    #[serde(default)]
    pub separator: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ToggleCheckboxInput {
    pub index: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BulkQuickNotesInput {
    pub ids: Vec<String>,
    /// "archive" | "unarchive" | "trash" | "restore" | "pin" | "unpin" | "add_tag" | "purge"
    pub action: String,
    #[serde(default)]
    pub tag: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MergeQuickNotesInput {
    pub ids: Vec<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecordPromotionInput {
    pub kind: String,
    #[serde(default)]
    pub target_id: Option<String>,
    pub label: String,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuickNotesCounts {
    pub all: i64,
    pub pinned: i64,
    pub archived: i64,
    pub trash: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuickNotesTagCount {
    pub tag: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuickNotesMeta {
    pub counts: QuickNotesCounts,
    pub tags: Vec<QuickNotesTagCount>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportObsidianResult {
    pub note: QuickNote,
    pub file_path: String,
    pub relative_path: String,
    pub copied_assets: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct UploadedAssetResponse {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

pub fn assets_dir(state: &AppState) -> PathBuf {
    state
        .config
        .db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
        .join("quick-notes-assets")
}

pub fn normalize_color(color: Option<&str>) -> AppResult<String> {
    let c = color.unwrap_or("none").trim().to_lowercase();
    let c = if c.is_empty() { "none".to_string() } else { c };
    if VALID_COLORS.contains(&c.as_str()) {
        Ok(c)
    } else {
        Err(AppError::BadRequest(format!(
            "Invalid color '{c}': must be one of {}",
            VALID_COLORS.join(", ")
        )))
    }
}

pub fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#').to_lowercase();
    if trimmed.is_empty() || trimmed.len() > 40 {
        return None;
    }
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '/' {
            out.push(ch);
        }
    }
    if out.is_empty() || !out.chars().next().unwrap().is_ascii_alphabetic() {
        return None;
    }
    Some(out)
}

/// Extract `#tag` tokens from markdown body, skipping fenced code blocks and inline code.
pub fn extract_inline_tags(body: &str) -> Vec<String> {
    let mut tags = BTreeSet::new();
    let mut in_fence = false;

    for line in body.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        let mut in_inline_code = false;
        while i < chars.len() {
            if chars[i] == '`' {
                in_inline_code = !in_inline_code;
                i += 1;
                continue;
            }
            if !in_inline_code && chars[i] == '#' {
                let prev_ok = i == 0 || chars[i - 1].is_whitespace() || matches!(chars[i - 1], '(' | '[' | ',' | ';');
                if prev_ok && i + 1 < chars.len() && chars[i + 1].is_ascii_alphabetic() {
                    let start = i + 1;
                    let mut end = start;
                    while end < chars.len()
                        && (chars[end].is_ascii_alphanumeric() || matches!(chars[end], '-' | '_' | '/'))
                    {
                        end += 1;
                    }
                    let token: String = chars[start..end].iter().collect();
                    if let Some(norm) = normalize_tag(&token) {
                        tags.insert(norm);
                    }
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }
    tags.into_iter().collect()
}

pub fn merge_tags(manual: &[String], body: &str) -> (Vec<String>, Vec<String>) {
    let mut clean_manual = BTreeSet::new();
    for t in manual {
        if let Some(n) = normalize_tag(t) {
            clean_manual.insert(n);
        }
    }
    let mut all = clean_manual.clone();
    for t in extract_inline_tags(body) {
        all.insert(t);
    }
    (all.into_iter().collect(), clean_manual.into_iter().collect())
}

pub fn derive_title(explicit_title: &str, body: &str) -> String {
    let t = explicit_title.trim();
    if !t.is_empty() {
        return t.chars().take(160).collect();
    }
    for line in body.lines() {
        let mut s = line.trim();
        if s.is_empty() {
            continue;
        }
        // Strip leading markdown markers (#, -, *, checkboxes, >)
        s = s.trim_start_matches('#').trim_start();
        for prefix in ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "> "] {
            if let Some(rest) = s.strip_prefix(prefix) {
                s = rest.trim_start();
                break;
            }
        }
        if !s.is_empty() {
            return s.chars().take(80).collect();
        }
    }
    "Untitled note".to_string()
}

fn row_to_note(row: QuickNoteRow) -> QuickNote {
    let tags: Vec<String> = serde_json::from_str(&row.tags_json).unwrap_or_default();
    let manual_tags: Vec<String> = serde_json::from_str(&row.manual_tags_json).unwrap_or_default();
    let context: Option<QuickNoteContext> = row
        .context_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    let promotions: Vec<QuickNotePromotion> =
        serde_json::from_str(&row.promotions_json).unwrap_or_default();
    QuickNote {
        id: row.id,
        title: row.title,
        body: row.body,
        tags,
        manual_tags,
        color: row.color,
        pinned: row.pinned != 0,
        archived: row.archived != 0,
        trashed_at: row.trashed_at,
        context,
        promotions,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

async fn sync_fts(pool: &SqlitePool, id: &str, title: &str, body: &str, tags: &[String]) -> AppResult<()> {
    sqlx::query("DELETE FROM quick_notes_fts WHERE note_id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    let tags_str = tags.join(" ");
    sqlx::query("INSERT INTO quick_notes_fts (note_id, title, body, tags) VALUES (?, ?, ?, ?)")
        .bind(id)
        .bind(title)
        .bind(body)
        .bind(tags_str)
        .execute(pool)
        .await?;
    Ok(())
}

async fn delete_fts(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM quick_notes_fts WHERE note_id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Build a safe FTS5 prefix query from user input.
fn build_fts_query(raw: &str) -> Option<String> {
    let terms: Vec<String> = raw
        .split_whitespace()
        .filter_map(|w| {
            let cleaned: String = w
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if cleaned.is_empty() {
                None
            } else {
                // Quote each term and allow prefix match
                Some(format!("\"{}\"*", cleaned.replace('"', "")))
            }
        })
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

pub async fn purge_expired_trash(state: &AppState) -> AppResult<usize> {
    let cutoff = (Utc::now() - Duration::days(TRASH_RETENTION_DAYS)).to_rfc3339();
    let expired: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM quick_notes WHERE trashed_at IS NOT NULL AND trashed_at < ?")
            .bind(&cutoff)
            .fetch_all(&state.pool)
            .await?;
    if expired.is_empty() {
        return Ok(0);
    }
    let count = expired.len();
    for (id,) in expired {
        sqlx::query("DELETE FROM quick_notes WHERE id = ?")
            .bind(&id)
            .execute(&state.pool)
            .await?;
        let _ = delete_fts(&state.pool, &id).await;
    }
    let _ = gc_orphan_assets(state).await;
    Ok(count)
}

pub async fn list_notes(state: &AppState, q: ListQuickNotesQuery) -> AppResult<Vec<QuickNote>> {
    let _ = purge_expired_trash(state).await;

    let view = q.view.as_deref().unwrap_or("all").trim().to_lowercase();
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let search = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let rows: Vec<QuickNoteRow> = if let Some(search_str) = search {
        if let Some(fts_q) = build_fts_query(search_str) {
            let fts_res = sqlx::query_as::<_, QuickNoteRow>(
                "SELECT n.* FROM quick_notes n
                 JOIN quick_notes_fts f ON f.note_id = n.id
                 WHERE quick_notes_fts MATCH ?
                 ORDER BY n.pinned DESC, n.updated_at DESC
                 LIMIT ?",
            )
            .bind(&fts_q)
            .bind(limit)
            .fetch_all(&state.pool)
            .await;

            match fts_res {
                Ok(r) => r,
                Err(_) => {
                    let like = format!("%{}%", search_str.to_lowercase());
                    sqlx::query_as::<_, QuickNoteRow>(
                        "SELECT * FROM quick_notes
                         WHERE lower(title) LIKE ? OR lower(body) LIKE ? OR lower(tags_json) LIKE ?
                         ORDER BY pinned DESC, updated_at DESC
                         LIMIT ?",
                    )
                    .bind(&like)
                    .bind(&like)
                    .bind(&like)
                    .bind(limit)
                    .fetch_all(&state.pool)
                    .await?
                }
            }
        } else {
            let like = format!("%{}%", search_str.to_lowercase());
            sqlx::query_as::<_, QuickNoteRow>(
                "SELECT * FROM quick_notes
                 WHERE lower(title) LIKE ? OR lower(body) LIKE ? OR lower(tags_json) LIKE ?
                 ORDER BY pinned DESC, updated_at DESC
                 LIMIT ?",
            )
            .bind(&like)
            .bind(&like)
            .bind(&like)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
        }
    } else {
        sqlx::query_as::<_, QuickNoteRow>(
            "SELECT * FROM quick_notes ORDER BY pinned DESC, updated_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&state.pool)
        .await?
    };

    let tag_filter = q.tag.as_deref().and_then(normalize_tag);
    let project_filter = q.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut notes: Vec<QuickNote> = rows
        .into_iter()
        .map(row_to_note)
        .filter(|n| match view.as_str() {
            "pinned" => n.trashed_at.is_none() && !n.archived && n.pinned,
            "archived" => n.trashed_at.is_none() && n.archived,
            "trash" => n.trashed_at.is_some(),
            "every" => n.trashed_at.is_none(),
            _ => n.trashed_at.is_none() && !n.archived, // "all"
        })
        .filter(|n| {
            if let Some(ref tf) = tag_filter {
                n.tags.iter().any(|t| t == tf)
            } else {
                true
            }
        })
        .filter(|n| {
            if let Some(pid) = project_filter {
                n.context
                    .as_ref()
                    .and_then(|c| c.project_id.as_deref())
                    == Some(pid)
            } else {
                true
            }
        })
        .collect();

    if view == "trash" {
        notes.sort_by(|a, b| b.trashed_at.cmp(&a.trashed_at));
    }
    Ok(notes)
}

pub async fn get_meta(state: &AppState) -> AppResult<QuickNotesMeta> {
    let _ = purge_expired_trash(state).await;
    let rows: Vec<QuickNoteRow> = sqlx::query_as("SELECT * FROM quick_notes")
        .fetch_all(&state.pool)
        .await?;

    let mut counts = QuickNotesCounts {
        all: 0,
        pinned: 0,
        archived: 0,
        trash: 0,
    };
    let mut tag_map: BTreeMap<String, i64> = BTreeMap::new();

    for row in rows {
        let note = row_to_note(row);
        if note.trashed_at.is_some() {
            counts.trash += 1;
            continue;
        }
        if note.archived {
            counts.archived += 1;
        } else {
            counts.all += 1;
            if note.pinned {
                counts.pinned += 1;
            }
        }
        for t in note.tags {
            *tag_map.entry(t).or_insert(0) += 1;
        }
    }

    let mut tags: Vec<QuickNotesTagCount> = tag_map
        .into_iter()
        .map(|(tag, count)| QuickNotesTagCount { tag, count })
        .collect();
    tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));

    Ok(QuickNotesMeta { counts, tags })
}

pub async fn get_note(state: &AppState, id: &str) -> AppResult<QuickNote> {
    let row: Option<QuickNoteRow> = sqlx::query_as("SELECT * FROM quick_notes WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
    row.map(row_to_note)
        .ok_or_else(|| AppError::NotFound(format!("Quick note '{id}' not found")))
}

pub async fn create_note(state: &AppState, input: CreateQuickNoteInput) -> AppResult<QuickNote> {
    if input.title.trim().is_empty() && input.body.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Note title or body cannot both be empty".to_string(),
        ));
    }
    let color = normalize_color(input.color.as_deref())?;
    let title = derive_title(&input.title, &input.body);
    let (tags, manual_tags) = merge_tags(&input.tags, &input.body);

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let tags_json = serde_json::to_string(&tags)?;
    let manual_tags_json = serde_json::to_string(&manual_tags)?;
    let context_json = input
        .context
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;

    sqlx::query(
        "INSERT INTO quick_notes
         (id, title, body, tags_json, manual_tags_json, color, pinned, archived, trashed_at, context_json, promotions_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, '[]', ?, ?)",
    )
    .bind(&id)
    .bind(&title)
    .bind(&input.body)
    .bind(&tags_json)
    .bind(&manual_tags_json)
    .bind(&color)
    .bind(if input.pinned { 1i64 } else { 0i64 })
    .bind(&context_json)
    .bind(&now)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    sync_fts(&state.pool, &id, &title, &input.body, &tags).await?;
    link_assets_from_body(&state.pool, &id, &input.body).await;
    get_note(state, &id).await
}

pub async fn update_note(
    state: &AppState,
    id: &str,
    input: UpdateQuickNoteInput,
) -> AppResult<QuickNote> {
    let existing = get_note(state, id).await?;

    let body = input.body.unwrap_or(existing.body);
    let title = match input.title {
        Some(t) => derive_title(&t, &body),
        None => existing.title,
    };
    let manual_in = input.manual_tags.unwrap_or(existing.manual_tags);
    let (tags, manual_tags) = merge_tags(&manual_in, &body);
    let color = match input.color {
        Some(c) => normalize_color(Some(&c))?,
        None => existing.color,
    };
    let pinned = input.pinned.unwrap_or(existing.pinned);
    let archived = input.archived.unwrap_or(existing.archived);
    let context = match input.context {
        Some(c) => c,
        None => existing.context,
    };

    let now = Utc::now().to_rfc3339();
    let tags_json = serde_json::to_string(&tags)?;
    let manual_tags_json = serde_json::to_string(&manual_tags)?;
    let context_json = context.as_ref().map(serde_json::to_string).transpose()?;

    sqlx::query(
        "UPDATE quick_notes
         SET title = ?, body = ?, tags_json = ?, manual_tags_json = ?, color = ?, pinned = ?, archived = ?, context_json = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&title)
    .bind(&body)
    .bind(&tags_json)
    .bind(&manual_tags_json)
    .bind(&color)
    .bind(if pinned { 1i64 } else { 0i64 })
    .bind(if archived { 1i64 } else { 0i64 })
    .bind(&context_json)
    .bind(&now)
    .bind(id)
    .execute(&state.pool)
    .await?;

    sync_fts(&state.pool, id, &title, &body, &tags).await?;
    link_assets_from_body(&state.pool, id, &body).await;
    get_note(state, id).await
}

pub async fn append_note(
    state: &AppState,
    id: &str,
    input: AppendQuickNoteInput,
) -> AppResult<QuickNote> {
    let text = input.text.trim_end();
    if text.trim().is_empty() {
        return Err(AppError::BadRequest("Append text cannot be empty".to_string()));
    }
    let existing = get_note(state, id).await?;
    let sep = input.separator.as_deref().unwrap_or("\n\n");
    let new_body = if existing.body.trim().is_empty() {
        text.to_string()
    } else {
        format!("{}{}{}", existing.body.trim_end(), sep, text)
    };
    update_note(
        state,
        id,
        UpdateQuickNoteInput {
            body: Some(new_body),
            ..Default::default()
        },
    )
    .await
}

/// Toggle the Nth markdown task checkbox (`- [ ]` / `- [x]`) in the note body.
pub fn toggle_markdown_checkbox(body: &str, target_index: usize) -> Option<String> {
    let mut current = 0usize;
    let mut in_fence = false;
    let mut out_lines: Vec<String> = Vec::new();
    let mut changed = false;

    for line in body.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out_lines.push(line.to_string());
            continue;
        }
        if !in_fence {
            let indent_len = line.len() - trimmed.len();
            let indent = &line[..indent_len];
            let replaced = if let Some(rest) = trimmed
                .strip_prefix("- [ ] ")
                .or_else(|| trimmed.strip_prefix("* [ ] "))
            {
                let bullet = &trimmed[..1];
                if current == target_index {
                    changed = true;
                    Some(format!("{indent}{bullet} [x] {rest}"))
                } else {
                    None
                }
            } else if let Some(rest) = trimmed
                .strip_prefix("- [x] ")
                .or_else(|| trimmed.strip_prefix("- [X] "))
                .or_else(|| trimmed.strip_prefix("* [x] "))
                .or_else(|| trimmed.strip_prefix("* [X] "))
            {
                let bullet = &trimmed[..1];
                if current == target_index {
                    changed = true;
                    Some(format!("{indent}{bullet} [ ] {rest}"))
                } else {
                    None
                }
            } else if trimmed == "- [ ]" || trimmed == "* [ ]" {
                let bullet = &trimmed[..1];
                if current == target_index {
                    changed = true;
                    Some(format!("{indent}{bullet} [x]"))
                } else {
                    None
                }
            } else if trimmed == "- [x]" || trimmed == "- [X]" || trimmed == "* [x]" || trimmed == "* [X]" {
                let bullet = &trimmed[..1];
                if current == target_index {
                    changed = true;
                    Some(format!("{indent}{bullet} [ ]"))
                } else {
                    None
                }
            } else {
                None
            };

            let is_checkbox = trimmed.starts_with("- [ ]")
                || trimmed.starts_with("- [x]")
                || trimmed.starts_with("- [X]")
                || trimmed.starts_with("* [ ]")
                || trimmed.starts_with("* [x]")
                || trimmed.starts_with("* [X]");
            if is_checkbox {
                current += 1;
            }
            if let Some(r) = replaced {
                out_lines.push(r);
                continue;
            }
        }
        out_lines.push(line.to_string());
    }

    if changed {
        let mut res = out_lines.join("\n");
        if body.ends_with('\n') {
            res.push('\n');
        }
        Some(res)
    } else {
        None
    }
}

pub async fn toggle_checkbox(state: &AppState, id: &str, index: usize) -> AppResult<QuickNote> {
    let existing = get_note(state, id).await?;
    let Some(new_body) = toggle_markdown_checkbox(&existing.body, index) else {
        return Err(AppError::BadRequest(format!(
            "Checkbox index {index} not found in note"
        )));
    };
    update_note(
        state,
        id,
        UpdateQuickNoteInput {
            body: Some(new_body),
            ..Default::default()
        },
    )
    .await
}

pub async fn trash_note(state: &AppState, id: &str) -> AppResult<QuickNote> {
    let _ = get_note(state, id).await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE quick_notes SET trashed_at = ?, pinned = 0, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&now)
        .bind(id)
        .execute(&state.pool)
        .await?;
    get_note(state, id).await
}

pub async fn restore_note(state: &AppState, id: &str) -> AppResult<QuickNote> {
    let _ = get_note(state, id).await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE quick_notes SET trashed_at = NULL, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(id)
        .execute(&state.pool)
        .await?;
    get_note(state, id).await
}

pub async fn purge_note(state: &AppState, id: &str) -> AppResult<()> {
    let _ = get_note(state, id).await?;
    sqlx::query("DELETE FROM quick_notes WHERE id = ?")
        .bind(id)
        .execute(&state.pool)
        .await?;
    let _ = delete_fts(&state.pool, id).await;
    let _ = gc_orphan_assets(state).await;
    Ok(())
}

/// Permanently deletes a note only while it is blank and untouched (epic #1
/// D3): trimmed-empty body, title `""` or `"Untitled note"`, and never
/// updated since it was created. One guarded statement, so a racing edit
/// either lands first (409) or finds the note gone. 404 when it does not exist.
pub async fn purge_note_if_blank(state: &AppState, id: &str) -> AppResult<()> {
    let res = sqlx::query(
        "DELETE FROM quick_notes
         WHERE id = ? AND TRIM(body, char(32, 9, 10, 13)) = ''
           AND (TRIM(title, char(32, 9, 10, 13)) = '' OR title = 'Untitled note')
           AND updated_at = created_at",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM quick_notes WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
        return Err(match exists {
            Some(_) => AppError::Conflict("note not blank".into()),
            None => AppError::NotFound(format!("Quick note '{id}' not found")),
        });
    }
    let _ = delete_fts(&state.pool, id).await;
    let _ = gc_orphan_assets(state).await;
    Ok(())
}

pub async fn empty_trash(state: &AppState) -> AppResult<usize> {
    let ids: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM quick_notes WHERE trashed_at IS NOT NULL")
            .fetch_all(&state.pool)
            .await?;
    let count = ids.len();
    for (id,) in ids {
        sqlx::query("DELETE FROM quick_notes WHERE id = ?")
            .bind(&id)
            .execute(&state.pool)
            .await?;
        let _ = delete_fts(&state.pool, &id).await;
    }
    let _ = gc_orphan_assets(state).await;
    Ok(count)
}

pub async fn bulk_action(state: &AppState, input: BulkQuickNotesInput) -> AppResult<usize> {
    if input.ids.is_empty() {
        return Ok(0);
    }
    let mut affected = 0usize;
    match input.action.as_str() {
        "archive" => {
            for id in &input.ids {
                if update_note(
                    state,
                    id,
                    UpdateQuickNoteInput {
                        archived: Some(true),
                        pinned: Some(false),
                        ..Default::default()
                    },
                )
                .await
                .is_ok()
                {
                    affected += 1;
                }
            }
        }
        "unarchive" => {
            for id in &input.ids {
                if update_note(
                    state,
                    id,
                    UpdateQuickNoteInput {
                        archived: Some(false),
                        ..Default::default()
                    },
                )
                .await
                .is_ok()
                {
                    affected += 1;
                }
            }
        }
        "pin" => {
            for id in &input.ids {
                if update_note(
                    state,
                    id,
                    UpdateQuickNoteInput {
                        pinned: Some(true),
                        ..Default::default()
                    },
                )
                .await
                .is_ok()
                {
                    affected += 1;
                }
            }
        }
        "unpin" => {
            for id in &input.ids {
                if update_note(
                    state,
                    id,
                    UpdateQuickNoteInput {
                        pinned: Some(false),
                        ..Default::default()
                    },
                )
                .await
                .is_ok()
                {
                    affected += 1;
                }
            }
        }
        "trash" => {
            for id in &input.ids {
                if trash_note(state, id).await.is_ok() {
                    affected += 1;
                }
            }
        }
        "restore" => {
            for id in &input.ids {
                if restore_note(state, id).await.is_ok() {
                    affected += 1;
                }
            }
        }
        "purge" => {
            for id in &input.ids {
                if purge_note(state, id).await.is_ok() {
                    affected += 1;
                }
            }
        }
        "add_tag" => {
            let Some(tag) = input.tag.as_deref().and_then(normalize_tag) else {
                return Err(AppError::BadRequest("Valid 'tag' is required for add_tag".to_string()));
            };
            for id in &input.ids {
                if let Ok(note) = get_note(state, id).await {
                    let mut m = note.manual_tags;
                    if !m.contains(&tag) {
                        m.push(tag.clone());
                    }
                    if update_note(
                        state,
                        id,
                        UpdateQuickNoteInput {
                            manual_tags: Some(m),
                            ..Default::default()
                        },
                    )
                    .await
                    .is_ok()
                    {
                        affected += 1;
                    }
                }
            }
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "Unknown bulk action '{other}'"
            )));
        }
    }
    Ok(affected)
}

pub async fn merge_notes(state: &AppState, input: MergeQuickNotesInput) -> AppResult<QuickNote> {
    if input.ids.len() < 2 {
        return Err(AppError::BadRequest(
            "Select at least 2 notes to merge".to_string(),
        ));
    }
    let mut sources = Vec::new();
    for id in &input.ids {
        sources.push(get_note(state, id).await?);
    }

    let merged_title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| sources[0].title.clone());

    let mut sections = Vec::new();
    let mut manual_tags = BTreeSet::new();
    let mut pinned = false;
    let mut color = "none".to_string();
    let mut context: Option<QuickNoteContext> = None;

    for n in &sources {
        let mut section = String::new();
        if !n.title.trim().is_empty() && n.title != merged_title {
            section.push_str(&format!("### {}\n\n", n.title.trim()));
        }
        section.push_str(n.body.trim());
        if !section.trim().is_empty() {
            sections.push(section);
        }
        for t in &n.manual_tags {
            manual_tags.insert(t.clone());
        }
        if n.pinned {
            pinned = true;
        }
        if color == "none" && n.color != "none" {
            color = n.color.clone();
        }
        if context.is_none() && n.context.is_some() {
            context = n.context.clone();
        }
    }

    let created = create_note(
        state,
        CreateQuickNoteInput {
            title: merged_title,
            body: sections.join("\n\n---\n\n"),
            tags: manual_tags.into_iter().collect(),
            color: Some(color),
            pinned,
            context,
        },
    )
    .await?;

    // Soft-trash merged source notes so user can recover if needed
    for src in &sources {
        let _ = trash_note(state, &src.id).await;
    }

    Ok(created)
}

pub async fn add_promotion(
    state: &AppState,
    id: &str,
    input: RecordPromotionInput,
) -> AppResult<QuickNote> {
    let mut note = get_note(state, id).await?;
    let promo = QuickNotePromotion {
        kind: input.kind,
        target_id: input.target_id,
        label: input.label,
        link: input.link,
        path: input.path,
        promoted_at: Utc::now().to_rfc3339(),
    };
    note.promotions.push(promo);
    let promotions_json = serde_json::to_string(&note.promotions)?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE quick_notes SET promotions_json = ?, updated_at = ? WHERE id = ?")
        .bind(&promotions_json)
        .bind(&now)
        .bind(id)
        .execute(&state.pool)
        .await?;
    get_note(state, id).await
}

fn ext_for_content_type(ct: &str) -> Option<&'static str> {
    let base = ct.split(';').next().unwrap_or("").trim().to_lowercase();
    match base.as_str() {
        "image/png" => Some("png"),
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        _ => None,
    }
}

pub async fn upload_asset(
    state: &AppState,
    content_type: &str,
    filename: Option<&str>,
    note_id: Option<&str>,
    bytes: &[u8],
) -> AppResult<UploadedAssetResponse> {
    if bytes.is_empty() {
        return Err(AppError::BadRequest("Image payload is empty".to_string()));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::BadRequest(format!(
            "Image exceeds 10 MB limit ({} bytes)",
            bytes.len()
        )));
    }
    let Some(ext) = ext_for_content_type(content_type) else {
        return Err(AppError::BadRequest(format!(
            "Unsupported image type '{content_type}': must be PNG, JPEG, WebP, or GIF"
        )));
    };

    let dir = assets_dir(state);
    std::fs::create_dir_all(&dir)?;

    let id = Uuid::new_v4().to_string();
    let disk_name = format!("{id}.{ext}");
    let dest = dir.join(&disk_name);
    std::fs::write(&dest, bytes)?;

    let clean_name = filename
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>())
        .unwrap_or_else(|| format!("image.{ext}"));
    let ct = content_type.split(';').next().unwrap_or("image/png").trim().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO quick_note_assets (id, note_id, filename, content_type, size_bytes, disk_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(note_id)
    .bind(&clean_name)
    .bind(&ct)
    .bind(bytes.len() as i64)
    .bind(&disk_name)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    Ok(UploadedAssetResponse {
        url: format!("/api/quick-notes/assets/{id}"),
        id,
        filename: clean_name,
        content_type: ct,
        size_bytes: bytes.len() as i64,
    })
}

pub async fn get_asset_file(
    state: &AppState,
    id: &str,
) -> AppResult<(QuickNoteAssetRecord, Vec<u8>)> {
    let rec: Option<QuickNoteAssetRecord> =
        sqlx::query_as("SELECT * FROM quick_note_assets WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
    let rec = rec.ok_or_else(|| AppError::NotFound(format!("Asset '{id}' not found")))?;
    let path = assets_dir(state).join(&rec.disk_name);
    let bytes = std::fs::read(&path)
        .map_err(|_| AppError::NotFound(format!("Asset file missing for '{id}'")))?;
    Ok((rec, bytes))
}

fn extract_asset_ids(body: &str) -> Vec<String> {
    let prefix = "/api/quick-notes/assets/";
    let mut ids = Vec::new();
    let mut rest = body;
    while let Some(idx) = rest.find(prefix) {
        let after = &rest[idx + prefix.len()..];
        let id: String = after
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        if !id.is_empty() {
            ids.push(id);
        }
        rest = after;
    }
    ids
}

async fn link_assets_from_body(pool: &SqlitePool, note_id: &str, body: &str) {
    for aid in extract_asset_ids(body) {
        let _ = sqlx::query(
            "UPDATE quick_note_assets SET note_id = ? WHERE id = ? AND note_id IS NULL",
        )
        .bind(note_id)
        .bind(&aid)
        .execute(pool)
        .await;
    }
}

/// Remove asset records and files on disk that are no longer referenced by any note
/// (including notes in Trash — Trash notes retain their assets so Restore is lossless).
pub async fn gc_orphan_assets(state: &AppState) -> AppResult<usize> {
    let bodies: Vec<(String,)> = sqlx::query_as("SELECT body FROM quick_notes")
        .fetch_all(&state.pool)
        .await?;
    let mut referenced = BTreeSet::new();
    for (body,) in bodies {
        for aid in extract_asset_ids(&body) {
            referenced.insert(aid);
        }
    }

    let assets: Vec<QuickNoteAssetRecord> = sqlx::query_as("SELECT * FROM quick_note_assets")
        .fetch_all(&state.pool)
        .await?;

    // Keep unlinked freshly-uploaded draft assets for 1 hour so active capture modals don't lose them
    let grace_cutoff = (Utc::now() - Duration::hours(1)).to_rfc3339();
    let dir = assets_dir(state);
    let mut removed = 0usize;

    for asset in assets {
        if referenced.contains(&asset.id) {
            continue;
        }
        if asset.note_id.is_none() && asset.created_at >= grace_cutoff {
            continue;
        }
        let path = dir.join(&asset.disk_name);
        let _ = std::fs::remove_file(&path);
        let _ = sqlx::query("DELETE FROM quick_note_assets WHERE id = ?")
            .bind(&asset.id)
            .execute(&state.pool)
            .await;
        removed += 1;
    }
    Ok(removed)
}

fn slugify_filename(title: &str) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    for ch in title.trim().chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            prev_space = false;
        } else if ch == ' ' || ch == '-' || ch == '_' {
            if !prev_space && !out.is_empty() {
                out.push('-');
                prev_space = true;
            }
        }
        if out.len() >= 64 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "quick-note".to_string()
    } else {
        trimmed
    }
}

fn sanitize_inbox_rel(raw: &str) -> PathBuf {
    let mut rel = PathBuf::new();
    for comp in Path::new(raw.trim()).components() {
        if let std::path::Component::Normal(s) = comp {
            rel.push(s);
        }
    }
    rel
}

pub async fn export_to_obsidian(state: &AppState, id: &str) -> AppResult<ExportObsidianResult> {
    let note = get_note(state, id).await?;
    let settings = db::get_settings(&state.pool).await?;
    let vault = settings.obsidian_vault_path.trim();
    if vault.is_empty() {
        return Err(AppError::BadRequest(
            "Obsidian vault path is not configured in Settings".to_string(),
        ));
    }
    let vault_path = PathBuf::from(vault);
    if !vault_path.is_dir() {
        return Err(AppError::BadRequest(format!(
            "Obsidian vault path does not exist: {vault}"
        )));
    }

    let inbox_rel = sanitize_inbox_rel(&settings.quick_notes_obsidian_inbox);
    let target_dir = if inbox_rel.as_os_str().is_empty() {
        vault_path.clone()
    } else {
        vault_path.join(&inbox_rel)
    };
    std::fs::create_dir_all(&target_dir)?;

    let date_prefix = Utc::now().format("%Y-%m-%d").to_string();
    let slug = slugify_filename(&note.title);
    let mut file_name = format!("{date_prefix} {slug}.md");
    let mut dest_path = target_dir.join(&file_name);
    let mut counter = 2usize;
    while dest_path.exists() {
        file_name = format!("{date_prefix} {slug}-{counter}.md");
        dest_path = target_dir.join(&file_name);
        counter += 1;
    }

    // Copy referenced assets into <inbox>/assets/ and rewrite links to relative paths
    let mut body_out = note.body.clone();
    let asset_ids = extract_asset_ids(&note.body);
    let mut copied_assets = 0usize;
    if !asset_ids.is_empty() {
        let dest_assets_dir = target_dir.join("assets");
        std::fs::create_dir_all(&dest_assets_dir)?;
        let src_dir = assets_dir(state);
        let mut seen = BTreeSet::new();
        for aid in asset_ids {
            if !seen.insert(aid.clone()) {
                continue;
            }
            let rec: Option<QuickNoteAssetRecord> =
                sqlx::query_as("SELECT * FROM quick_note_assets WHERE id = ?")
                    .bind(&aid)
                    .fetch_optional(&state.pool)
                    .await?;
            if let Some(rec) = rec {
                let src_file = src_dir.join(&rec.disk_name);
                if src_file.is_file() {
                    let dst_file = dest_assets_dir.join(&rec.disk_name);
                    std::fs::copy(&src_file, &dst_file)?;
                    let api_url = format!("/api/quick-notes/assets/{aid}");
                    let rel_url = format!("assets/{}", rec.disk_name);
                    body_out = body_out.replace(&api_url, &rel_url);
                    copied_assets += 1;
                }
            }
        }
    }

    // Build YAML frontmatter
    let mut fm = String::from("---\n");
    fm.push_str(&format!("title: \"{}\"\n", note.title.replace('"', "\\\"")));
    fm.push_str(&format!("created: {}\n", note.created_at));
    if !note.tags.is_empty() {
        fm.push_str("tags:\n");
        for t in &note.tags {
            fm.push_str(&format!("  - {t}\n"));
        }
    }
    if let Some(ref ctx) = note.context {
        if let Some(ref pname) = ctx.project_name {
            fm.push_str(&format!("project: \"{}\"\n", pname.replace('"', "\\\"")));
        }
        if let Some(ref label) = ctx.label {
            fm.push_str(&format!("context: \"{}\"\n", label.replace('"', "\\\"")));
        }
    }
    fm.push_str("source: workbench-quick-note\n");
    fm.push_str("---\n\n");

    let full_md = format!("{fm}# {}\n\n{}\n", note.title.trim(), body_out.trim_end());
    std::fs::write(&dest_path, full_md)?;

    let abs_str = dest_path.to_string_lossy().to_string();
    let rel_str = dest_path
        .strip_prefix(&vault_path)
        .unwrap_or(&dest_path)
        .to_string_lossy()
        .to_string();

    let updated = add_promotion(
        state,
        id,
        RecordPromotionInput {
            kind: "obsidian".to_string(),
            target_id: None,
            label: format!("Obsidian: {rel_str}"),
            link: Some(format!("/?tab=notes&path={}", crate::mcp::exec::urlenc(&abs_str))),
            path: Some(abs_str.clone()),
            },
    )
    .await?;

    Ok(ExportObsidianResult {
        note: updated,
        file_path: abs_str,
        relative_path: rel_str,
        copied_assets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_inline_tags_and_skips_code_and_headings() {
        let body = "# Heading\nCheck #bug and #backend/api today.\n```\n#not-a-tag\n```\nAlso `#inline` and #123hex and #ops_team.";
        let tags = extract_inline_tags(body);
        assert_eq!(tags, vec!["backend/api", "bug", "ops_team"]);
    }

    #[test]
    fn toggles_checkbox_by_index_skipping_fences() {
        let body = "```\n- [ ] fake\n```\n- [ ] first\n- [x] second\n  - [ ] nested\n";
        let t0 = toggle_markdown_checkbox(body, 0).unwrap();
        assert!(t0.contains("- [x] first"));
        assert!(t0.contains("- [ ] fake"));
        let t2 = toggle_markdown_checkbox(&t0, 2).unwrap();
        assert!(t2.contains("  - [x] nested"));
    }

    #[tokio::test]
    async fn end_to_end_quick_notes_lifecycle_assets_merge_export_and_mcp() {
        use tempfile::TempDir;
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("qn.db");
        let vault_dir = tmp.path().join("vault");
        std::fs::create_dir_all(&vault_dir).unwrap();
        let pool = crate::db::init_pool(&db_path).await.unwrap();
        let mut settings = crate::models::WorkbenchSettings::default();
        settings.obsidian_vault_path = vault_dir.to_string_lossy().to_string();
        settings.quick_notes_obsidian_inbox = "Inbox".to_string();
        crate::db::save_settings(&pool, &settings).await.unwrap();

        let state = AppState::new(
            crate::config::AppConfig {
                host: "127.0.0.1".into(),
                port: 14199,
                db_path,
                config_path: None,
                static_dir: None,
                bearer_token: None,
            },
            pool,
        );

        // 1. Upload PNG asset & create note referencing it
        let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-bytes";
        let asset = upload_asset(&state, "image/png", Some("shot.png"), None, png_bytes)
            .await
            .unwrap();
        let n1 = create_note(
            &state,
            CreateQuickNoteInput {
                title: String::new(),
                body: format!("- [ ] Fix #auth bug\n![shot]({})", asset.url),
                tags: vec!["urgent".into()],
                color: Some("indigo".into()),
                pinned: true,
                context: Some(QuickNoteContext {
                    project_id: Some("p1".into()),
                    project_name: Some("Workbench".into()),
                    label: Some("Workbench".into()),
                    ..Default::default()
                }),
            },
        )
        .await
        .unwrap();
        assert_eq!(n1.title, "Fix #auth bug");
        assert!(n1.tags.contains(&"auth".to_string()));
        assert!(n1.tags.contains(&"urgent".to_string()));

        // 2. FTS5 search
        let hits = list_notes(
            &state,
            ListQuickNotesQuery {
                q: Some("auth".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, n1.id);

        // 3. Toggle checkbox
        let n1_checked = toggle_checkbox(&state, &n1.id, 0).await.unwrap();
        assert!(n1_checked.body.contains("- [x] Fix #auth bug"));

        // 4. Export to Obsidian copies image and writes YAML frontmatter
        let exp = export_to_obsidian(&state, &n1.id).await.unwrap();
        assert_eq!(exp.copied_assets, 1);
        let exported_md = std::fs::read_to_string(&exp.file_path).unwrap();
        assert!(exported_md.contains("source: workbench-quick-note"));
        assert!(exported_md.contains("assets/"));
        assert_eq!(exp.note.promotions.len(), 1);

        // 5. Merge two notes
        let n2 = create_note(
            &state,
            CreateQuickNoteInput {
                title: "Second fragment".into(),
                body: "More details #perf".into(),
                tags: vec![],
                color: None,
                pinned: false,
                context: None,
            },
        )
        .await
        .unwrap();
        let merged = merge_notes(
            &state,
            MergeQuickNotesInput {
                ids: vec![n1.id.clone(), n2.id.clone()],
                title: Some("Combined Note".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(merged.title, "Combined Note");
        assert!(merged.body.contains("---"));
        assert!(merged.tags.contains(&"perf".to_string()));

        // 6. Asset stays intact while source is in Trash, then gets GC'd when all referencing notes are purged
        assert!(get_asset_file(&state, &asset.id).await.is_ok());
        purge_note(&state, &merged.id).await.unwrap();
        empty_trash(&state).await.unwrap();
        assert!(get_asset_file(&state, &asset.id).await.is_err());

        // 7. MCP quick_notes_write & quick_notes_find
        let created_mcp = crate::mcp::exec::dispatch(
            &state,
            "quick_notes_write",
            &serde_json::json!({
                "action": "create",
                "title": "From AI",
                "body": "Captured by frontdoor #ai"
            }),
        )
        .await
        .unwrap();
        let mcp_id = created_mcp["id"].as_str().unwrap().to_string();
        assert!(created_mcp["link"].as_str().unwrap().contains("tab=quick-notes"));

        let found_mcp = crate::mcp::exec::dispatch(
            &state,
            "quick_notes_find",
            &serde_json::json!({ "mode": "get", "id": mcp_id }),
        )
        .await
        .unwrap();
        assert_eq!(found_mcp["title"], "From AI");
    }
}
