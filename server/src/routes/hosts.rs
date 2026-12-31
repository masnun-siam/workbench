//! Machines (hc machines) Workbench can run agents on. See docs/multi-host.md.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::{
    db,
    error::{AppError, AppResult},
    models::HostRecord,
    services::hosts::{self, HostEntry},
    state::AppState,
};

/// `GET /api/hosts`: the hub first (`id: "local"`), then every known machine with its live state.
pub async fn list_hosts(State(state): State<AppState>) -> AppResult<Json<Vec<Value>>> {
    let settings = db::get_settings(&state.pool).await?;
    let mut out = vec![hosts::local_json(&settings)];
    out.extend(hosts::sync_machines(&state.pool).await?.iter().map(hosts::host_json));
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct UpdateHostReq {
    pub enabled: Option<bool>,
    /// Absolute paths on the machine that are scanned for projects.
    pub workspace_roots: Option<Vec<String>>,
    pub max_parallel: Option<i64>,
    /// Engine preselected for this machine; empty string clears it.
    pub default_engine: Option<String>,
}

async fn entry(state: &AppState, key: &str) -> AppResult<HostEntry> {
    let rec = hosts::find_host(&state.pool, key)
        .await
        .map_err(AppError::NotFound)?
        .ok_or_else(|| AppError::BadRequest("This machine is the hub itself; it has no machine settings".to_string()))?;
    let state_now = hosts::sync_machines(&state.pool)
        .await?
        .into_iter()
        .find(|e| e.record.id == rec.id)
        .map(|e| e.state)
        .unwrap_or_else(|| "unknown".to_string());
    Ok(HostEntry { record: hosts::get_host(&state.pool, &rec.id).await?.unwrap_or(rec), state: state_now })
}

/// `PATCH /api/hosts/{id}` (id or hc name): enabled, workspace_roots, max_parallel, default_engine.
pub async fn update_host(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Json(req): Json<UpdateHostReq>,
) -> AppResult<Json<Value>> {
    let rec = hosts::find_host(&state.pool, &key)
        .await
        .map_err(AppError::NotFound)?
        .ok_or_else(|| AppError::BadRequest("This machine is the hub itself; it has no machine settings".to_string()))?;
    if let Some(roots) = &req.workspace_roots {
        if let Some(bad) = roots.iter().find(|r| !r.trim().starts_with('/')) {
            return Err(AppError::BadRequest(format!("Workspace roots must be absolute paths on the machine: '{bad}'")));
        }
    }
    if let Some(n) = req.max_parallel {
        if !(1..=32).contains(&n) {
            return Err(AppError::BadRequest("max_parallel must be between 1 and 32".to_string()));
        }
    }
    let default_engine = match req.default_engine.as_deref().map(str::trim) {
        None => rec.default_engine.clone(),
        Some("") => None,
        Some(e) => {
            crate::services::adapters::require(e).map_err(AppError::BadRequest)?;
            if crate::services::adapters::profiles::profile_of(e).is_some() {
                return Err(AppError::BadRequest("cc-profile accounts run on this machine only".to_string()));
            }
            Some(e.to_string())
        }
    };
    let roots_json = match &req.workspace_roots {
        Some(r) => {
            let clean: Vec<String> = r
                .iter()
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            serde_json::to_string(&clean).map_err(|e| AppError::Internal(e.into()))?
        }
        None => rec.workspace_roots_json.clone(),
    };
    sqlx::query("UPDATE hosts SET enabled = ?, workspace_roots_json = ?, max_parallel = ?, default_engine = ? WHERE id = ?")
        .bind(req.enabled.map(i64::from).unwrap_or(rec.enabled))
        .bind(roots_json)
        .bind(req.max_parallel.unwrap_or(rec.max_parallel))
        .bind(default_engine)
        .bind(&rec.id)
        .execute(&state.pool)
        .await?;
    Ok(Json(hosts::host_json(&entry(&state, &rec.id).await?)))
}

/// `POST /api/hosts/{id}/health`: re-probes the machine and returns its health.
pub async fn check_host_health(State(state): State<AppState>, Path(key): Path<String>) -> AppResult<Json<Value>> {
    let e = entry(&state, &key).await?;
    let health = hosts::refresh_health(&state.pool, &e.record, &e.state).await;
    Ok(Json(json!(health)))
}

/// `POST /api/hosts/{id}/scan`: scans the machine's workspace roots for projects; returns counts
/// `{roots, found, matched, created, removed}`.
pub async fn scan_host(State(state): State<AppState>, Path(key): Path<String>) -> AppResult<Json<Value>> {
    let e = entry(&state, &key).await?;
    if e.state != "connected" {
        return Err(AppError::Conflict(format!("{} is not connected", e.record.name)));
    }
    let summary = scan_connected(&state.pool, &e.record).await.map_err(|err| AppError::BadGateway(err.to_string()))?;
    Ok(Json(json!(summary)))
}

/// Health (for `home`) when unknown, then the scan.
async fn scan_connected(pool: &SqlitePool, rec: &HostRecord) -> anyhow::Result<hosts::ScanSummary> {
    let mut rec = rec.clone();
    if rec.home.as_deref().is_none_or(str::is_empty) {
        hosts::refresh_health(pool, &rec, "connected").await;
        rec = hosts::get_host(pool, &rec.id).await?.unwrap_or(rec);
    }
    hosts::scan_host(pool, &rec).await
}

/// Scans every enabled, connected machine (the Projects page Scan button); failures are logged.
pub async fn scan_all_hosts(pool: &SqlitePool) {
    let Ok(entries) = hosts::sync_machines(pool).await else { return };
    let scans = entries
        .into_iter()
        .filter(|e| e.state == "connected" && e.record.enabled != 0)
        .map(|e| async move {
            if let Err(err) = scan_connected(pool, &e.record).await {
                tracing::warn!(host = %e.record.name, error = ?err, "machine scan failed");
            }
        });
    futures::future::join_all(scans).await;
}
