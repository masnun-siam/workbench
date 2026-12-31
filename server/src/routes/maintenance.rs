//! Project maintenance: branch sync, staging back-merge and closing completed epics.

use std::collections::HashSet;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::Utc;
use serde::Deserialize;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{ProjectRecord, RunRecord},
    services::{
        git_maintenance::{
            self, BackmergeReq, BackmergeResult, BranchSyncReq, BranchSyncResult, CloseEpicsReq,
            EpicCloseRun, MaintenancePreview,
        },
        github,
        project_summary,
        runner::make_run_record,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct PreviewQuery {
    pub repo_path: Option<String>,
}

async fn load_project(state: &AppState, id: &str) -> AppResult<ProjectRecord> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    crate::services::projects::ensure_local(&proj).map_err(AppError::BadRequest)?;
    Ok(proj)
}

/// Paths an agent run or a terminal is working in right now: never sync under them.
pub(crate) async fn busy_paths(state: &AppState) -> HashSet<String> {
    let mut out = HashSet::new();
    let runs: Vec<RunRecord> = sqlx::query_as(
        "SELECT * FROM runs WHERE status IN ('running', 'queued', 'waiting_input', 'interactive')",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    for r in runs {
        out.insert(r.repo_path);
    }
    for p in state.pty.list_sessions().await {
        out.insert(p.cwd);
    }
    out
}

async fn run_defaults(
    state: &AppState,
    engine: Option<String>,
    permission_mode: Option<String>,
) -> AppResult<(String, String)> {
    let settings = db::get_settings(&state.pool).await?;
    let engine = engine.unwrap_or(settings.default_engine);
    crate::services::adapters::require_enabled(&engine, &settings.disabled_agents).map_err(AppError::BadRequest)?;
    let mode = permission_mode.unwrap_or(settings.default_permission_mode);
    if !crate::models::is_valid_permission_mode(&mode) {
        return Err(AppError::BadRequest(format!("Invalid permission_mode '{mode}'")));
    }
    Ok((engine, mode))
}

pub async fn preview(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<PreviewQuery>,
) -> AppResult<Json<MaintenancePreview>> {
    let proj = load_project(&state, &id).await?;
    if let Some(rp) = q.repo_path.as_deref().filter(|s| !s.trim().is_empty()) {
        project_summary::validate_repo_path(&proj, Some(rp))
            .map_err(|e| AppError::BadRequest(e.to_string()))?;
    }
    let busy = busy_paths(&state).await;
    Ok(Json(
        git_maintenance::preview(&proj, q.repo_path.as_deref().filter(|s| !s.trim().is_empty()), &busy).await,
    ))
}

pub async fn sync_branches(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<BranchSyncReq>,
) -> AppResult<Json<BranchSyncResult>> {
    let proj = load_project(&state, &id).await?;
    if req.targets.is_empty() {
        return Err(AppError::BadRequest("No branches selected".to_string()));
    }
    let (engine, mode) = run_defaults(&state, req.engine.clone(), req.permission_mode.clone()).await?;
    let busy = busy_paths(&state).await;
    let (mut outcomes, jobs) =
        git_maintenance::sync_branches(&proj, &req.targets, req.push, &busy).await;

    // One queued agent run per conflicted branch, in that branch's worktree.
    for job in jobs {
        let mut record = make_run_record(
            Some(proj.id.clone()),
            job.worktree_path.clone(),
            None,
            format!("Resolve sync conflict: {} {} ← {}", job.repo_name, job.branch, job.base_ref),
            git_maintenance::conflict_prompt(&job),
            engine.clone(),
            mode.clone(),
            None,
            job.github_repo.clone(),
            None,
            true,
        );
        record.pr_number = job.pr_number;
        let run_id = match state.runner.create_and_maybe_start(record, false).await {
            Ok(run) => Some(run.id),
            Err(e) => {
                tracing::warn!("could not queue conflict run for {}: {e}", job.branch);
                None
            }
        };
        if let Some(o) = outcomes
            .iter_mut()
            .find(|o| o.repo_path == job.repo_path && o.branch == job.branch)
        {
            o.run_id = run_id;
        }
    }

    for o in outcomes.iter().filter(|o| o.remember) {
        git_maintenance::record_outcome(o.clone());
    }
    Ok(Json(BranchSyncResult { outcomes }))
}

pub async fn backmerge(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<BackmergeReq>,
) -> AppResult<Json<BackmergeResult>> {
    let proj = load_project(&state, &id).await?;
    let path = project_summary::validate_repo_path(&proj, Some(&req.repo_path))
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let path_s = path.to_string_lossy().to_string();
    let repo = project_summary::resolve_project_repos(&proj)
        .into_iter()
        .find(|r| r.path == path_s)
        .ok_or_else(|| AppError::BadRequest("Repository is not part of this project".to_string()))?;
    let res = git_maintenance::open_backmerge_pr(&repo)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(res))
}

pub async fn close_epics(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CloseEpicsReq>,
) -> AppResult<Json<RunRecord>> {
    let proj = load_project(&state, &id).await?;
    if req.epics.is_empty() {
        return Err(AppError::BadRequest("No epics selected".to_string()));
    }
    let repos = project_summary::resolve_project_repos(&proj);
    let allowed: HashSet<String> = repos
        .iter()
        .filter_map(|r| r.github_repo.as_ref().map(|s| s.to_ascii_lowercase()))
        .collect();

    // Re-check each epic against GitHub: only completed ones go to the agent.
    let mut slugs: Vec<String> = Vec::new();
    for e in &req.epics {
        let s = e.github_repo.to_ascii_lowercase();
        if !allowed.contains(&s) {
            return Err(AppError::BadRequest(format!(
                "{} is not part of this project",
                e.github_repo
            )));
        }
        if !slugs.contains(&s) {
            slugs.push(s);
        }
    }
    let mut epics = Vec::new();
    for slug in slugs {
        let open = github::list_open_epics(&slug)
            .await
            .map_err(|e| AppError::BadGateway(e.to_string()))?;
        for e in open {
            if req
                .epics
                .iter()
                .any(|t| t.github_repo.eq_ignore_ascii_case(&e.github_repo) && t.number == e.number)
            {
                if !git_maintenance::is_completed_epic(&e) {
                    return Err(AppError::BadRequest(format!(
                        "{}#{} still has {} open sub-issue(s)",
                        e.github_repo, e.number, e.open_children
                    )));
                }
                epics.push(e);
            }
        }
    }
    if epics.is_empty() {
        return Err(AppError::BadRequest(
            "None of the selected epics are open any more".to_string(),
        ));
    }

    let (engine, mode) = run_defaults(&state, req.engine, req.permission_mode).await?;
    let title = if epics.len() == 1 {
        format!("Close epic #{}", epics[0].number)
    } else {
        format!("Close {} completed epics", epics.len())
    };
    let gh_repo = (epics.iter().all(|e| e.github_repo == epics[0].github_repo))
        .then(|| epics[0].github_repo.clone());
    let record = make_run_record(
        Some(proj.id.clone()),
        project_summary::validate_repo_path(&proj, None)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| proj.path.clone()),
        None,
        title,
        git_maintenance::close_epics_prompt(&epics),
        engine,
        mode,
        None,
        gh_repo,
        None,
        false,
    );
    let run = state.runner.create_and_maybe_start(record, true).await?;
    let now = Utc::now().to_rfc3339();
    for e in &epics {
        git_maintenance::record_epic_run(EpicCloseRun {
            github_repo: e.github_repo.clone(),
            number: e.number,
            run_id: run.id.clone(),
            at: now.clone(),
        });
    }
    Ok(Json(run))
}
