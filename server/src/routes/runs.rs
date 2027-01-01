use std::convert::Infallible;

use axum::{
    extract::{Path, Query, State},
    response::sse::{Event, KeepAlive, Sse},
    Json,
};
use chrono::Utc;
use futures::stream::Stream;
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{DispatchBatchRecord, ProjectRecord, RunEventRecord, RunRecord},
    services::{
        coordinator_control,
        coordinator_monitor::{self, CoordinatorRunSummary},
        coordinator_proxy, run_proxy,
        github, handoff, issue_readiness, jev, projects, question_hint,
        runner::make_run_record,
    },
    state::AppState,
};

#[derive(Debug, Deserialize, Default)]
pub struct CreateRunReq {
    pub project_id: Option<String>,
    pub repo_path: Option<String>,
    pub skill_id: Option<String>,
    pub title: Option<String>,
    pub prompt: String,
    pub engine: Option<String>,
    /// Raw model id (`<endpoint>/<model>` for opencode). Empty/absent: the engine's default.
    pub model: Option<String>,
    /// Reasoning effort (see `GET /api/agents` capabilities.efforts). Empty/absent: default.
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub issue_number: Option<i64>,
    pub github_repo: Option<String>,
    /// Ties the run to a pull request of `github_repo` (PR Review page).
    pub pr_number: Option<i64>,
    pub queue: Option<bool>,
    /// Accepted for compatibility; every run now starts in a terminal ("interactive").
    pub mode: Option<String>,
    /// Machine to run on: an hc machine id or name, or `local`. Absent: the project's default
    /// machine, else the hub's checkout, else the only machine that has the project.
    pub host: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReplyRunReq {
    #[serde(default)]
    pub message: String,
    /// Answer the open question by picking this option (0-based).
    pub option_index: Option<usize>,
    /// Several picks, for a multi-select question (0-based).
    #[serde(default)]
    pub option_indices: Vec<usize>,
    /// Answer the open question using `message` as custom free-text ("Other / Type something").
    #[serde(default)]
    pub custom_answer: bool,
}

#[derive(Debug, Deserialize)]
pub struct ContinueWithEngineReq {
    pub engine: String,
    /// Raw model id (`<endpoint>/<model>` for opencode). Empty/absent: the engine's default.
    pub model: Option<String>,
    /// Reasoning effort (see `GET /api/agents` capabilities.efforts). Empty/absent: default.
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    /// Optional extra instruction appended to the handoff prompt.
    pub note: Option<String>,
    /// When true (default), end the source run if it is still live after starting the new one.
    pub stop_source: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct BatchIssueItem {
    pub number: i64,
    pub title: Option<String>,
    pub github_repo: String,
}

#[derive(Debug, Deserialize)]
pub struct BatchDispatchReq {
    pub project_id: Option<String>,
    pub skill_id: String,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub max_parallel: Option<i64>,
    pub issues: Vec<BatchIssueItem>,
    pub mode: Option<String>,
    /// Machine to run on (id, hc name or `local`); see `CreateRunReq::host`.
    pub host: Option<String>,
    /// Skip the jev readiness gate for `implement-issue`.
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Deserialize)]
pub struct ListRunsQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
    /// Only runs of this GitHub repo (`owner/name`).
    pub github_repo: Option<String>,
    /// Only runs tied to this PR (needs `github_repo`).
    pub pr_number: Option<i64>,
    /// `true`: only runs tied to any PR.
    pub has_pr: Option<bool>,
    /// Only runs of this machine (id or hc name); `local` for the hub's own.
    pub host: Option<String>,
}

pub async fn list_runs(
    State(state): State<AppState>,
    Query(q): Query<ListRunsQuery>,
) -> AppResult<Json<Vec<RunRecord>>> {
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    // A run's proxy owner works in the background: it is reached from its run's decisions popup.
    let mut where_sql = String::from("mode != 'frontdoor' AND id NOT IN (SELECT run_id FROM run_proxies)");
    let status = q.status.filter(|s| !s.is_empty());
    let repo = q.github_repo.filter(|s| !s.trim().is_empty());
    if status.is_some() {
        where_sql.push_str(" AND status = ?");
    }
    if repo.is_some() {
        where_sql.push_str(" AND github_repo = ?");
    }
    if q.pr_number.is_some() {
        where_sql.push_str(" AND pr_number = ?");
    }
    if q.has_pr == Some(true) {
        where_sql.push_str(" AND pr_number IS NOT NULL");
    }
    // `local` -> the hub's runs; otherwise a machine by id or name (unknown: matches nothing).
    let host_filter: Option<Option<String>> = match q.host.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(h) if h.eq_ignore_ascii_case(crate::services::hosts::LOCAL_ID) => Some(None),
        Some(h) => Some(Some(
            crate::services::hosts::find_host(&state.pool, h)
                .await
                .ok()
                .flatten()
                .map(|r| r.id)
                .unwrap_or_else(|| h.to_string()),
        )),
    };
    match &host_filter {
        Some(None) => where_sql.push_str(" AND host_id IS NULL"),
        Some(Some(_)) => where_sql.push_str(" AND host_id = ?"),
        None => {}
    }

    let recent_sql = format!("SELECT * FROM runs WHERE {where_sql} ORDER BY created_at DESC LIMIT ?");
    let mut recent_query = sqlx::query_as::<_, RunRecord>(&recent_sql);
    if let Some(ref st) = status {
        recent_query = recent_query.bind(st);
    }
    if let Some(ref r) = repo {
        recent_query = recent_query.bind(r);
    }
    if let Some(n) = q.pr_number {
        recent_query = recent_query.bind(n);
    }
    if let Some(Some(h)) = &host_filter {
        recent_query = recent_query.bind(h);
    }
    let mut rows: Vec<RunRecord> = recent_query.bind(limit).fetch_all(&state.pool).await?;

    // Always include pinned runs matching the explicit filters, even if older than `limit`.
    let pinned_sql = format!(
        "SELECT * FROM runs WHERE {where_sql} AND pinned = 1 ORDER BY created_at DESC"
    );
    let mut pinned_query = sqlx::query_as::<_, RunRecord>(&pinned_sql);
    if let Some(ref st) = status {
        pinned_query = pinned_query.bind(st);
    }
    if let Some(ref r) = repo {
        pinned_query = pinned_query.bind(r);
    }
    if let Some(n) = q.pr_number {
        pinned_query = pinned_query.bind(n);
    }
    if let Some(Some(h)) = &host_filter {
        pinned_query = pinned_query.bind(h);
    }
    let pinned_rows: Vec<RunRecord> = pinned_query.fetch_all(&state.pool).await?;
    if !pinned_rows.is_empty() {
        let mut seen: std::collections::HashSet<String> =
            rows.iter().map(|r| r.id.clone()).collect();
        for run in pinned_rows {
            if seen.insert(run.id.clone()) {
                rows.push(run);
            }
        }
        rows.sort_by(|a, b| b.pinned.cmp(&a.pinned).then_with(|| b.created_at.cmp(&a.created_at)));
    }
    Ok(Json(rows))
}

pub async fn create_run(
    State(state): State<AppState>,
    Json(req): Json<CreateRunReq>,
) -> AppResult<Json<RunRecord>> {
    let has_skill = req
        .skill_id
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_skill && req.prompt.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Prompt cannot be empty when skill_id is absent".to_string(),
        ));
    }

    let settings = db::get_settings(&state.pool).await?;

    let engine = req.engine.unwrap_or(settings.default_engine);
    crate::services::adapters::require_enabled(&engine, &settings.disabled_agents).map_err(AppError::BadRequest)?;
    let (model, effort) = crate::services::engine_models::validate_choice(&state.pool, &engine, req.model.as_deref(), req.effort.as_deref())
        .await
        .map_err(AppError::BadRequest)?;

    let target = resolve_launch_target(
        &state,
        req.host.as_deref(),
        req.project_id.as_deref(),
        req.repo_path.as_deref().filter(|s| !s.trim().is_empty()),
        &engine,
    )
    .await?;
    let repo_path = target.repo_path.clone();
    let permission_mode = req
        .permission_mode
        .unwrap_or(settings.default_permission_mode);
    if !crate::models::is_valid_permission_mode(&permission_mode) {
        return Err(AppError::BadRequest(format!(
            "Invalid permission_mode '{permission_mode}': must be 'accept-edits', 'auto', 'plan', or 'bypass'"
        )));
    }

    let full_prompt = if let Some(skill_id) = req.skill_id.as_deref().filter(|s| !s.is_empty()) {
        let skills = state.get_skills();
        if let Some(skill) = skills.into_iter().find(|s| s.id == skill_id || s.command == skill_id)
        {
            if req.prompt.trim().is_empty() {
                skill.command
            } else if req.prompt.trim().starts_with('/') {
                req.prompt
            } else {
                format!("{} {}", skill.command, req.prompt.trim())
            }
        } else {
            req.prompt
        }
    } else {
        req.prompt
    };

    let title = req.title.unwrap_or_else(|| {
        full_prompt
            .lines()
            .next()
            .unwrap_or("Run")
            .chars()
            .take(80)
            .collect()
    });

    let mode = parse_mode(req.mode.as_deref())?;
    let queued = req.queue.unwrap_or(false);
    let mut record = make_run_record(
        req.project_id,
        repo_path,
        req.skill_id,
        title,
        full_prompt,
        engine,
        permission_mode,
        req.issue_number,
        req.github_repo,
        None,
        queued,
    );
    record.mode = mode;
    record.model = model;
    record.effort = effort;
    record.pr_number = req.pr_number.filter(|n| *n > 0);
    record.host_id = target.host.as_ref().map(|h| h.id.clone());

    let saved = state
        .runner
        .create_and_maybe_start(record, !queued)
        .await?;
    // The machine picked in the launch dialog becomes the project's default.
    if target.explicit {
        if let Some(pid) = saved.project_id.as_deref() {
            let _ = sqlx::query("UPDATE projects SET default_host_id = ? WHERE id = ?")
                .bind(&saved.host_id)
                .bind(pid)
                .execute(&state.pool)
                .await;
        }
    }
    Ok(Json(saved))
}

/// Where a launch runs: the machine (None: the hub), the working directory on it, and whether
/// the caller named the machine.
pub struct LaunchTarget {
    pub host: Option<crate::services::hosts::HostCtx>,
    pub repo_path: String,
    pub explicit: bool,
}

/// The machine of a launch and what is known about the project there.
pub struct HostChoice {
    /// None: the hub.
    pub host: Option<crate::services::hosts::HostCtx>,
    pub explicit: bool,
    pub project: Option<ProjectRecord>,
    pub locations: Vec<crate::models::ProjectLocation>,
}

/// Picks the machine of a launch (see `hosts::pick_host` for the order) and checks that it can
/// run `engine` (enabled, connected, binary present, Claude logged in).
pub async fn resolve_host_choice(
    state: &AppState,
    host: Option<&str>,
    project_id: Option<&str>,
    engine: &str,
) -> AppResult<HostChoice> {
    use crate::services::hosts;
    let project: Option<ProjectRecord> = match project_id {
        Some(pid) => Some(
            sqlx::query_as("SELECT * FROM projects WHERE id = ?")
                .bind(pid)
                .fetch_optional(&state.pool)
                .await?
                .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?,
        ),
        None => None,
    };
    let host = host.map(str::trim).filter(|s| !s.is_empty());
    let explicit_host = match host {
        Some(h) => Some(hosts::find_host(&state.pool, h).await.map_err(AppError::BadRequest)?),
        None => None,
    };
    let locations = match &project {
        Some(p) => hosts::project_locations(&state.pool, &p.id).await?,
        None => Vec::new(),
    };
    let local_ok = project.as_ref().is_some_and(|p| !projects::is_remote_only(p) && std::path::Path::new(&p.path).is_dir());
    let loc_ids: Vec<String> = locations.iter().map(|l| l.host_id.clone()).collect();
    let picked = hosts::pick_host(
        explicit_host.as_ref().map(|h| h.as_ref().map(|r| r.id.as_str())),
        project.as_ref().and_then(|p| p.default_host_id.as_deref()),
        &loc_ids,
        local_ok,
    );
    let chosen = match (picked, &project) {
        // No project (a bare repo_path or the home folder) runs on the hub unless a machine is named.
        (Err(_), None) => None,
        (r, _) => r.map_err(AppError::BadRequest)?,
    };
    let explicit = explicit_host.is_some();
    let ctx = match chosen {
        None => None,
        Some(id) => {
            let rec = hosts::get_host(&state.pool, &id)
                .await?
                .ok_or_else(|| AppError::BadRequest("Unknown machine".to_string()))?;
            Some(hosts::launchable(&state.pool, &rec, engine).await.map_err(AppError::BadRequest)?)
        }
    };
    Ok(HostChoice { host: ctx, explicit, project, locations })
}

/// Resolves the machine and directory of a single launch; the directory must exist there.
pub async fn resolve_launch_target(
    state: &AppState,
    host: Option<&str>,
    project_id: Option<&str>,
    repo_path: Option<&str>,
    engine: &str,
) -> AppResult<LaunchTarget> {
    use crate::services::hosts;
    let choice = resolve_host_choice(state, host, project_id, engine).await?;
    let (path, label) = match &choice.host {
        None => {
            let path = match (repo_path, &choice.project) {
                (Some(rp), _) => rp.to_string(),
                (None, Some(p)) if projects::is_remote_only(p) => {
                    return Err(AppError::BadRequest(format!("{} has no checkout on this machine; pick a machine", p.name)));
                }
                (None, Some(p)) => p.path.clone(),
                (None, None) => dirs::home_dir().unwrap_or_else(|| std::path::PathBuf::from("/")).to_string_lossy().to_string(),
            };
            (path, None)
        }
        Some(h) => {
            let path = match (repo_path, choice.locations.iter().find(|l| l.host_id == h.id)) {
                // An explicit repo_path with a machine is a path on that machine.
                (Some(rp), _) => rp.to_string(),
                (None, Some(l)) => l.path.clone(),
                (None, None) if choice.project.is_some() => {
                    return Err(AppError::BadRequest(format!("The project is not on {}; scan its projects first", h.name)));
                }
                (None, None) => h.home.clone(),
            };
            (path, Some(h.name.clone()))
        }
    };
    if !hosts::dir_exists(choice.host.as_ref(), &path).await {
        return Err(AppError::BadRequest(match label {
            Some(n) => format!("Working directory does not exist on {n}: {path}"),
            None => format!("Working directory does not exist: {path}"),
        }));
    }
    Ok(LaunchTarget { host: choice.host, repo_path: path, explicit: choice.explicit })
}

/// Every run is a terminal session now; "headless" is still accepted from older clients.
fn parse_mode(mode: Option<&str>) -> AppResult<String> {
    match mode.unwrap_or("interactive") {
        "headless" | "interactive" => Ok("interactive".to_string()),
        other => Err(AppError::BadRequest(format!(
            "Invalid mode '{other}': must be 'headless' or 'interactive'"
        ))),
    }
}

/// Open the run in a terminal: interactive runs start (or re-attach) there, headless runs are
/// resumed from their provider session with `claude --resume` / `agy --conversation`.
pub async fn open_run_terminal(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<RunRecord>> {
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Run not found".to_string()));
    }
    let run = state.runner.open_terminal(&id).await.map_err(|e| {
        let msg = e.to_string();
        if msg.contains("already executing") {
            AppError::Conflict(msg)
        } else if msg.contains("no provider session") {
            AppError::BadRequest(msg)
        } else {
            AppError::BadGateway(msg)
        }
    })?;
    Ok(Json(run))
}

#[derive(Debug, Deserialize)]
pub struct UpdateRunReq {
    pub pinned: Option<bool>,
}

pub async fn get_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<RunRecord>> {
    let row: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;
    Ok(Json(row))
}

pub async fn update_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateRunReq>,
) -> AppResult<Json<RunRecord>> {
    let existing: RunRecord =
        sqlx::query_as("SELECT * FROM runs WHERE id = ? AND mode != 'frontdoor'")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;

    if let Some(pin) = req.pinned {
        let pinned_val: i64 = if pin { 1 } else { 0 };
        if !pin && existing.status == "interactive" {
            // Reset idle timers so unpinning an idle session doesn't get immediately auto-ended.
            sqlx::query(
                "UPDATE runs SET pinned = 0, idle_since = NULL, auto_end_checked_at = NULL WHERE id = ?",
            )
            .bind(&id)
            .execute(&state.pool)
            .await?;
        } else {
            sqlx::query("UPDATE runs SET pinned = ? WHERE id = ?")
                .bind(pinned_val)
                .bind(&id)
                .execute(&state.pool)
                .await?;
        }
    }

    let updated: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(updated))
}

pub async fn get_run_events(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Vec<RunEventRecord>>> {
    let rows: Vec<RunEventRecord> =
        sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
            .bind(&id)
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(rows))
}

/// jev hint for the run's pending question (advisory; empty when none or jev is unavailable).
pub async fn question_hint(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<question_hint::QuestionHint>> {
    let run: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;
    let pq: Option<crate::models::PendingQuestion> =
        run.pending_question_json.as_deref().and_then(|s| serde_json::from_str(s).ok());
    let Some(pq) = pq else {
        return Ok(Json(Default::default()));
    };
    Ok(Json(question_hint::hint_for_run(&state.pool, &run.id, &run.prompt, &pq).await))
}

pub async fn stream_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Run not found".to_string()));
    }

    // Subscribe BEFORE querying DB so events emitted concurrently are never missed.
    let mut rx = state.runner.subscribe(&id);

    let run: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;

    let existing: Vec<RunEventRecord> =
        sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
            .bind(&id)
            .fetch_all(&state.pool)
            .await?;

    let initial_status = run.status.clone();

    let stream = async_stream::stream! {
        let mut last_seq = 0i64;
        for ev in existing {
            last_seq = last_seq.max(ev.seq);
            let payload = serde_json::json!({
                "run_id": id,
                "kind": "event",
                "event": ev,
            });
            yield Ok(Event::default().data(payload.to_string()));
        }

        let status_payload = serde_json::json!({
            "run_id": id,
            "kind": "status",
            "status": initial_status,
        });
        yield Ok(Event::default().data(status_payload.to_string()));

        loop {
            match rx.recv().await {
                Ok(item) => {
                    if let Some(ref ev) = item.event {
                        if ev.seq <= last_seq {
                            continue;
                        }
                        last_seq = ev.seq;
                    }
                    if let Ok(json_str) = serde_json::to_string(&item) {
                        yield Ok(Event::default().data(json_str));
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

pub async fn reply_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ReplyRunReq>,
) -> AppResult<Json<RunRecord>> {
    let mut picks = req.option_indices;
    if let Some(i) = req.option_index {
        if !picks.contains(&i) {
            picks.insert(0, i);
        }
    }
    if req.message.trim().is_empty() && picks.is_empty() {
        return Err(AppError::BadRequest("Reply message cannot be empty".to_string()));
    }
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Run not found".to_string()));
    }
    let updated = state
        .runner
        .reply_run(&id, req.message, picks, req.custom_answer)
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.contains("hc send failed") || msg.contains("hc keys failed") {
                AppError::BadGateway(msg)
            } else {
                AppError::BadRequest(msg)
            }
        })?;
    Ok(Json(updated))
}

pub async fn cancel_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Run not found".to_string()));
    }
    state.runner.cancel_run(&id).await?;
    Ok(Json(serde_json::json!({ "cancelled": true })))
}

/// Continues an existing run from its current midpoint on another engine (or model):
/// builds a prompt containing the original prompt + full conversation history and launches a new run.
pub async fn continue_run_with_engine(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ContinueWithEngineReq>,
) -> AppResult<Json<RunRecord>> {
    let source: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;

    if source.mode == "frontdoor" {
        return Err(AppError::BadRequest(
            "Frontdoor chats cannot be continued as runs".to_string(),
        ));
    }

    let disabled = db::get_settings(&state.pool).await.map(|s| s.disabled_agents).unwrap_or_default();
    crate::services::adapters::require_enabled(&req.engine, &disabled).map_err(AppError::BadRequest)?;
    let (model, effort) = crate::services::engine_models::validate_choice(&state.pool, &req.engine, req.model.as_deref(), req.effort.as_deref())
        .await
        .map_err(AppError::BadRequest)?;
    let permission_mode = req
        .permission_mode
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| source.permission_mode.clone());
    if !crate::models::is_valid_permission_mode(&permission_mode) {
        return Err(AppError::BadRequest(format!(
            "Invalid permission_mode '{permission_mode}': must be 'accept-edits', 'auto', 'plan', or 'bypass'"
        )));
    }

    // The continuation runs where the source ran.
    let source_host = crate::services::hosts::ctx_for(&state.pool, source.host_id.as_deref()).await;
    if let Some(hid) = source.host_id.as_deref() {
        let rec = crate::services::hosts::get_host(&state.pool, hid)
            .await?
            .ok_or_else(|| AppError::BadRequest("The machine of this run is no longer known".to_string()))?;
        crate::services::hosts::launchable(&state.pool, &rec, &req.engine).await.map_err(AppError::BadRequest)?;
    }
    if !crate::services::hosts::dir_exists(source_host.as_ref(), &source.repo_path).await {
        return Err(AppError::BadRequest(format!(
            "Working directory does not exist: {}",
            source.repo_path
        )));
    }

    // Flush the live transcript first so the midpoint snapshot includes the very latest turns.
    if matches!(source.status.as_str(), "interactive" | "handed_off") {
        let _ = state.runner.flush_transcript(&source.id).await;
    }

    // Re-read source after flush so pending_question_json is fresh too.
    let source: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".to_string()))?;

    let events: Vec<RunEventRecord> =
        sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
            .bind(&source.id)
            .fetch_all(&state.pool)
            .await?;

    let mut record = make_run_record(
        source.project_id.clone(),
        source.repo_path.clone(),
        source.skill_id.clone(),
        source.title.clone(),
        String::new(),
        req.engine.clone(),
        permission_mode,
        source.issue_number,
        source.github_repo.clone(),
        None,
        false,
    );
    let prepared = handoff::prepare_handoff(&record.id, &source, &events, req.note.as_deref())
        .map_err(|e| anyhow::anyhow!("Failed to prepare handoff prompt: {e}"))?;
    record.prompt = prepared.prompt;
    record.sent_prompt = prepared.sent_prompt;
    record.model = model;
    record.effort = effort;
    record.pr_number = source.pr_number;
    record.parent_run_id = Some(source.id.clone());
    record.host_id = source.host_id.clone();

    let saved = state.runner.create_and_maybe_start(record, true).await?;

    if req.stop_source.unwrap_or(true) && source.status == "interactive" {
        let label = crate::services::adapters::label(&req.engine);
        let _ = state
            .runner
            .finish_run(&source.id, &format!("Continued with {label} (run {})", saved.id))
            .await;
    }

    Ok(Json(saved))
}

/// jev judges every idle/done interactive session; nothing is ended here.
pub async fn end_done_preview(State(state): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    if !jev::enabled(&state.pool).await {
        return Err(AppError::BadRequest("jev is disabled or not installed".to_string()));
    }
    let items = crate::services::auto_end::preview(&state.pool).await?;
    Ok(Json(serde_json::json!({ "runs": items })))
}

#[derive(Debug, Deserialize)]
pub struct EndDoneReq {
    pub runs: Vec<crate::services::auto_end::EndRequestItem>,
}

/// Ends the confirmed sessions (each re-verified as still idle/done).
pub async fn end_done(
    State(state): State<AppState>,
    Json(req): Json<EndDoneReq>,
) -> AppResult<Json<serde_json::Value>> {
    let results = crate::services::auto_end::end_selected(&state.pool, &state.runner, req.runs).await;
    let ended = results.iter().filter(|r| r.ended).count();
    Ok(Json(serde_json::json!({ "ended": ended, "results": results })))
}

pub async fn dispatch_batch(
    State(state): State<AppState>,
    Json(req): Json<BatchDispatchReq>,
) -> AppResult<Json<serde_json::Value>> {
    let batch_mode = parse_mode(req.mode.as_deref())?;
    if req.issues.is_empty() {
        return Err(AppError::BadRequest("Select at least one issue".to_string()));
    }
    if req.skill_id.trim().is_empty() {
        return Err(AppError::BadRequest("skill_id cannot be empty".to_string()));
    }
    let settings = db::get_settings(&state.pool).await?;
    let engine = req.engine.unwrap_or(settings.default_engine);
    crate::services::adapters::require_enabled(&engine, &settings.disabled_agents).map_err(AppError::BadRequest)?;
    let (model, effort) = crate::services::engine_models::validate_choice(&state.pool, &engine, req.model.as_deref(), req.effort.as_deref())
        .await
        .map_err(AppError::BadRequest)?;
    let permission_mode = req
        .permission_mode
        .unwrap_or(settings.default_permission_mode);
    if !crate::models::is_valid_permission_mode(&permission_mode) {
        return Err(AppError::BadRequest(format!(
            "Invalid permission_mode '{permission_mode}': must be 'accept-edits', 'auto', 'plan', or 'bypass'"
        )));
    }
    let max_parallel = req.max_parallel.unwrap_or(settings.max_parallel).clamp(1, 8);

    // A batch runs on one machine: the named one, else the project's default / only location.
    let batch_host: Option<crate::services::hosts::HostCtx> =
        resolve_host_choice(&state, req.host.as_deref(), req.project_id.as_deref(), &engine).await?.host;

    let proj: Option<ProjectRecord> = if let Some(pid) = req.project_id.as_deref() {
        sqlx::query_as("SELECT * FROM projects WHERE id = ?")
            .bind(pid)
            .fetch_optional(&state.pool)
            .await?
    } else {
        None
    };

    let all_projects: Vec<ProjectRecord> = sqlx::query_as("SELECT * FROM projects")
        .fetch_all(&state.pool)
        .await?;

    // jev readiness gate: refuse title-only issues for implement-issue unless `force`.
    if !req.force && req.skill_id.contains("implement-issue") && jev::enabled(&state.pool).await {
        let checks = req.issues.iter().map(|item| {
            let pool = state.pool.clone();
            async move {
                let issue = github::get_issue(&item.github_repo, item.number).await.ok()?;
                let r = issue_readiness::assess_issue(&pool, &issue).await?;
                issue_readiness::blocks_implement(&r).then(|| (item.github_repo.clone(), item.number))
            }
        });
        let unready: Vec<(String, i64)> = futures::future::join_all(checks).await.into_iter().flatten().collect();
        if !unready.is_empty() {
            return Err(AppError::Conflict(issue_readiness::refusal_message(&unready)));
        }
    }

    let batch_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO dispatch_batches (id, project_id, skill_id, engine, permission_mode, max_parallel, status, created_at, model, effort)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)",
    )
    .bind(&batch_id)
    .bind(&req.project_id)
    .bind(&req.skill_id)
    .bind(&engine)
    .bind(&permission_mode)
    .bind(max_parallel)
    .bind(&now)
    .bind(&model)
    .bind(&effort)
    .execute(&state.pool)
    .await?;

    let skills = state.get_skills();
    let command = skills
        .into_iter()
        .find(|s| s.id == req.skill_id || s.command == req.skill_id)
        .map(|s| s.command)
        .unwrap_or_else(|| format!("/{}", req.skill_id));

    let mut created_runs = Vec::new();
    for issue in req.issues {
        let repo_path = match &batch_host {
            None => resolve_repo_path_for_issue(&issue.github_repo, proj.as_ref(), &all_projects),
            Some(h) => {
                resolve_remote_path_for_issue(&state.pool, &h.id, &issue.github_repo, proj.as_ref(), &all_projects)
                    .await?
                    .ok_or_else(|| AppError::BadRequest(format!("{} is not on {}; scan its projects first", issue.github_repo, h.name)))?
            }
        };

        let prompt = format!("{command} {}", issue.number);
        let title = format!(
            "#{} — {}",
            issue.number,
            issue.title.as_deref().unwrap_or("Issue")
        );

        let rec = make_run_record(
            req.project_id.clone(),
            repo_path,
            Some(req.skill_id.clone()),
            title,
            prompt,
            engine.clone(),
            permission_mode.clone(),
            Some(issue.number),
            Some(issue.github_repo),
            Some(batch_id.clone()),
            true,
        );
        let mut rec = rec;
        rec.host_id = batch_host.as_ref().map(|h| h.id.clone());
        rec.mode = batch_mode.clone();
        rec.model = model.clone();
        rec.effort = effort.clone();
        let saved = state.runner.create_and_maybe_start(rec, false).await?;
        created_runs.push(saved);
    }

    state.runner.queue_notify.notify_one();

    Ok(Json(serde_json::json!({
        "batch_id": batch_id,
        "runs": created_runs,
    })))
}

/// Folder on a machine for an issue's repository: the project on that GitHub repo, else the
/// selected project, each by their location on the machine.
async fn resolve_remote_path_for_issue(
    pool: &sqlx::SqlitePool,
    host_id: &str,
    github_repo: &str,
    selected_project: Option<&ProjectRecord>,
    all_projects: &[ProjectRecord],
) -> AppResult<Option<String>> {
    let wanted = projects::normalize_repo(github_repo);
    let by_repo = all_projects
        .iter()
        .find(|p| wanted.is_some() && p.github_repo.as_deref().and_then(projects::normalize_repo) == wanted);
    for p in by_repo.into_iter().chain(selected_project) {
        if let Some(l) = crate::services::hosts::project_locations(pool, &p.id).await?.into_iter().find(|l| l.host_id == host_id) {
            return Ok(Some(l.path));
        }
    }
    Ok(None)
}

fn resolve_repo_path_for_issue(
    github_repo: &str,
    selected_project: Option<&ProjectRecord>,
    all_projects: &[ProjectRecord],
) -> String {
    if let Some(matched) = all_projects
        .iter()
        .find(|p| p.github_repo.as_deref() == Some(github_repo))
    {
        return matched.path.clone();
    }

    if let Some(proj) = selected_project {
        if let Some(rj) = proj.repos_json.as_deref() {
            for (slug, rel_or_abs) in projects::extract_product_repos(rj) {
                if slug == github_repo {
                    if let Some(p) = rel_or_abs {
                        let candidate = std::path::Path::new(&proj.path).join(&p);
                        if candidate.is_dir() {
                            return candidate.to_string_lossy().to_string();
                        }
                    }
                }
            }
        }
        return proj.path.clone();
    }

    dirs::home_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("/"))
        .to_string_lossy()
        .to_string()
}

pub async fn list_batches(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<DispatchBatchRecord>>> {
    let rows: Vec<DispatchBatchRecord> =
        sqlx::query_as("SELECT * FROM dispatch_batches ORDER BY created_at DESC LIMIT 50")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(rows))
}

pub async fn list_coordinator_runs(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<CoordinatorRunSummary>>> {
    let mut runs = tokio::task::spawn_blocking(coordinator_monitor::list_coordinator_runs)
        .await
        .map_err(|e| anyhow::anyhow!("spawn_blocking error: {e}"))?;
    coordinator_monitor::annotate_sessions(&state.pty, &mut runs).await;
    coordinator_monitor::annotate_needs_you(&state.pool, &mut runs).await;
    Ok(Json(runs))
}

// ---------- coordinator-plus control ----------

/// Resolve `<repo_dir>/<id>` to a run directory under the runs root (no path from the client is trusted).
fn coordinator_run_dir(repo_dir: &str, id: &str) -> AppResult<std::path::PathBuf> {
    let ok = |s: &str| !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if !ok(repo_dir) || !ok(id) {
        return Err(AppError::BadRequest("invalid run id".into()));
    }
    let dir = dirs::home_dir()
        .ok_or_else(|| anyhow::anyhow!("no home directory"))?
        .join(".claude/project-coordinator/runs")
        .join(repo_dir)
        .join(id);
    if !dir.join("config.json").is_file() {
        return Err(AppError::NotFound(format!("coordinator run {repo_dir}/{id}")));
    }
    Ok(dir)
}

#[derive(Debug, Deserialize, Default)]
pub struct ResumeCoordinatorReq {
    /// herdr | rex | iterm | tmux | wezterm | auto. Omitted: the backend saved for the run, else the default.
    pub terminal: Option<String>,
}

#[derive(Debug, Deserialize, Default, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PauseMode {
    /// Stop the loop only: open sessions keep working; nothing new launches, is woken or merged.
    #[default]
    Next,
    /// Stop the loop and interrupt (Esc) every open session; panes stay open.
    All,
}

#[derive(Debug, Deserialize, Default)]
pub struct PauseCoordinatorReq {
    #[serde(default)]
    pub mode: PauseMode,
}

pub async fn pause_coordinator_run(
    Path((repo_dir, id)): Path<(String, String)>,
    body: Option<Json<PauseCoordinatorReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    let mode = body.map(|b| b.0.mode).unwrap_or_default();
    let msg = match mode {
        PauseMode::Next => coordinator_control::stop_loop(&dir).await,
        PauseMode::All => coordinator_control::pause_all(&dir).await,
    }
    .map_err(|e| AppError::Conflict(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true, "message": msg })))
}

pub async fn resume_coordinator_run(
    Path((repo_dir, id)): Path<(String, String)>,
    body: Option<Json<ResumeCoordinatorReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    let req = body.map(|b| b.0).unwrap_or_default();
    // Before the loop starts (and before its saved backend changes): sessions stopped mid-task get "continue".
    // A failure here is reported, never blocks the resume.
    let nudge = match coordinator_control::nudge(&dir).await {
        Ok(m) => m,
        Err(e) => format!("could not tell sessions to continue: {e}"),
    };
    let terminal = match req.terminal.as_deref() {
        Some(t) => coordinator_control::normalize_terminal(Some(t))
            .map_err(|e| AppError::BadRequest(e.to_string()))?,
        None => coordinator_control::read_meta(&dir)
            .terminal
            .or_else(coordinator_control::default_terminal),
    };
    let pid = coordinator_control::start_loop(&dir, terminal.clone())
        .await
        .map_err(|e| AppError::Conflict(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true, "pid": pid, "terminal": terminal, "message": nudge })))
}

fn done(r: anyhow::Result<String>) -> AppResult<Json<serde_json::Value>> {
    let message = r.map_err(|e| AppError::Conflict(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true, "message": message })))
}

/// Change a run's settings mid-run (max, grind, merge, push queue, refine, agents, rules).
pub async fn update_coordinator_settings(
    Path((repo_dir, id)): Path<(String, String)>,
    Json(patch): Json<coordinator_control::SettingsPatch>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    coordinator_control::settings_commands(&patch).map_err(|e| AppError::BadRequest(e.to_string()))?;
    done(coordinator_control::apply_settings(&dir, &patch).await)
}

#[derive(Debug, Deserialize)]
pub struct CoordinatorIssueActionReq {
    /// relaunch | leave | grind-relaunch | refine-relaunch | merge-anyway | merge-retry | merge-gate | merge-leave
    #[serde(alias = "issue_action")]
    pub action: String,
    pub gate: Option<String>,
}

pub async fn coordinator_issue_action(
    Path((repo_dir, id, issue)): Path<(String, String, String)>,
    Json(req): Json<CoordinatorIssueActionReq>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    done(coordinator_control::issue_action(&dir, &issue, &req.action, req.gate.as_deref()).await)
}

#[derive(Debug, Deserialize)]
pub struct CoordinatorAnswerReq {
    pub text: String,
}

pub async fn answer_coordinator_issue(
    Path((repo_dir, id, issue)): Path<(String, String, String)>,
    Json(req): Json<CoordinatorAnswerReq>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    done(coordinator_control::answer(&dir, &issue, &req.text).await)
}

#[derive(Debug, Deserialize)]
pub struct CoordinatorAgentReq {
    pub agent: String,
    /// switch | stop | retry
    pub decision: String,
    /// The agent to continue on (switch).
    pub to: Option<String>,
}

pub async fn resolve_coordinator_agent(
    Path((repo_dir, id)): Path<(String, String)>,
    Json(req): Json<CoordinatorAgentReq>,
) -> AppResult<Json<serde_json::Value>> {
    let dir = coordinator_run_dir(&repo_dir, &id)?;
    done(coordinator_control::agent_resolve(&dir, &req.agent, &req.decision, req.to.as_deref()).await)
}

#[derive(Debug, Deserialize)]
pub struct CreateCoordinatorReq {
    pub project_id: String,
    #[serde(flatten)]
    pub options: coordinator_control::InitOptions,
    /// Start the loop right after init (ignored for a dry run).
    #[serde(default)]
    pub start: bool,
    pub terminal: Option<String>,
    /// Also attach a proxy owner once the coordinator session is up (Herdr only).
    #[serde(default)]
    pub attach_proxy: bool,
    /// Coordinator runs are local-only: any machine but `local` is refused.
    pub host: Option<String>,
}

pub async fn create_coordinator_run(
    State(state): State<AppState>,
    Json(req): Json<CreateCoordinatorReq>,
) -> AppResult<Json<serde_json::Value>> {
    create_coordinator_run_with(state, req, coordinator_proxy::GRANT_TAG_CLICK).await
}

/// `grant_tag` words the proxy grant: the UI click, or an approved MCP call.
pub async fn create_coordinator_run_with(
    state: AppState,
    req: CreateCoordinatorReq,
    grant_tag: &'static str,
) -> AppResult<Json<serde_json::Value>> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&req.project_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("project {}", req.project_id)))?;
    crate::services::hosts::ensure_local_only(req.host.as_deref(), "coordinator").map_err(AppError::BadRequest)?;
    if projects::is_remote_only(&proj) {
        return Err(AppError::BadRequest("coordinator runs are local-only for now".to_string()));
    }
    let launch = std::path::PathBuf::from(&proj.path);
    if !launch.is_dir() {
        return Err(AppError::BadRequest(format!("project folder not found: {}", proj.path)));
    }
    let terminal = match req.terminal.as_deref() {
        Some(t) => coordinator_control::normalize_terminal(Some(t))
            .map_err(|e| AppError::BadRequest(e.to_string()))?,
        None => coordinator_control::default_terminal(),
    };
    coordinator_control::init_args(&req.options).map_err(|e| AppError::BadRequest(e.to_string()))?;
    let outcome = coordinator_control::init_run(&launch, &req.options)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;

    let mut started_pid = None;
    let mut start_error = None;
    let mut session_run_id: Option<String> = None;
    let mut session_error: Option<String> = None;
    let mut proxy_id: Option<String> = None;
    let mut proxy_error: Option<String> = None;
    if req.start && outcome.status == "created" {
        if let Some(run) = outcome.run_path.as_deref() {
            let run_dir = std::path::PathBuf::from(run);
            match coordinator_control::start_loop(&run_dir, terminal.clone()).await {
                Ok(pid) => started_pid = Some(pid),
                Err(e) => start_error = Some(e.to_string()),
            }
            if started_pid.is_some() {
                let want_proxy = req.attach_proxy && terminal.as_deref() == Some("herdr");
                if req.attach_proxy && !want_proxy {
                    proxy_error = Some("The proxy owner needs the Herdr terminal backend".to_string());
                }
                let preset = want_proxy.then(coordinator_proxy::Preset::new);
                match start_coordinator_session(&state, &run_dir, &proj.path, preset.as_ref(), grant_tag).await {
                    Ok(id) => session_run_id = Some(id),
                    Err(e) => session_error = Some(e.to_string()),
                }
                if let (Some(preset), Some(_)) = (preset, session_run_id.as_ref()) {
                    let repo_dir = run_dir.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string());
                    let coord = run_dir.file_name().map(|n| n.to_string_lossy().to_string());
                    if let (Some(repo_dir), Some(coord)) = (repo_dir, coord) {
                        match coordinator_proxy::attach(&state, &repo_dir, &coord, &run_dir, coordinator_proxy::GrantMode::InPrompt(preset)).await {
                            Ok(a) => proxy_id = Some(a.id),
                            Err(e) => proxy_error = Some(e.to_string()),
                        }
                    }
                } else if want_proxy {
                    proxy_error = Some("The proxy owner needs a coordinator session, which did not start".to_string());
                }
            }
        }
    }
    Ok(Json(serde_json::json!({
        "status": outcome.status,
        "output": outcome.output,
        "run_path": outcome.run_path,
        "last_destination": outcome.last_destination,
        "started_pid": started_pid,
        "start_error": start_error,
        "terminal": terminal,
        "coordinator_session_run_id": session_run_id,
        "coordinator_session_error": session_error,
        "proxy_id": proxy_id,
        "proxy_error": proxy_error,
    })))
}

/// Opens the `/coordinator-plus watch <run dir>` session for a run Workbench owns the loop of, and records
/// it in `workbench.json`. With a `preset`, the proxy grant goes into the first prompt.
async fn start_coordinator_session(
    state: &AppState,
    run_dir: &std::path::Path,
    repo_path: &str,
    preset: Option<&coordinator_proxy::Preset>,
    grant_tag: &str,
) -> anyhow::Result<String> {
    let settings = db::get_settings(&state.pool).await?;
    let mut prompt = format!("/coordinator-plus watch {}", run_dir.display());
    if let Some(p) = preset {
        let repo_dir = run_dir.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let coord = run_dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let log = coordinator_proxy::log_path(&coordinator_proxy::data_dir(state), &repo_dir, &coord, &p.proxy_id)
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        prompt.push_str("\n\n");
        prompt.push_str(&coordinator_proxy::grant_in_prompt(grant_tag, p, &log));
    }
    let title = format!(
        "Coordinator {}",
        run_dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
    );
    let mut rec = crate::services::runner::RunManager::helper_run_record(
        "coordinator",
        repo_path.to_string(),
        title,
        prompt,
        settings.default_permission_mode,
    );
    rec.engine = coordinator_control::parent_engine(run_dir);
    let run = state.runner.create_and_maybe_start(rec, true).await?;
    coordinator_control::update_meta(run_dir, |m| {
        m.coordinator_run_id = Some(run.id.clone());
        m.coordinator_pty_id = run.pty_session_id.clone();
    })?;
    Ok(run.id)
}

// ---------- proxy owner ----------

pub async fn get_coordinator_proxy(
    State(state): State<AppState>,
    Path((repo_dir, id)): Path<(String, String)>,
) -> AppResult<Json<coordinator_proxy::ProxyView>> {
    let dir = coordinator_proxy::resolve_run_dir(&coordinator_proxy::runs_root(), &repo_dir, &id)?;
    Ok(Json(coordinator_proxy::view(&state, &repo_dir, &id, &dir).await?))
}

pub async fn attach_coordinator_proxy(
    State(state): State<AppState>,
    Path((repo_dir, id)): Path<(String, String)>,
) -> AppResult<Json<coordinator_proxy::ProxyAttachment>> {
    attach_proxy_with(&state, &repo_dir, &id, coordinator_proxy::GRANT_TAG_CLICK).await
}

pub async fn attach_proxy_with(
    state: &AppState,
    repo_dir: &str,
    id: &str,
    tag: &'static str,
) -> AppResult<Json<coordinator_proxy::ProxyAttachment>> {
    let dir = coordinator_proxy::resolve_run_dir(&coordinator_proxy::runs_root(), repo_dir, id)?;
    Ok(Json(coordinator_proxy::attach(state, repo_dir, id, &dir, coordinator_proxy::GrantMode::Send(tag)).await?))
}

pub async fn detach_coordinator_proxy(
    State(state): State<AppState>,
    Path((repo_dir, id)): Path<(String, String)>,
) -> AppResult<Json<serde_json::Value>> {
    coordinator_proxy::resolve_run_dir(&coordinator_proxy::runs_root(), &repo_dir, &id)?;
    let (_, message) = coordinator_proxy::detach_active(&state, &repo_dir, &id, "user").await?;
    Ok(Json(serde_json::json!({ "ok": true, "message": message })))
}

pub async fn delete_coordinator_proxy(
    State(state): State<AppState>,
    Path(proxy_id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    coordinator_proxy::delete(&state, &proxy_id).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Proxy owner of any run; a coordinator's own session shows its coordinator proxy.
pub async fn get_run_proxy(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<run_proxy::RunProxyView>> {
    Ok(Json(run_proxy::view(&state, &id).await?))
}

pub async fn attach_run_proxy(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<coordinator_proxy::ProxyAttachment>> {
    Ok(Json(run_proxy::attach(&state, &id).await?))
}

pub async fn detach_run_proxy(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    run_proxy::detach_run(&state, &id).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_run_proxy(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    run_proxy::delete(&state, &id).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn coordinator_defaults() -> AppResult<Json<serde_json::Value>> {
    let installed = coordinator_control::script_path().is_file();
    Ok(Json(serde_json::json!({
        "installed": installed,
        "default_terminal": tokio::task::spawn_blocking(coordinator_control::default_terminal)
            .await
            .unwrap_or(None),
        "engines": tokio::task::spawn_blocking(coordinator_control::supported_engines)
            .await
            .unwrap_or_default(),
    })))
}
