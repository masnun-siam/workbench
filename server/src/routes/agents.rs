//! Agent adapters (`GET /api/agents`) and the OpenAI-compatible endpoints opencode runs against.
//! An endpoint's API key is write-only: responses only say whether one is set.

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    services::{
        adapters::{self, AgentInfo},
        agent_endpoints::{self, EndpointView},
        engine_models,
        agent_health::{self, AgentHealthReport},
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct AgentHealthQuery {
    pub engine: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListAgentsQuery {
    /// Include disabled agents (Settings > Agents toggle list).
    pub all: Option<String>,
}

pub async fn list_agents(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<ListAgentsQuery>,
) -> AppResult<Json<Vec<AgentInfo>>> {
    if matches!(q.all.as_deref(), Some("1") | Some("true")) {
        return Ok(Json(adapters::infos(&[])));
    }
    let settings = crate::db::get_settings(&state.pool).await?;
    Ok(Json(adapters::infos(&settings.disabled_agents)))
}

#[derive(Debug, Deserialize)]
pub struct EngineModelsQuery {
    /// `1`/`true`: bypass the in-memory cache (agy).
    pub refresh: Option<String>,
}

/// `GET /api/engines/{engine}/models`: what the Model picker offers for an engine. A list that
/// cannot be fetched is an empty `models` with `error` set, not an HTTP error.
pub async fn list_engine_models(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    axum::extract::Query(q): axum::extract::Query<EngineModelsQuery>,
) -> AppResult<Json<engine_models::ModelList>> {
    let refresh = q.refresh.as_deref().is_some_and(|v| matches!(v, "1" | "true"));
    Ok(Json(engine_models::list(&state.pool, &engine, refresh).await.map_err(AppError::BadRequest)?))
}

pub async fn agent_health(
    State(state): State<AppState>,
    Query(q): Query<AgentHealthQuery>,
) -> AppResult<Json<AgentHealthReport>> {
    let report = agent_health::check_all(
        &state.pool,
        &state.config,
        q.engine.as_deref(),
        q.model.as_deref(),
    )
    .await
    .map_err(AppError::Internal)?;
    Ok(Json(report))
}

pub async fn list_endpoints(State(state): State<AppState>) -> AppResult<Json<Vec<EndpointView>>> {
    Ok(Json(agent_endpoints::list(&state.pool, &state.config.agent_endpoint_api_keys()).await?))
}

#[derive(Debug, Deserialize)]
pub struct CreateEndpointReq {
    pub name: String,
    /// Optional id; defaults to a slug of the name.
    pub id: Option<String>,
    pub base_url: String,
    #[serde(default)]
    pub models: Vec<String>,
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateEndpointReq {
    pub name: Option<String>,
    pub base_url: Option<String>,
    pub models: Option<Vec<String>>,
    /// Absent: keep the stored key. Empty string: remove it.
    pub api_key: Option<String>,
}

fn check_url(url: &str) -> AppResult<String> {
    let u = url.trim().trim_end_matches('/').to_string();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err(AppError::BadRequest("base_url must start with http:// or https://".to_string()));
    }
    Ok(u)
}

async fn view(state: &AppState, id: &str) -> AppResult<EndpointView> {
    agent_endpoints::list(&state.pool, &state.config.agent_endpoint_api_keys())
        .await?
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| AppError::NotFound("Endpoint not found".to_string()))
}

pub async fn create_endpoint(
    State(state): State<AppState>,
    Json(req): Json<CreateEndpointReq>,
) -> AppResult<Json<EndpointView>> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("Name cannot be empty".to_string()));
    }
    let id = req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(|| agent_endpoints::slugify(&name));
    if !agent_endpoints::valid_id(&id) {
        return Err(AppError::BadRequest(
            "Endpoint id must be lower-case letters, digits and dashes (max 40)".to_string(),
        ));
    }
    let base_url = check_url(&req.base_url)?;
    let models = agent_endpoints::normalize_models(req.models);
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM agent_endpoints WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;
    if exists.is_some() {
        return Err(AppError::Conflict(format!("Endpoint '{id}' already exists")));
    }
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO agent_endpoints (id, name, base_url, models_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&base_url)
    .bind(serde_json::to_string(&models).unwrap_or_else(|_| "[]".to_string()))
    .bind(&now)
    .bind(&now)
    .execute(&state.pool)
    .await?;
    if let Some(key) = req.api_key.as_deref() {
        state.config.write_agent_endpoint_api_key(&id, Some(key)).map_err(AppError::Internal)?;
    }
    Ok(Json(view(&state, &id).await?))
}

pub async fn update_endpoint(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateEndpointReq>,
) -> AppResult<Json<EndpointView>> {
    let current = view(&state, &id).await?;
    let name = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or(current.name);
    let base_url = match req.base_url.as_deref() {
        Some(u) => check_url(u)?,
        None => current.base_url,
    };
    let models = req.models.map(agent_endpoints::normalize_models).unwrap_or(current.models);
    sqlx::query("UPDATE agent_endpoints SET name = ?, base_url = ?, models_json = ?, updated_at = ? WHERE id = ?")
        .bind(&name)
        .bind(&base_url)
        .bind(serde_json::to_string(&models).unwrap_or_else(|_| "[]".to_string()))
        .bind(Utc::now().to_rfc3339())
        .bind(&id)
        .execute(&state.pool)
        .await?;
    if let Some(key) = req.api_key.as_deref() {
        state.config.write_agent_endpoint_api_key(&id, Some(key)).map_err(AppError::Internal)?;
    }
    agent_endpoints::clear_dangling_default(&state.pool).await?;
    Ok(Json(view(&state, &id).await?))
}

pub async fn delete_endpoint(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM agent_endpoints WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Endpoint not found".to_string()));
    }
    state.config.write_agent_endpoint_api_key(&id, None).map_err(AppError::Internal)?;
    agent_endpoints::clear_dangling_default(&state.pool).await?;
    Ok(Json(json!({ "deleted": true })))
}
