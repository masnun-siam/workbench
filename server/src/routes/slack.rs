use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::Utc;
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{SlackSendLogRecord, SlackTemplateRecord},
    services::slack::{self as slack_svc, jev_checks, SlackConversation, SlackSearchResult, SlackService},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct SlackSearchQuery {
    pub kind: Option<String>, // "channels" | "people"
    pub q: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertSlackTemplateReq {
    pub name: String,
    pub category: String,
    pub recipient_id: String,
    pub recipient_label: String,
    pub body_template: String,
    pub ai_skill_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SendSlackReq {
    pub request_id: Option<String>,
    pub template_id: Option<String>,
    pub recipient_id: String,
    pub recipient_label: Option<String>,
    pub body: String,
    /// Reply in this thread (parent message ts) instead of posting to the channel.
    pub thread_ts: Option<String>,
}

pub async fn list_templates(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<SlackTemplateRecord>>> {
    let rows: Vec<SlackTemplateRecord> =
        sqlx::query_as("SELECT * FROM slack_templates ORDER BY sort_order ASC, name ASC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(rows))
}

pub async fn create_template(
    State(state): State<AppState>,
    Json(req): Json<UpsertSlackTemplateReq>,
) -> AppResult<Json<SlackTemplateRecord>> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Template name cannot be empty".to_string()));
    }
    if req.body_template.trim().is_empty() {
        return Err(AppError::BadRequest("Template body cannot be empty".to_string()));
    }
    let id = format!("tpl-{}", Uuid::new_v4());
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO slack_templates (id, name, category, recipient_id, recipient_label, body_template, ai_skill_id, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?)",
    )
    .bind(&id)
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(req.recipient_id.trim())
    .bind(req.recipient_label.trim())
    .bind(&req.body_template)
    .bind(&req.ai_skill_id)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let saved: SlackTemplateRecord = sqlx::query_as("SELECT * FROM slack_templates WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(saved))
}

pub async fn update_template(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertSlackTemplateReq>,
) -> AppResult<Json<SlackTemplateRecord>> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Template name cannot be empty".to_string()));
    }
    if req.body_template.trim().is_empty() {
        return Err(AppError::BadRequest("Template body cannot be empty".to_string()));
    }
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        "UPDATE slack_templates SET name = ?, category = ?, recipient_id = ?, recipient_label = ?, body_template = ?, ai_skill_id = ?, updated_at = ? WHERE id = ?",
    )
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(req.recipient_id.trim())
    .bind(req.recipient_label.trim())
    .bind(&req.body_template)
    .bind(&req.ai_skill_id)
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Slack template not found".to_string()));
    }

    let saved: SlackTemplateRecord = sqlx::query_as("SELECT * FROM slack_templates WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(saved))
}

pub async fn delete_template(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query("DELETE FROM slack_templates WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn search_slack(
    State(state): State<AppState>,
    Query(query): Query<SlackSearchQuery>,
) -> AppResult<Json<Vec<SlackSearchResult>>> {
    let kind = query.kind.as_deref().unwrap_or("channels");
    let items = state
        .slack
        .search(kind, &query.q)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(items))
}

#[derive(Debug, serde::Serialize)]
pub struct SlackDirectoryResp {
    pub items: Vec<SlackSearchResult>,
    pub updated_at: Option<String>,
    pub refreshing: bool,
}

/// Cached channels + people for recipient pickers. Fetched synchronously on first use,
/// refreshed in the background once older than a day.
pub async fn get_directory(
    State(state): State<AppState>,
) -> AppResult<Json<SlackDirectoryResp>> {
    let dir = SlackService::load_directory(&state.pool).await?;
    if dir.items.is_empty() {
        return refresh_directory(State(state)).await;
    }
    if SlackService::directory_is_stale(&dir) && !state.slack.is_refreshing() {
        let (slack, pool) = (state.slack.clone(), state.pool.clone());
        tokio::spawn(async move {
            if let Err(e) = slack.refresh_directory(&pool).await {
                tracing::warn!("background slack directory refresh failed: {e}");
            }
        });
    }
    Ok(Json(SlackDirectoryResp {
        items: dir.items,
        updated_at: dir.updated_at,
        refreshing: state.slack.is_refreshing(),
    }))
}

pub async fn refresh_directory(
    State(state): State<AppState>,
) -> AppResult<Json<SlackDirectoryResp>> {
    let dir = state
        .slack
        .refresh_directory(&state.pool)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(SlackDirectoryResp {
        items: dir.items,
        updated_at: dir.updated_at,
        refreshing: false,
    }))
}

pub async fn send_slack(
    State(state): State<AppState>,
    Json(req): Json<SendSlackReq>,
) -> AppResult<Json<SlackSendLogRecord>> {
    if req.recipient_id.trim().is_empty() {
        return Err(AppError::BadRequest("Recipient ID is required".to_string()));
    }
    if req.body.trim().is_empty() {
        return Err(AppError::BadRequest("Message body cannot be empty".to_string()));
    }

    let label = req
        .recipient_label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| req.recipient_id.clone());

    let log = state
        .slack
        .send_once(
            &state.pool,
            req.request_id,
            req.template_id,
            req.recipient_id,
            label,
            req.body,
            req.thread_ts.filter(|t| !t.trim().is_empty()),
        )
        .await?;

    Ok(Json(log))
}

pub async fn list_history(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<SlackSendLogRecord>>> {
    let rows: Vec<SlackSendLogRecord> =
        sqlx::query_as("SELECT * FROM slack_send_log ORDER BY sent_at DESC LIMIT 50")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct SlackTriageReq {
    pub items: Vec<jev_checks::TriageItem>,
}

/// jev "needs me" probability per item id. Fails soft: items are simply missing.
pub async fn triage_slack(
    State(state): State<AppState>,
    Json(req): Json<SlackTriageReq>,
) -> AppResult<Json<std::collections::HashMap<String, f64>>> {
    Ok(Json(jev_checks::triage(&state.pool, req.items).await))
}

#[derive(Debug, Deserialize)]
pub struct SlackPrecheckReq {
    #[serde(default)]
    pub channel: String,
    pub text: String,
}

/// Pre-send check. `available: false` when jev could not run (caller sends as before).
pub async fn precheck_slack(
    State(state): State<AppState>,
    Json(req): Json<SlackPrecheckReq>,
) -> AppResult<Json<serde_json::Value>> {
    let out = match jev_checks::precheck(&state.pool, &req.channel, &req.text).await {
        Some(flags) => serde_json::json!({ "available": true, "flags": flags }),
        None => serde_json::json!({ "available": false, "flags": [] }),
    };
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct ConversationQuery {
    pub channel: String,
    pub thread_ts: Option<String>,
    pub limit: Option<u32>,
}

/// Recent messages of a channel / DM, or one thread when `thread_ts` is given.
pub async fn read_conversation(
    State(state): State<AppState>,
    Query(q): Query<ConversationQuery>,
) -> AppResult<Json<SlackConversation>> {
    if q.channel.trim().is_empty() {
        return Err(AppError::BadRequest("channel is required".to_string()));
    }
    let conv = state
        .slack
        .read_conversation(q.channel.trim(), q.thread_ts.as_deref(), q.limit.unwrap_or(30))
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(conv))
}

#[derive(Debug, Deserialize)]
pub struct ReactReq {
    pub channel: String,
    pub ts: String,
    pub emoji: String,
}

pub async fn react_slack(
    State(state): State<AppState>,
    Json(req): Json<ReactReq>,
) -> AppResult<Json<serde_json::Value>> {
    if req.channel.trim().is_empty() || req.ts.trim().is_empty() || req.emoji.trim().is_empty() {
        return Err(AppError::BadRequest("channel, ts and emoji are required".to_string()));
    }
    state
        .slack
        .react(req.channel.trim(), req.ts.trim(), &req.emoji)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize, Default)]
pub struct DraftReq {
    /// What the skill should draft from: a PR/issue URL, notes, etc.
    #[serde(default)]
    pub context: String,
}

/// Resolves a template's `ai_skill_id` to a skill command ("/release-note" style).
pub fn resolve_skill_command(state: &AppState, skill_id: &str) -> String {
    let id = skill_id.trim();
    state
        .get_skills()
        .into_iter()
        .find(|s| s.id == id || s.command == id || format!("/{}", s.id) == id)
        .map(|s| s.command)
        .unwrap_or_else(|| if id.starts_with('/') { id.to_string() } else { format!("/{id}") })
}

/// Drafts a template's message with its AI skill. Returns the text for review; sends nothing.
pub async fn draft_template(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<DraftReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let tpl: SlackTemplateRecord = sqlx::query_as("SELECT * FROM slack_templates WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Slack template not found".to_string()))?;
    let skill = tpl
        .ai_skill_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::BadRequest("This template has no AI skill".to_string()))?;
    let command = resolve_skill_command(&state, skill);
    let context = body.map(|Json(b)| b.context).unwrap_or_default();
    let today = chrono::Local::now().format("%-d %B %Y").to_string();
    let text = slack_svc::draft_with_skill(&command, &tpl.body_template, context.trim(), &today)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(serde_json::json!({ "body": text, "skill": command })))
}
