use std::path::PathBuf;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    models::ProjectRecord,
    services::make::{self, MakeTarget, WORKBENCH_SOURCE},
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct MakeSource {
    pub id: String,
    pub name: String,
    pub dir: String,
    pub is_workbench: bool,
}

fn state_dir(state: &AppState) -> PathBuf {
    make::state_dir_for(&state.config.db_path)
}

async fn resolve_source(state: &AppState, id: &str) -> AppResult<MakeSource> {
    if id == WORKBENCH_SOURCE {
        let dir = make::workbench_dir(state.config.static_dir.as_deref()).ok_or_else(|| {
            AppError::NotFound("Workbench repo not found (start the daemon with --static-dir <repo>/web/dist)".into())
        })?;
        return Ok(MakeSource {
            id: WORKBENCH_SOURCE.into(),
            name: "Workbench".into(),
            dir: dir.display().to_string(),
            is_workbench: true,
        });
    }
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".into()))?;
    crate::services::projects::ensure_local(&proj).map_err(AppError::BadRequest)?;
    Ok(MakeSource { id: proj.id, name: proj.name, dir: proj.path, is_workbench: false })
}

/// Workbench itself plus every registered project that has a Makefile.
pub async fn list_sources(State(state): State<AppState>) -> AppResult<Json<Vec<MakeSource>>> {
    let mut out = Vec::new();
    if let Ok(wb) = resolve_source(&state, WORKBENCH_SOURCE).await {
        out.push(wb);
    }
    let projects: Vec<ProjectRecord> =
        sqlx::query_as("SELECT * FROM projects ORDER BY pinned DESC, name COLLATE NOCASE")
            .fetch_all(&state.pool)
            .await?;
    let wb_dir = out.first().map(|s| s.dir.clone());
    for p in projects {
        if Some(&p.path) == wb_dir.as_ref() || crate::services::projects::is_remote_only(&p) {
            continue;
        }
        if make::makefile_in(std::path::Path::new(&p.path)).is_some() {
            out.push(MakeSource { id: p.id, name: p.name, dir: p.path, is_workbench: false });
        }
    }
    Ok(Json(out))
}

pub async fn list_targets(
    State(state): State<AppState>,
    Path(source): Path<String>,
) -> AppResult<Json<Vec<MakeTarget>>> {
    let src = resolve_source(&state, &source).await?;
    Ok(Json(make::read_targets(std::path::Path::new(&src.dir))?))
}

#[derive(Debug, Deserialize)]
pub struct RunReq {
    pub source: String,
    pub target: String,
}

pub async fn run_target(State(state): State<AppState>, Json(req): Json<RunReq>) -> AppResult<Json<Value>> {
    let src = resolve_source(&state, &req.source).await?;
    let dir = std::path::Path::new(&src.dir);
    // Only targets the Makefile declares: the UI can't pass flags or arbitrary goals.
    let targets = make::read_targets(dir)?;
    if !targets.iter().any(|t| t.name == req.target) {
        return Err(AppError::BadRequest(format!("'{}' is not a target of {}", req.target, src.name)));
    }
    let job = make::start_job(&state_dir(&state), &src.id, &src.name, dir, &req.target).await?;
    Ok(Json(json!(job)))
}

#[derive(Debug, Deserialize)]
pub struct JobsQuery {
    pub limit: Option<usize>,
}

pub async fn list_jobs(State(state): State<AppState>, Query(q): Query<JobsQuery>) -> AppResult<Json<Value>> {
    Ok(Json(json!(make::list_jobs(&state_dir(&state), q.limit.unwrap_or(20).min(50)))))
}

pub async fn get_job(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let job = make::load_job(&state_dir(&state), &id, true, state.config.bearer_token.as_deref())?
        .ok_or_else(|| AppError::NotFound("Job not found".into()))?;
    Ok(Json(json!(job)))
}

pub async fn cancel_job(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let cancelled = make::cancel_job(&state_dir(&state), &id).map_err(|e| AppError::NotFound(e.to_string()))?;
    Ok(Json(json!({ "cancelled": cancelled })))
}

/// What a diagnosis is asked about: the target and the (masked) log of a
/// failed job. `None` when the job did not fail.
pub fn diagnosis_input(state: &AppState, id: &str) -> AppResult<Option<(String, String)>> {
    let job = make::load_job(&state_dir(state), id, true, state.config.bearer_token.as_deref())?
        .ok_or_else(|| AppError::NotFound("Job not found".into()))?;
    if job.status != "failed" {
        return Ok(None);
    }
    Ok(Some((job.meta.target, job.output.unwrap_or_default())))
}

/// jev diagnosis of a failed job: kind + suggested action. `diagnosis: null` when jev is off/unsure.
pub async fn job_diagnosis(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let Some((target, log)) = diagnosis_input(&state, &id)? else {
        return Ok(Json(json!({ "diagnosis": null })));
    };
    let d = make::diagnose(&state.pool, &target, &log).await;
    Ok(Json(json!({ "diagnosis": d })))
}
