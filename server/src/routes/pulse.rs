use std::{
    collections::HashMap,
    path::PathBuf,
    sync::OnceLock,
    time::{Duration, Instant},
};

use axum::{
    extract::{Query, State},
    Json,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{
    error::{AppError, AppResult},
    models::{ProjectRecord, RunRecord},
    services::{github, projects, tsk},
    state::AppState,
};

const CACHE_TTL: Duration = Duration::from_secs(180);

#[derive(Debug, Deserialize)]
pub struct PulseQuery {
    #[serde(default = "default_scope")]
    pub scope: String,
    /// Limit the snapshot to this one project (epic #1 D11); wins over `scope`.
    pub project_id: Option<String>,
}

fn default_scope() -> String {
    "pinned".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct PulseWaitingRun {
    pub id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PulsePrItem {
    pub project_id: String,
    pub project_name: String,
    pub number: i64,
    pub title: String,
    pub head_ref: String,
    pub url: String,
    /// `ready_to_merge` | `failing_ci`
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PulseDirtyRepo {
    pub project_id: String,
    pub project_name: String,
    pub branch: String,
    pub dirty_count: usize,
    pub ahead: i64,
    pub behind: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PulseBlockedTask {
    pub id: String,
    pub title: String,
    pub project: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PulseSnapshot {
    pub scope: String,
    /// Echo of the `project_id` the snapshot is limited to, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub waiting_runs: Vec<PulseWaitingRun>,
    pub prs: Vec<PulsePrItem>,
    pub dirty_repos: Vec<PulseDirtyRepo>,
    pub blocked_tasks: Vec<PulseBlockedTask>,
    pub updated_at: String,
}

struct CachedPulse {
    prs: Vec<PulsePrItem>,
    dirty_repos: Vec<PulseDirtyRepo>,
    blocked_tasks: Vec<PulseBlockedTask>,
    fetched_at: Instant,
    updated_at: String,
}

static PULSE_CACHE: OnceLock<Mutex<HashMap<String, CachedPulse>>> = OnceLock::new();

/// When each cached Pulse entry was fetched, by key (tests only).
#[cfg(test)]
pub(crate) async fn cache_fetched_at(key: &str) -> Option<Instant> {
    let cache = PULSE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    cache.lock().await.get(key).map(|c| c.fetched_at)
}

fn pr_checks_failed(rollup: Option<&Value>) -> bool {
    let Some(Value::Array(arr)) = rollup else {
        return false;
    };
    arr.iter().any(|c| {
        let concl = c
            .get("conclusion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_uppercase();
        let state = c
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_uppercase();
        matches!(
            concl.as_str(),
            "FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE"
        ) || matches!(state.as_str(), "FAILURE" | "ERROR")
    })
}

async fn compute_pulse(
    state: &AppState,
    scope: &str,
    project_id: Option<&str>,
    force: bool,
) -> AppResult<PulseSnapshot> {
    let norm_scope = if scope == "all" { "all" } else { "pinned" };
    let project_id = project_id.map(str::trim).filter(|p| !p.is_empty());

    let all_projects: Vec<ProjectRecord> =
        sqlx::query_as("SELECT * FROM projects WHERE path NOT LIKE 'hc://%' ORDER BY pinned DESC, name ASC")
            .fetch_all(&state.pool)
            .await?;
    let proj_names: HashMap<String, String> = all_projects
        .iter()
        .map(|p| (p.id.clone(), p.name.clone()))
        .collect();
    let only: Option<ProjectRecord> = match project_id {
        Some(id) => Some(
            all_projects
                .iter()
                .find(|p| p.id == id)
                .cloned()
                .ok_or_else(|| AppError::NotFound("Project not found".into()))?,
        ),
        None => None,
    };
    // One project's results never share a cache entry with `pinned` or `all`.
    let cache_key = match &only {
        Some(p) => format!("project:{}", p.id),
        None => norm_scope.to_string(),
    };
    let echo_id = only.as_ref().map(|p| p.id.clone());

    // Always fetch waiting runs fresh from SQLite (<1ms).
    let runs: Vec<RunRecord> = match &only {
        Some(p) => sqlx::query_as(
            "SELECT * FROM runs WHERE status = 'waiting_for_input' AND mode != 'frontdoor' AND project_id = ? ORDER BY created_at DESC LIMIT 20",
        )
        .bind(&p.id)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default(),
        None => sqlx::query_as(
            "SELECT * FROM runs WHERE status = 'waiting_for_input' AND mode != 'frontdoor' ORDER BY created_at DESC LIMIT 20",
        )
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default(),
    };
    let waiting_runs: Vec<PulseWaitingRun> = runs
        .into_iter()
        .map(|r| PulseWaitingRun {
            id: r.id,
            title: r.title,
            project_name: r.project_id.as_ref().and_then(|id| proj_names.get(id)).cloned(),
            created_at: r.created_at,
        })
        .collect();

    let cache = PULSE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if !force {
        let guard = cache.lock().await;
        if let Some(hit) = guard.get(&cache_key) {
            if hit.fetched_at.elapsed() < CACHE_TTL {
                return Ok(PulseSnapshot {
                    scope: norm_scope.to_string(),
                    project_id: echo_id,
                    waiting_runs,
                    prs: hit.prs.clone(),
                    dirty_repos: hit.dirty_repos.clone(),
                    blocked_tasks: hit.blocked_tasks.clone(),
                    updated_at: hit.updated_at.clone(),
                });
            }
        }
    }

    let mut target_projects: Vec<ProjectRecord> = if let Some(p) = &only {
        vec![p.clone()]
    } else if norm_scope == "pinned" {
        all_projects.iter().filter(|p| p.pinned > 0).cloned().collect()
    } else {
        all_projects.clone()
    };
    if target_projects.is_empty() && norm_scope == "pinned" && only.is_none() {
        target_projects = all_projects.iter().take(6).cloned().collect();
    }

    // Parallel local git status + GitHub PR checks.
    let mut git_handles = Vec::new();
    let mut pr_handles = Vec::new();

    for p in target_projects.into_iter().take(12) {
        let pid = p.id.clone();
        let pname = p.name.clone();
        let path = PathBuf::from(&p.path);
        git_handles.push(tokio::spawn(async move {
            let st = projects::get_git_status(&path).await.ok()?;
            let (behind, ahead) = git_ahead_behind(&path).await.unwrap_or((0, 0));
            if st.dirty_count > 0 || ahead > 0 || behind > 0 {
                Some(PulseDirtyRepo {
                    project_id: pid,
                    project_name: pname,
                    branch: st.branch,
                    dirty_count: st.dirty_count,
                    ahead,
                    behind,
                })
            } else {
                None
            }
        }));

        if let Some(repo) = p.github_repo.filter(|r| !r.is_empty()) {
            let pid = p.id.clone();
            let pname = p.name.clone();
            pr_handles.push(tokio::spawn(async move {
                let prs = github::list_prs(&repo, "open").await.unwrap_or_default();
                let mut out = Vec::new();
                for pr in prs {
                    if pr.is_draft {
                        continue;
                    }
                    if pr_checks_failed(pr.status_check_rollup.as_ref()) {
                        out.push(PulsePrItem {
                            project_id: pid.clone(),
                            project_name: pname.clone(),
                            number: pr.number,
                            title: pr.title,
                            head_ref: pr.head_ref_name,
                            url: pr.url,
                            kind: "failing_ci".to_string(),
                        });
                    } else if pr.review_decision.as_deref() == Some("APPROVED")
                        && pr.mergeable.as_deref() != Some("CONFLICTING")
                    {
                        out.push(PulsePrItem {
                            project_id: pid.clone(),
                            project_name: pname.clone(),
                            number: pr.number,
                            title: pr.title,
                            head_ref: pr.head_ref_name,
                            url: pr.url,
                            kind: "ready_to_merge".to_string(),
                        });
                    }
                }
                out
            }));
        }
    }

    let task_project = only.as_ref().map(|p| p.name.clone());
    let tsk_handle = tokio::spawn(async move {
        let tasks = tsk::list_tasks_filtered("open", task_project.as_deref(), None)
            .await
            .unwrap_or_default();
        let mut out = Vec::new();
        for t in tasks {
            let status = t
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let needs_me = t
                .get("needs_me")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                || status == "blocked";
            if !needs_me {
                continue;
            }
            let id = t.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            if id.is_empty() {
                continue;
            }
            let title = t
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Blocked task")
                .to_string();
            let project = t.get("project").and_then(Value::as_str).map(|s| s.to_string());
            if task_project.is_some() && project != task_project {
                continue;
            }
            let reason = t
                .get("blocked_reason")
                .or_else(|| t.get("waiting_on"))
                .and_then(Value::as_str)
                .unwrap_or(&status)
                .to_string();
            out.push(PulseBlockedTask {
                id,
                title,
                project,
                reason,
            });
        }
        out
    });

    let mut dirty_repos = Vec::new();
    for h in git_handles {
        if let Ok(Some(item)) = h.await {
            dirty_repos.push(item);
        }
    }

    let mut prs = Vec::new();
    for h in pr_handles {
        if let Ok(mut list) = h.await {
            prs.append(&mut list);
        }
    }

    let blocked_tasks = tsk_handle.await.unwrap_or_default();
    let updated_at = Utc::now().to_rfc3339();

    {
        let mut guard = cache.lock().await;
        guard.insert(
            cache_key,
            CachedPulse {
                prs: prs.clone(),
                dirty_repos: dirty_repos.clone(),
                blocked_tasks: blocked_tasks.clone(),
                fetched_at: Instant::now(),
                updated_at: updated_at.clone(),
            },
        );
    }

    Ok(PulseSnapshot {
        scope: norm_scope.to_string(),
        project_id: echo_id,
        waiting_runs,
        prs,
        dirty_repos,
        blocked_tasks,
        updated_at,
    })
}

async fn git_ahead_behind(repo: &std::path::Path) -> Option<(i64, i64)> {
    let out = tokio::process::Command::new("git")
        .args(["rev-list", "--left-right", "--count", "@{u}...HEAD"])
        .current_dir(repo)
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.split_whitespace();
    let behind: i64 = parts.next()?.parse().ok()?;
    let ahead: i64 = parts.next()?.parse().ok()?;
    Some((behind, ahead))
}

pub async fn get_pulse(
    State(state): State<AppState>,
    Query(q): Query<PulseQuery>,
) -> AppResult<Json<PulseSnapshot>> {
    Ok(Json(compute_pulse(&state, &q.scope, q.project_id.as_deref(), false).await?))
}

pub async fn refresh_pulse(
    State(state): State<AppState>,
    Query(q): Query<PulseQuery>,
) -> AppResult<Json<PulseSnapshot>> {
    Ok(Json(compute_pulse(&state, &q.scope, q.project_id.as_deref(), true).await?))
}
