use std::path::PathBuf;

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue},
    Json,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{PinnedActionRecord, ProjectRecord, RunRecord},
    services::{
        coordinator_monitor,
        github::{self, GitHubIssue, GitHubPr, ProjectEpicSummary},
        issue_readiness,
        project_summary::{
            self, CleanupPreviewResponse, CleanupRunReq, CleanupRunResult, ProjectCleanupConfig,
            ProjectGitActionResult, ProjectSummaryResponse,
        },
        projects::{self, FlowContext, GitStatusInfo},
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct CreateProjectReq {
    pub name: Option<String>,
    pub path: String,
    pub github_repo: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateProjectReq {
    pub pinned: Option<bool>,
    pub name: Option<String>,
    pub github_repo: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ScanReq {
    pub roots: Option<Vec<String>>,
    /// Also scan the workspace roots of every enabled, connected machine.
    #[serde(default)]
    pub include_hosts: bool,
}

#[derive(Debug, Deserialize)]
pub struct IssueFilterQuery {
    pub state: Option<String>,
    pub label: Option<String>,
    pub search: Option<String>,
    pub repo: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePinnedActionReq {
    pub title: String,
    pub skill_id: String,
    pub engine: String,
    /// Raw model id (`<endpoint>/<model>` for opencode). Empty/absent: the engine's default.
    pub model: Option<String>,
    /// Reasoning effort. Empty/absent: the engine's default.
    pub effort: Option<String>,
    pub project_id: Option<String>,
    pub permission_mode: Option<String>,
    pub prompt_template: Option<String>,
    pub default_args: Option<String>,
}

/// A listed project: the stored record plus derived fields.
#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: ProjectRecord,
    /// Id of another project on the same GitHub repository (FR-21).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_of: Option<String>,
    /// Where the project exists: the hub first (unless remote-only), then each machine.
    pub locations: Vec<crate::services::hosts::LocationView>,
}

pub async fn list_projects(State(state): State<AppState>) -> AppResult<Json<Vec<ProjectView>>> {
    let rows = projects::list_projects(&state.pool).await?;
    let mut dups = projects::duplicate_map(&rows);
    let mut out = Vec::with_capacity(rows.len());
    for p in rows {
        let duplicate_of = dups.remove(&p.id);
        let locations = crate::services::hosts::locations_view(&state.pool, &p).await;
        out.push(ProjectView { project: p, duplicate_of, locations });
    }
    Ok(Json(out))
}

/// One project with its `locations` (the list item shape).
pub async fn get_project(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<ProjectView>> {
    let rows = projects::list_projects(&state.pool).await?;
    let mut dups = projects::duplicate_map(&rows);
    let p = rows.into_iter().find(|p| p.id == id).ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    let duplicate_of = dups.remove(&p.id);
    let locations = crate::services::hosts::locations_view(&state.pool, &p).await;
    Ok(Json(ProjectView { project: p, duplicate_of, locations }))
}

pub async fn scan_projects(
    State(state): State<AppState>,
    body: Option<Json<ScanReq>>,
) -> AppResult<Json<Vec<ProjectRecord>>> {
    let (req_roots, include_hosts) = match body {
        Some(Json(b)) => (b.roots, b.include_hosts),
        None => (None, false),
    };
    let roots = match req_roots {
        Some(r) if !r.is_empty() => r,
        _ => db::get_settings(&state.pool).await?.workspace_roots,
    };

    let discovered = projects::scan_workspace_roots(&roots);
    let mut rows = projects::upsert_discovered_projects(&state.pool, discovered).await?;
    if include_hosts {
        crate::routes::hosts::scan_all_hosts(&state.pool).await;
        rows = sqlx::query_as("SELECT * FROM projects ORDER BY pinned DESC, LOWER(name) ASC")
            .fetch_all(&state.pool)
            .await?;
    }
    Ok(Json(rows))
}

pub async fn create_project(
    State(state): State<AppState>,
    Json(req): Json<CreateProjectReq>,
) -> AppResult<Json<ProjectRecord>> {
    let pb = PathBuf::from(req.path.trim());
    if !pb.is_dir() {
        return Err(AppError::BadRequest(format!(
            "Directory does not exist: {}",
            pb.display()
        )));
    }
    let canonical = pb
        .canonicalize()
        .unwrap_or(pb.clone())
        .to_string_lossy()
        .to_string();

    let name = req
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            pb.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| canonical.clone())
        });

    let repos_json_file = pb.join(".blubird/repos.json");
    let (kind, repos_json) = if repos_json_file.is_file() {
        (
            "product_docs".to_string(),
            std::fs::read_to_string(&repos_json_file).ok(),
        )
    } else {
        ("repo".to_string(), None)
    };

    let github_repo = req
        .github_repo
        .filter(|s| !s.trim().is_empty())
        .or_else(|| projects::read_github_repo_from_git(&pb));

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO projects (id, name, path, kind, github_repo, parent_product_id, repos_json, discovered_auto, pinned, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, 0, 1, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name, github_repo = COALESCE(excluded.github_repo, projects.github_repo), repos_json = COALESCE(excluded.repos_json, projects.repos_json)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&canonical)
    .bind(&kind)
    .bind(&github_repo)
    .bind(&repos_json)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let saved: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE path = ?")
        .bind(&canonical)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(saved))
}

pub async fn update_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateProjectReq>,
) -> AppResult<Json<ProjectRecord>> {
    let existing: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;

    let pinned = req.pinned.map(|b| if b { 1 } else { 0 }).unwrap_or(existing.pinned);
    let name = match req.name {
        Some(n) if n.trim().is_empty() => {
            return Err(AppError::BadRequest("Project name cannot be empty".to_string()));
        }
        Some(n) => n.trim().to_string(),
        None => existing.name,
    };
    let github_repo = req.github_repo.or(existing.github_repo);

    sqlx::query("UPDATE projects SET pinned = ?, name = ?, github_repo = ? WHERE id = ?")
        .bind(pinned)
        .bind(name)
        .bind(github_repo)
        .bind(&id)
        .execute(&state.pool)
        .await?;

    let updated: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(updated))
}

pub async fn delete_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("DELETE FROM projects WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn project_git_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<GitStatusInfo>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;

    let path = PathBuf::from(&proj.path);
    if !path.is_dir() {
        return Err(AppError::BadRequest(format!(
            "Project directory does not exist: {}",
            path.display()
        )));
    }
    let status = projects::get_git_status(&path)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(status))
}

fn collect_project_repos(proj: &ProjectRecord, specific_repo: Option<&str>) -> Vec<String> {
    let mut repos_to_query: Vec<String> = Vec::new();
    let mut seen_norm: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut push_unique = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let norm = projects::normalize_repo(trimmed).unwrap_or_else(|| trimmed.to_lowercase());
        if seen_norm.insert(norm) {
            repos_to_query.push(trimmed.to_string());
        }
    };

    if let Some(specific) = specific_repo.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(specific);
    } else {
        if let Some(gh) = proj.github_repo.as_deref() {
            push_unique(gh);
        }
        // Prefer the live `.blubird/repos.json` on disk so edits take effect before the next scan.
        let live_repos_json =
            std::fs::read_to_string(PathBuf::from(&proj.path).join(".blubird/repos.json")).ok();
        if let Some(rj) = live_repos_json.as_deref().or(proj.repos_json.as_deref()) {
            for (slug, _) in projects::extract_product_repos(rj) {
                push_unique(&slug);
            }
        }
    }
    repos_to_query
}

/// Canonical deduplication key for a GitHub PR, issue, or epic.
/// Prefers the canonical `url` (which stays identical across repo renames/aliases/redirects),
/// falling back to normalized `owner/repo#number` when `url` is absent.
fn canonical_item_key(url: &str, github_repo: &str, number: i64) -> String {
    let normalized_url = url.trim().trim_end_matches('/').to_lowercase();
    if !normalized_url.is_empty() {
        return normalized_url;
    }
    let normalized_repo = projects::normalize_repo(github_repo)
        .unwrap_or_else(|| github_repo.trim().to_lowercase());
    format!("{normalized_repo}#{number}")
}

/// Most issues fetched per repository.
const ISSUES_PER_REPO_CAP: u32 = 50;
/// Most repositories of one project whose issues are fetched.
const ISSUES_REPO_LIMIT: usize = 6;

/// Issues of a project's repositories, newest first, and whether the list is
/// truncated (epic #1 D8): a repository returned exactly the cap, or
/// repositories beyond the limit were skipped.
async fn fetch_project_issues_with<F, Fut>(
    proj: &ProjectRecord,
    q: &IssueFilterQuery,
    mut fetch_fn: F,
) -> AppResult<(Vec<GitHubIssue>, bool)>
where
    F: FnMut(String, String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<Vec<GitHubIssue>>>,
{
    let repos_to_query = collect_project_repos(proj, q.repo.as_deref());
    if repos_to_query.is_empty() {
        return Ok((Vec::new(), false));
    }

    let state_filter = q.state.as_deref().unwrap_or("open").to_string();
    let claimed = coordinator_monitor::active_claimed_issues(None);
    let mut all_issues = Vec::new();
    let mut seen_issues = std::collections::HashSet::new();
    let mut truncated = repos_to_query.len() > ISSUES_REPO_LIMIT;
    for repo in repos_to_query.into_iter().take(ISSUES_REPO_LIMIT) {
        let mut items = fetch_fn(repo, state_filter.clone())
            .await
            .map_err(|err| AppError::BadGateway(err.to_string()))?;
        if items.len() >= ISSUES_PER_REPO_CAP as usize {
            truncated = true;
        }
        for issue in &mut items {
            if claimed.contains(&(issue.github_repo.clone(), issue.number)) {
                issue.coordinator_claimed = true;
            }
        }
        for issue in items {
            let key = canonical_item_key(&issue.url, &issue.github_repo, issue.number);
            if seen_issues.insert(key) {
                all_issues.push(issue);
            }
        }
    }

    all_issues.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok((all_issues, truncated))
}

async fn fetch_project_prs_with<F, Fut>(
    proj: &ProjectRecord,
    q: &IssueFilterQuery,
    mut fetch_fn: F,
) -> AppResult<Vec<GitHubPr>>
where
    F: FnMut(String, String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<Vec<GitHubPr>>>,
{
    let repos_to_query = collect_project_repos(proj, q.repo.as_deref());
    if repos_to_query.is_empty() {
        return Ok(Vec::new());
    }

    let state_filter = q.state.as_deref().unwrap_or("open").to_string();
    let mut all_prs = Vec::new();
    let mut seen_prs = std::collections::HashSet::new();
    for repo in repos_to_query.into_iter().take(6) {
        let items = fetch_fn(repo, state_filter.clone())
            .await
            .map_err(|err| AppError::BadGateway(err.to_string()))?;
        for pr in items {
            let key = canonical_item_key(&pr.url, &pr.github_repo, pr.number);
            if seen_prs.insert(key) {
                all_prs.push(pr);
            }
        }
    }
    all_prs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(all_prs)
}

/// Issues of a project and whether the list hit a fetch cap (see
/// [`fetch_project_issues_with`]).
pub async fn project_issues_with_truncation(
    state: &AppState,
    id: &str,
    q: &IssueFilterQuery,
) -> AppResult<(Vec<GitHubIssue>, bool)> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;

    let label = q.label.clone();
    let search = q.search.clone();
    fetch_project_issues_with(&proj, q, move |repo, st| {
        let lbl = label.clone();
        let srch = search.clone();
        async move { github::list_issues(&repo, &st, lbl.as_deref(), srch.as_deref(), ISSUES_PER_REPO_CAP).await }
    })
    .await
}

/// MCP `issues_list` and other in-process callers: the issues only.
pub async fn project_issues(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<IssueFilterQuery>,
) -> AppResult<Json<Vec<GitHubIssue>>> {
    Ok(Json(project_issues_with_truncation(&state, &id, &q).await?.0))
}

/// Header set when a project's issue list is truncated (B-14).
pub const RESULT_TRUNCATED_HEADER: &str = "x-result-truncated";

/// Response headers for an issue list: `X-Result-Truncated: true` only when truncated.
pub fn truncation_headers(truncated: bool) -> HeaderMap {
    let mut h = HeaderMap::new();
    if truncated {
        h.insert(RESULT_TRUNCATED_HEADER, HeaderValue::from_static("true"));
    }
    h
}

/// `GET /api/projects/{id}/issues`: the issues, plus `X-Result-Truncated: true`
/// when a fetch cap was hit. The body is the same as [`project_issues`].
pub async fn project_issues_http(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<IssueFilterQuery>,
) -> AppResult<(HeaderMap, Json<Vec<GitHubIssue>>)> {
    let (issues, truncated) = project_issues_with_truncation(&state, &id, &q).await?;
    Ok((truncation_headers(truncated), Json(issues)))
}

/// jev readiness (0-3) per open issue, keyed `owner/repo#number`. Empty when jev is off.
pub async fn project_issues_readiness(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<IssueFilterQuery>,
) -> AppResult<Json<serde_json::Value>> {
    if !crate::services::jev::enabled(&state.pool).await {
        return Ok(Json(serde_json::json!({})));
    }
    let issues = project_issues(State(state.clone()), Path(id), Query(q)).await?.0;
    let checks = issues.iter().take(40).map(|i| {
        let pool = state.pool.clone();
        async move { (format!("{}#{}", i.github_repo, i.number), issue_readiness::assess_issue(&pool, i).await) }
    });
    let mut map = serde_json::Map::new();
    for (key, r) in futures::future::join_all(checks).await {
        if let Some(r) = r {
            map.insert(key, serde_json::json!(r));
        }
    }
    Ok(Json(serde_json::Value::Object(map)))
}

pub async fn project_flow_context(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<FlowContext>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;
    // Re-read the map from disk: onboarding may have rewritten it since the last scan.
    let path = PathBuf::from(&proj.path);
    let live = std::fs::read_to_string(path.join(".blubird/repos.json")).ok();
    let ctx = tokio::task::spawn_blocking(move || {
        projects::flow_context(&path, live.as_deref().or(proj.repos_json.as_deref()))
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;
    Ok(Json(ctx))
}

pub async fn project_prs(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<IssueFilterQuery>,
) -> AppResult<Json<Vec<GitHubPr>>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;

    let all_prs =
        fetch_project_prs_with(&proj, &q, |repo, st| async move { github::list_prs(&repo, &st).await })
            .await?;
    Ok(Json(all_prs))
}

pub async fn list_pinned_actions(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<PinnedActionRecord>>> {
    let rows: Vec<PinnedActionRecord> =
        sqlx::query_as("SELECT * FROM pinned_actions ORDER BY sort_order ASC, created_at ASC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(rows))
}

pub async fn create_pinned_action(
    State(state): State<AppState>,
    Json(req): Json<CreatePinnedActionReq>,
) -> AppResult<Json<PinnedActionRecord>> {
    if req.title.trim().is_empty() {
        return Err(AppError::BadRequest("Title cannot be empty".to_string()));
    }
    if req.skill_id.trim().is_empty() {
        return Err(AppError::BadRequest("skill_id cannot be empty".to_string()));
    }
    crate::services::adapters::require(&req.engine).map_err(AppError::BadRequest)?;
    let (model, effort) = crate::services::engine_models::validate_choice(&state.pool, &req.engine, req.model.as_deref(), req.effort.as_deref())
        .await
        .map_err(AppError::BadRequest)?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let perm = req.permission_mode.unwrap_or_else(|| "auto".to_string());
    if !crate::models::is_valid_permission_mode(&perm) {
        return Err(AppError::BadRequest(format!(
            "Invalid permission_mode '{perm}'"
        )));
    }

    sqlx::query(
        "INSERT INTO pinned_actions (id, title, skill_id, engine, project_id, permission_mode, prompt_template, default_args, sort_order, created_at, model, effort)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&req.title)
    .bind(&req.skill_id)
    .bind(&req.engine)
    .bind(&req.project_id)
    .bind(&perm)
    .bind(&req.prompt_template)
    .bind(&req.default_args)
    .bind(&now)
    .bind(&model)
    .bind(&effort)
    .execute(&state.pool)
    .await?;

    let saved: PinnedActionRecord = sqlx::query_as("SELECT * FROM pinned_actions WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(saved))
}

#[derive(Debug, Deserialize)]
pub struct ProjectGitActionReq {
    pub repo_path: Option<String>,
    pub action: String, // "fetch" | "pull" | "checkout" | "prune_worktrees"
    pub branch: Option<String>,
}

pub async fn project_summary(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<ProjectSummaryResponse>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;

    let resolved = project_summary::resolve_project_repos(&proj);
    let repo_paths: Vec<String> = resolved.iter().map(|r| r.path.clone()).collect();

    let repo_futs = resolved
        .iter()
        .cloned()
        .map(project_summary::build_repo_summary);
    let coord_fut = tokio::task::spawn_blocking(coordinator_monitor::list_coordinator_runs);
    let runs_fut = sqlx::query_as::<_, RunRecord>(
        "SELECT * FROM runs
         WHERE status IN ('running', 'queued', 'waiting_input', 'interactive')
         ORDER BY created_at DESC LIMIT 40",
    )
    .fetch_all(&state.pool);
    let pty_fut = state.pty.list_sessions();

    let (repos, coord_res, all_active_runs, all_ptys) =
        tokio::join!(futures::future::join_all(repo_futs), coord_fut, runs_fut, pty_fut);

    let mut coordinators = project_summary::filter_project_coordinators(
        coord_res.unwrap_or_default(),
        &resolved,
    );
    coordinator_monitor::annotate_sessions(&state.pty, &mut coordinators).await;
    coordinator_monitor::annotate_needs_you(&state.pool, &mut coordinators).await;

    let active_runs: Vec<RunRecord> = all_active_runs
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            r.project_id.as_deref() == Some(proj.id.as_str())
                || repo_paths
                    .iter()
                    .any(|rp| r.repo_path == *rp || r.repo_path.starts_with(&format!("{rp}/")))
        })
        .collect();

    let run_pty_ids: std::collections::HashSet<String> = active_runs
        .iter()
        .filter_map(|r| r.pty_session_id.clone())
        .collect();

    let active_pty_sessions = all_ptys
        .into_iter()
        .filter(|p| {
            run_pty_ids.contains(&p.id)
                || repo_paths
                    .iter()
                    .any(|rp| p.cwd == *rp || p.cwd.starts_with(&format!("{rp}/")))
        })
        .collect();

    let cleanup_config = ProjectCleanupConfig::from_json(proj.cleanup_config_json.as_deref());
    let maintenance = crate::services::git_maintenance::status_for(&resolved);

    Ok(Json(ProjectSummaryResponse {
        project_id: proj.id,
        repos,
        coordinators,
        active_runs,
        active_pty_sessions,
        cleanup_config,
        maintenance,
    }))
}

pub async fn project_epics(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Vec<ProjectEpicSummary>>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;

    let repos_to_query = collect_project_repos(&proj, None);
    if repos_to_query.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let futs = repos_to_query
        .into_iter()
        .take(6)
        .map(|repo| async move { github::list_open_epics(&repo).await });

    let results = futures::future::join_all(futs).await;
    let mut epics = Vec::new();
    let mut seen_epics = std::collections::HashSet::new();
    let mut first_err = None;
    for res in results {
        match res {
            Ok(items) => {
                for epic in items {
                    let key = canonical_item_key(&epic.url, &epic.github_repo, epic.number);
                    if seen_epics.insert(key) {
                        epics.push(epic);
                    }
                }
            }
            Err(e) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
        }
    }
    if epics.is_empty() {
        if let Some(e) = first_err {
            return Err(AppError::BadGateway(e.to_string()));
        }
    }
    epics.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(Json(epics))
}

pub async fn project_git_action(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ProjectGitActionReq>,
) -> AppResult<Json<ProjectGitActionResult>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;

    let repo_path = project_summary::validate_repo_path(&proj, req.repo_path.as_deref())
        .map_err(|e| AppError::BadRequest(e.to_string()))?;

    let res = project_summary::run_git_action(&repo_path, &req.action, req.branch.as_deref())
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(res))
}

pub async fn update_project_cleanup_config(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(cfg): Json<ProjectCleanupConfig>,
) -> AppResult<Json<ProjectCleanupConfig>> {
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Project not found".to_string()));
    }
    let json = serde_json::to_string(&cfg).map_err(|e| AppError::Internal(e.into()))?;
    sqlx::query("UPDATE projects SET cleanup_config_json = ? WHERE id = ?")
        .bind(&json)
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(cfg))
}

pub async fn project_cleanup_preview(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<CleanupPreviewResponse>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;

    let preview = project_summary::preview_cleanup(&proj).await;
    Ok(Json(preview))
}

pub async fn project_cleanup_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CleanupRunReq>,
) -> AppResult<Json<CleanupRunResult>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    projects::ensure_local(&proj).map_err(AppError::BadRequest)?;

    let res = project_summary::run_cleanup(&proj, req).await;
    Ok(Json(res))
}

pub async fn delete_pinned_action(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("DELETE FROM pinned_actions WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;

    fn sample_project(github_repo: Option<&str>) -> ProjectRecord {
        ProjectRecord {
            id: "p1".to_string(),
            name: "sample".to_string(),
            path: "/tmp/sample".to_string(),
            kind: "repo".to_string(),
            github_repo: github_repo.map(str::to_string),
            parent_product_id: None,
            repos_json: None,
            discovered_auto: 0,
            pinned: 0,
            created_at: "2026-12-09T00:00:00Z".to_string(),
            vibexp_team_id: None,
            vibexp_project_id: None,
            cleanup_config_json: None,
            default_host_id: None,
        }
    }

    #[tokio::test]
    async fn project_issues_and_prs_return_empty_when_no_repo_and_502_on_gh_error() {
        let q = IssueFilterQuery {
            state: None,
            label: None,
            search: None,
            repo: None,
        };

        let local_proj = sample_project(None);
        let (issues, truncated) = fetch_project_issues_with(&local_proj, &q, |_, _| async {
            anyhow::bail!("should not be called")
        })
        .await
        .unwrap();
        assert!(issues.is_empty());
        assert!(!truncated);

        let prs = fetch_project_prs_with(&local_proj, &q, |_, _| async {
            anyhow::bail!("should not be called")
        })
        .await
        .unwrap();
        assert!(prs.is_empty());

        let gh_proj = sample_project(Some("org/repo"));
        let err_issues = fetch_project_issues_with(&gh_proj, &q, |_, _| async {
            anyhow::bail!("gh auth failed")
        })
        .await
        .unwrap_err();
        assert_eq!(
            err_issues.into_response().status(),
            axum::http::StatusCode::BAD_GATEWAY
        );

        let err_prs = fetch_project_prs_with(&gh_proj, &q, |_, _| async {
            anyhow::bail!("gh pr failed")
        })
        .await
        .unwrap_err();
        assert_eq!(
            err_prs.into_response().status(),
            axum::http::StatusCode::BAD_GATEWAY
        );
    }

    fn issues(repo: &str, n: usize) -> Vec<GitHubIssue> {
        (0..n)
            .map(|i| GitHubIssue {
                number: i as i64 + 1,
                title: format!("issue {i}"),
                state: "OPEN".into(),
                url: format!("https://github.com/{repo}/issues/{}", i + 1),
                body: None,
                updated_at: format!("2026-12-01T00:00:{:02}Z", i % 60),
                labels: vec![],
                assignees: vec![],
                github_repo: repo.into(),
                coordinator_claimed: false,
                project_items: vec![],
            })
            .collect()
    }

    fn no_filter() -> IssueFilterQuery {
        IssueFilterQuery { state: None, label: None, search: None, repo: None }
    }

    #[tokio::test]
    async fn issue_list_flags_truncation_at_the_per_repo_cap() {
        let proj = sample_project(Some("org/repo"));
        let (list, truncated) =
            fetch_project_issues_with(&proj, &no_filter(), |r, _| async move { Ok(issues(&r, 50)) }).await.unwrap();
        assert_eq!(list.len(), 50);
        assert!(truncated);
        let (list49, truncated) =
            fetch_project_issues_with(&proj, &no_filter(), |r, _| async move { Ok(issues(&r, 49)) }).await.unwrap();
        assert_eq!(list49.len(), 49);
        assert!(!truncated);
    }

    #[tokio::test]
    async fn issue_list_flags_truncation_when_repos_beyond_the_limit_are_skipped() {
        let repos: Vec<String> = (1..=7).map(|i| format!("org/r{i}")).collect();
        let mut proj = sample_project(None);
        proj.repos_json = Some(serde_json::to_string(&repos).unwrap());
        let mut called = Vec::new();
        let (list, truncated) = fetch_project_issues_with(&proj, &no_filter(), |r, _| {
            called.push(r.clone());
            async move { Ok(issues(&r, 3)) }
        })
        .await
        .unwrap();
        assert_eq!(called.len(), ISSUES_REPO_LIMIT);
        assert_eq!(list.len(), 18);
        assert!(truncated);

        proj.repos_json = Some(serde_json::to_string(&repos[..6]).unwrap());
        let (_, truncated) =
            fetch_project_issues_with(&proj, &no_filter(), |r, _| async move { Ok(issues(&r, 49)) }).await.unwrap();
        assert!(!truncated);
    }

    #[test]
    fn truncation_header_only_when_truncated() {
        let h = truncation_headers(true);
        assert_eq!(h.get("X-Result-Truncated").unwrap(), "true");
        assert!(truncation_headers(false).is_empty());
    }

    fn sample_pr(repo: &str, number: i64, url: &str, updated_at: &str) -> GitHubPr {
        GitHubPr {
            number,
            title: format!("PR #{number}"),
            state: "OPEN".into(),
            is_draft: false,
            head_ref_name: format!("feat/{number}"),
            base_ref_name: "main".into(),
            review_decision: None,
            url: url.into(),
            updated_at: updated_at.into(),
            author: None,
            status_check_rollup: None,
            additions: None,
            deletions: None,
            mergeable: None,
            labels: None,
            review_requests: None,
            created_at: None,
            github_repo: repo.into(),
        }
    }

    #[test]
    fn collect_project_repos_normalizes_and_prefers_live_repos_json() {
        let mut proj = sample_project(Some("TradeCompanyCRM/trade-crm"));
        proj.repos_json = Some(
            r#"{"repos":[{"repo":"tradecompanycrm/trade-crm.git"},{"repo":"Org/Api/"},{"repo":"org/api"}]}"#
                .to_string(),
        );
        let repos = collect_project_repos(&proj, None);
        assert_eq!(repos, vec!["TradeCompanyCRM/trade-crm", "Org/Api/"]);

        let tmp = tempfile::TempDir::new().unwrap();
        let bb = tmp.path().join(".blubird");
        std::fs::create_dir_all(&bb).unwrap();
        std::fs::write(
            bb.join("repos.json"),
            r#"{"repos":[{"repo":"TradeCompanyCRM/trade-crm"}]}"#,
        )
        .unwrap();
        let mut live_proj = sample_project(Some("TradeCompanyCRM/trade-crm"));
        live_proj.path = tmp.path().to_string_lossy().to_string();
        live_proj.repos_json =
            Some(r#"{"repos":[{"repo":"blubird-interactiveltd/trade-crm"}]}"#.to_string());
        assert_eq!(
            collect_project_repos(&live_proj, None),
            vec!["TradeCompanyCRM/trade-crm"]
        );
    }

    #[tokio::test]
    async fn project_prs_deduplicates_across_repo_aliases_and_redirects() {
        let mut proj = sample_project(Some("TradeCompanyCRM/trade-crm"));
        proj.repos_json = Some(
            r#"{"repos":[{"repo":"blubird-interactiveltd/trade-crm"}]}"#.to_string(),
        );

        let prs = fetch_project_prs_with(&proj, &no_filter(), |repo, _| async move {
            Ok(vec![
                sample_pr(
                    &repo,
                    42,
                    "https://github.com/TradeCompanyCRM/trade-crm/pull/42",
                    "2026-12-14T10:00:00Z",
                ),
                sample_pr(
                    &repo,
                    43,
                    "https://github.com/TradeCompanyCRM/trade-crm/pull/43/",
                    "2026-12-14T11:00:00Z",
                ),
            ])
        })
        .await
        .unwrap();

        assert_eq!(prs.len(), 2);
        assert_eq!(prs[0].number, 43);
        assert_eq!(prs[0].github_repo, "TradeCompanyCRM/trade-crm");
        assert_eq!(prs[1].number, 42);
        assert_eq!(prs[1].github_repo, "TradeCompanyCRM/trade-crm");
    }

    #[tokio::test]
    async fn project_issues_deduplicates_across_repo_aliases_and_redirects() {
        let mut proj = sample_project(Some("TradeCompanyCRM/trade-crm"));
        proj.repos_json = Some(
            r#"{"repos":[{"repo":"blubird-interactiveltd/trade-crm"}]}"#.to_string(),
        );

        let (list, truncated) = fetch_project_issues_with(&proj, &no_filter(), |repo, _| async move {
            Ok(vec![GitHubIssue {
                number: 7,
                title: "Issue 7".into(),
                state: "OPEN".into(),
                url: "https://github.com/TradeCompanyCRM/trade-crm/issues/7".into(),
                body: None,
                updated_at: "2026-12-14T10:00:00Z".into(),
                labels: vec![],
                assignees: vec![],
                github_repo: repo,
                coordinator_claimed: false,
                project_items: vec![],
            }])
        })
        .await
        .unwrap();

        assert!(!truncated);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].github_repo, "TradeCompanyCRM/trade-crm");
    }
}
