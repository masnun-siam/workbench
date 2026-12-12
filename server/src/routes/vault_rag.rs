use axum::{extract::{Query, State}, Json};
use serde_json::{json, Value};

use crate::{
    error::AppResult,
    services::vault_rag::{self, SearchParams, SearchResponse, Status},
    state::AppState,
};

pub async fn search(State(state): State<AppState>, Query(p): Query<SearchParams>) -> AppResult<Json<SearchResponse>> {
    Ok(Json(vault_rag::search(&state, p).await?))
}

pub async fn status(State(state): State<AppState>) -> AppResult<Json<Status>> {
    Ok(Json(vault_rag::status(&state).await?))
}

pub async fn reindex(State(state): State<AppState>) -> AppResult<Json<Value>> {
    vault_rag::request_reindex(&state);
    Ok(Json(json!({ "ok": true })))
}
