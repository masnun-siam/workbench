//! The Git panel: overview, diffs and everyday operations on one repo of a project.

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;

use crate::{
    error::{AppError, AppResult},
    models::ProjectRecord,
    routes::maintenance::busy_paths,
    services::{
        git_ops::{self, DiffQuery, DiffResult, GitOpReq, GitOpResult, GitOverview},
        project_summary,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct RepoQuery {
    pub repo_path: Option<String>,
}

async fn repo_for(state: &AppState, id: &str, requested: Option<&str>) -> AppResult<std::path::PathBuf> {
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    crate::services::projects::ensure_local(&proj).map_err(AppError::BadRequest)?;
    project_summary::validate_repo_path(&proj, requested).map_err(|e| AppError::BadRequest(e.to_string()))
}

async fn mark_busy(state: &AppState, ov: &mut GitOverview) {
    ov.busy = busy_paths(state).await.contains(&ov.repo_path);
}

pub async fn overview(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<RepoQuery>,
) -> AppResult<Json<GitOverview>> {
    let repo = repo_for(&state, &id, q.repo_path.as_deref()).await?;
    let mut ov = git_ops::overview(&repo).await.map_err(|e| AppError::BadRequest(e.to_string()))?;
    mark_busy(&state, &mut ov).await;
    Ok(Json(ov))
}

pub async fn diff(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<DiffQuery>,
) -> AppResult<Json<DiffResult>> {
    let repo = repo_for(&state, &id, q.repo_path.as_deref()).await?;
    let d = git_ops::diff(&repo, &q).await.map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(d))
}

pub async fn op(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<GitOpReq>,
) -> AppResult<Json<GitOpResult>> {
    let repo = repo_for(&state, &id, req.repo_path.as_deref()).await?;
    let mut res = git_ops::run_op(&repo, &req).await.map_err(|e| AppError::BadRequest(e.to_string()))?;
    tracing::info!(op = %res.op, ok = res.ok, repo = %repo.display(), "git panel op");
    if let Some(ov) = res.overview.as_mut() {
        mark_busy(&state, ov).await;
    }
    Ok(Json(res))
}
