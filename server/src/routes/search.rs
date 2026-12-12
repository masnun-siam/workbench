use std::{
    path::PathBuf,
    sync::OnceLock,
    time::{Duration, Instant},
};

use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{
    db,
    error::AppResult,
    services::{notes, tsk},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_limit() -> usize {
    8
}

#[derive(Debug, Clone, Serialize)]
pub struct GlobalSearchResult {
    pub id: String,
    /// `run` | `quick_note` | `obsidian` | `task` | `pr`
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr_number: Option<i64>,
}

struct CachedTasks {
    items: Vec<Value>,
    fetched_at: Instant,
}

static TSK_CACHE: OnceLock<Mutex<Option<CachedTasks>>> = OnceLock::new();

async fn cached_open_tasks() -> Vec<Value> {
    let lock = TSK_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().await;
    let stale = guard
        .as_ref()
        .map(|c| c.fetched_at.elapsed() > Duration::from_secs(60))
        .unwrap_or(true);
    if stale {
        let fresh = tsk::list_tasks_filtered("open", None, None)
            .await
            .unwrap_or_default();
        *guard = Some(CachedTasks {
            items: fresh,
            fetched_at: Instant::now(),
        });
    }
    guard
        .as_ref()
        .map(|c| c.items.clone())
        .unwrap_or_default()
}

pub async fn global_search(
    State(state): State<AppState>,
    Query(params): Query<SearchQuery>,
) -> AppResult<Json<Vec<GlobalSearchResult>>> {
    let q = params.q.trim();
    if q.is_empty() {
        return Ok(Json(Vec::new()));
    }
    let q_lower = q.to_lowercase();
    let like = format!("%{}%", q_lower);
    let per_kind = params.limit.clamp(1, 20) as i64;
    let mut results: Vec<GlobalSearchResult> = Vec::new();

    // 1. Runs
    let run_rows: Vec<(String, String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, title, status, skill_id, project_id
         FROM runs
         WHERE mode != 'frontdoor'
           AND (LOWER(title) LIKE ? OR LOWER(prompt) LIKE ? OR LOWER(COALESCE(skill_id, '')) LIKE ?)
         ORDER BY created_at DESC
         LIMIT ?",
    )
    .bind(&like)
    .bind(&like)
    .bind(&like)
    .bind(per_kind)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    for (id, title, status, skill_id, project_id) in run_rows {
        let subtitle = skill_id
            .map(|s| format!("{status} · {s}"))
            .unwrap_or_else(|| status.clone());
        results.push(GlobalSearchResult {
            id: format!("run:{id}"),
            kind: "run".to_string(),
            title,
            subtitle,
            badge: Some(status),
            run_id: Some(id),
            note_id: None,
            file_path: None,
            task_id: None,
            project_id,
            pr_number: None,
        });
    }

    // 2. Quick Notes
    let qn_rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT id, title, body, pinned
         FROM quick_notes
         WHERE trashed_at IS NULL
           AND (LOWER(title) LIKE ? OR LOWER(body) LIKE ? OR LOWER(COALESCE(tags_json, '')) LIKE ?)
         ORDER BY pinned DESC, updated_at DESC
         LIMIT ?",
    )
    .bind(&like)
    .bind(&like)
    .bind(&like)
    .bind(per_kind)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    for (id, title, body, pinned) in qn_rows {
        let preview: String = body
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .chars()
            .take(90)
            .collect();
        let display_title = if title.trim().is_empty() {
            if preview.is_empty() {
                "Untitled quick note".to_string()
            } else {
                preview.clone()
            }
        } else {
            title
        };
        results.push(GlobalSearchResult {
            id: format!("qn:{id}"),
            kind: "quick_note".to_string(),
            title: display_title,
            subtitle: preview,
            badge: if pinned > 0 { Some("Pinned".to_string()) } else { None },
            run_id: None,
            note_id: Some(id),
            file_path: None,
            task_id: None,
            project_id: None,
            pr_number: None,
        });
    }

    // 3. Obsidian Notes (filename/path match)
    if let Ok(settings) = db::get_settings(&state.pool).await {
        let vault = settings.obsidian_vault_path.trim().to_string();
        if !vault.is_empty() {
            let q_owned = q.to_string();
            let lim = params.limit.clamp(1, 20);
            let entries = tokio::task::spawn_blocking(move || {
                notes::list_markdown_files(&PathBuf::from(vault), Some(&q_owned), lim)
            })
            .await
            .unwrap_or_default();
            for entry in entries {
                results.push(GlobalSearchResult {
                    id: format!("obs:{}", entry.path),
                    kind: "obsidian".to_string(),
                    title: entry.name,
                    subtitle: entry.rel_path,
                    badge: Some("Obsidian".to_string()),
                    run_id: None,
                    note_id: None,
                    file_path: Some(entry.path),
                    task_id: None,
                    project_id: None,
                    pr_number: None,
                });
            }
        }
    }

    // 4. Cached open tsk tasks
    let tasks = cached_open_tasks().await;
    let mut task_hits = 0usize;
    for t in tasks {
        if task_hits >= params.limit.clamp(1, 20) {
            break;
        }
        let id = t.get("id").and_then(Value::as_str).unwrap_or("");
        let title = t.get("title").and_then(Value::as_str).unwrap_or("");
        let project = t.get("project").and_then(Value::as_str).unwrap_or("");
        let status = t.get("status").and_then(Value::as_str).unwrap_or("");
        if id.to_lowercase().contains(&q_lower)
            || title.to_lowercase().contains(&q_lower)
            || project.to_lowercase().contains(&q_lower)
        {
            task_hits += 1;
            results.push(GlobalSearchResult {
                id: format!("tsk:{id}"),
                kind: "task".to_string(),
                title: format!("{id} · {title}"),
                subtitle: if project.is_empty() {
                    status.to_string()
                } else {
                    format!("{project} · {status}")
                },
                badge: Some(status.to_string()),
                run_id: None,
                note_id: None,
                file_path: None,
                task_id: Some(id.to_string()),
                project_id: None,
                pr_number: None,
            });
        }
    }

    // 5. Cached PRs from Attention snapshot
    let snap = state.attention.current_snapshot();
    for item in snap.items {
        if let (Some(pr_num), Some(proj_id)) = (item.pr_number, item.project_id) {
            if item.title.to_lowercase().contains(&q_lower)
                || item.subtitle.to_lowercase().contains(&q_lower)
                || format!("#{pr_num}").contains(&q_lower)
            {
                results.push(GlobalSearchResult {
                    id: format!("pr:{proj_id}:{pr_num}"),
                    kind: "pr".to_string(),
                    title: item.title,
                    subtitle: item
                        .project_name
                        .map(|n| format!("{n} · {}", item.subtitle))
                        .unwrap_or(item.subtitle),
                    badge: Some(format!("PR #{pr_num}")),
                    run_id: None,
                    note_id: None,
                    file_path: None,
                    task_id: None,
                    project_id: Some(proj_id),
                    pr_number: Some(pr_num),
                });
            }
        }
    }

    Ok(Json(results))
}
