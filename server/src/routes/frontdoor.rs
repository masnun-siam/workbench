use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::AppResult,
    mcp::{confirm, pipeline},
    models::RunRecord,
    services::frontdoor,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ChatReq {
    pub message: String,
    pub model: Option<String>,
    pub context: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct ListChatsQuery {
    pub limit: Option<i64>,
}

pub async fn create_chat(State(state): State<AppState>, Json(req): Json<ChatReq>) -> AppResult<Json<Value>> {
    let chat = frontdoor::create_chat(&state, &req.message, req.model.as_deref(), req.context).await?;
    Ok(Json(json!({ "chat": chat })))
}

pub async fn send_message(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ChatReq>,
) -> AppResult<(StatusCode, Json<Value>)> {
    frontdoor::start_turn(&state, &id, &req.message, req.model.as_deref(), req.context).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "ok": true }))))
}

pub async fn list_chats(State(state): State<AppState>, Query(q): Query<ListChatsQuery>) -> AppResult<Json<Vec<RunRecord>>> {
    Ok(Json(frontdoor::list_chats(&state, q.limit.unwrap_or(50)).await?))
}

pub async fn cancel_chat(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    frontdoor::cancel_chat(&state, &id).await?;
    Ok(Json(json!({ "cancelled": true })))
}

pub async fn delete_chat(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    frontdoor::delete_chat(&state, &id).await?;
    Ok(Json(json!({ "deleted": true })))
}

#[derive(Debug, Deserialize)]
pub struct ConfirmationsQuery {
    pub chat_id: Option<String>,
    pub status: Option<String>,
}

pub async fn list_confirmations(State(state): State<AppState>, Query(q): Query<ConfirmationsQuery>) -> AppResult<Json<Vec<confirm::Confirmation>>> {
    let rows = confirm::list(
        &state.pool,
        q.chat_id.as_deref().filter(|s| !s.is_empty()),
        q.status.as_deref().filter(|s| !s.is_empty()),
    )
    .await?;
    Ok(Json(rows))
}

fn compact_result(v: &Value) -> String {
    let s = serde_json::to_string(v).unwrap_or_default();
    if s.chars().count() > 1500 {
        format!("{}...", s.chars().take(1500).collect::<String>())
    } else {
        s
    }
}

pub async fn approve(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Json<Value>> {
    let (row, result) = pipeline::approve(&state, &token).await?;
    if let Some(chat) = row.chat_id.clone() {
        let st = state.clone();
        let text = match result.get("error").and_then(Value::as_str) {
            Some(e) => format!("Approved but failed: {}. Error: {e}", row.summary),
            None => format!("Approved and executed: {}. Result: {}", row.summary, compact_result(&result)),
        };
        tokio::spawn(async move { frontdoor::follow_up(&st, &chat, &text).await });
    }
    Ok(Json(json!({ "result": result })))
}

pub async fn deny(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Json<Value>> {
    let row = pipeline::deny(&state, &token).await?;
    if let Some(chat) = row.chat_id.clone() {
        let st = state.clone();
        let text = format!("Denied: {}", row.summary);
        tokio::spawn(async move { frontdoor::follow_up(&st, &chat, &text).await });
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
pub struct CallsQuery {
    pub limit: Option<i64>,
    pub client: Option<String>,
    pub chat_id: Option<String>,
}

pub async fn list_calls(State(state): State<AppState>, Query(q): Query<CallsQuery>) -> AppResult<Json<Vec<confirm::McpCall>>> {
    let rows = confirm::list_calls(
        &state.pool,
        q.limit.unwrap_or(100),
        q.client.as_deref().filter(|s| !s.is_empty()),
        q.chat_id.as_deref().filter(|s| !s.is_empty()),
    )
    .await?;
    Ok(Json(rows))
}

