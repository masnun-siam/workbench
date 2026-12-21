//! Project transfer (copy / move to another machine). See docs/multi-host.md.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    models::ProjectRecord,
    services::transfer,
    state::AppState,
};

async fn project(state: &AppState, id: &str) -> AppResult<ProjectRecord> {
    sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))
}

async fn key(state: &AppState, k: &str) -> AppResult<Option<String>> {
    transfer::host_key(&state.pool, k).await.map_err(AppError::BadRequest)
}

#[derive(Debug, Deserialize)]
pub struct PreviewQuery {
    pub from: String,
    pub to: String,
    pub dest_path: Option<String>,
}

/// `GET /api/projects/{id}/transfer-preview?from=&to=[&dest_path=]`.
pub async fn preview(State(state): State<AppState>, Path(id): Path<String>, Query(q): Query<PreviewQuery>) -> AppResult<Json<Value>> {
    let p = project(&state, &id).await?;
    let from = key(&state, &q.from).await?;
    let to = key(&state, &q.to).await?;
    let plan = transfer::plan(&state.pool, &p, from.as_deref(), to.as_deref(), q.dest_path.as_deref()).await;
    let i = &plan.info;
    let has_remote = i.remote_url.as_deref().and_then(transfer::usable_remote_url).is_some();
    Ok(Json(json!({
        "from": transfer::key_or_local(&plan.from),
        "to": transfer::key_or_local(&plan.to),
        "source_path": plan.source_path,
        "dest_path": plan.dest_path,
        "has_remote": has_remote,
        "remote_url": i.remote_url,
        "branch": i.branch,
        "head": i.head,
        "dirty_files": i.dirty_files,
        "untracked_files": i.untracked_files,
        "unpushed_commits": i.unpushed_commits,
        "active_runs": plan.active_runs,
        "blockers": plan.blockers,
        "move_blocker": plan.move_blocker,
    })))
}

#[derive(Debug, Deserialize)]
pub struct StartReq {
    pub from: String,
    pub to: String,
    pub dest_path: Option<String>,
    pub mode: String,
}

/// `POST /api/projects/{id}/transfers` -> 202 with the queued transfer.
pub async fn start(State(state): State<AppState>, Path(id): Path<String>, Json(req): Json<StartReq>) -> AppResult<(StatusCode, Json<Value>)> {
    let p = project(&state, &id).await?;
    let from = key(&state, &req.from).await?;
    let to = key(&state, &req.to).await?;
    let rec = transfer::start(&state.pool, &p, from.as_deref(), to.as_deref(), req.dest_path.as_deref(), &req.mode)
        .await
        .map_err(AppError::BadRequest)?;
    Ok((StatusCode::ACCEPTED, Json(transfer::transfer_json(&rec))))
}

/// `GET /api/projects/{id}/transfers`, latest first.
pub async fn list(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Vec<Value>>> {
    project(&state, &id).await?;
    let rows = transfer::list_transfers(&state.pool, &id).await?;
    Ok(Json(rows.iter().map(transfer::transfer_json).collect()))
}

/// `GET /api/transfers/{id}`.
pub async fn get(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let t = transfer::get_transfer(&state.pool, &id).await?.ok_or_else(|| AppError::NotFound("Transfer not found".to_string()))?;
    Ok(Json(transfer::transfer_json(&t)))
}

/// `POST /api/transfers/{id}/delete-source`: only after a verified move whose original is deletable.
pub async fn delete_source(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    transfer::get_transfer(&state.pool, &id).await?.ok_or_else(|| AppError::NotFound("Transfer not found".to_string()))?;
    let t = transfer::delete_source(&state.pool, &id).await.map_err(AppError::Conflict)?;
    Ok(Json(transfer::transfer_json(&t)))
}
