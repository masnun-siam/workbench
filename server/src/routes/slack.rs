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
    services::{
        slack::{self as slack_svc, jev_checks, SlackConversation, SlackSearchResult, SlackService},
        slack_ops,
        slack_templates::{
            self, normalize_and_validate_rules, serialize_rules_json, SlackTemplateResponse,
            SlackTemplateRules,
        },
    },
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
    #[serde(default)]
    pub rules: Option<SlackTemplateRules>,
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
) -> AppResult<Json<Vec<SlackTemplateResponse>>> {
    let items = slack_templates::list_evaluated_templates(&state.pool).await?;
    Ok(Json(items))
}

pub async fn create_template(
    State(state): State<AppState>,
    Json(req): Json<UpsertSlackTemplateReq>,
) -> AppResult<Json<SlackTemplateResponse>> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Template name cannot be empty".to_string()));
    }
    if req.body_template.trim().is_empty() {
        return Err(AppError::BadRequest("Template body cannot be empty".to_string()));
    }
    let id = format!("tpl-{}", Uuid::new_v4());
    let rules = normalize_and_validate_rules(req.rules, Some(&id))?;
    let rules_json = serialize_rules_json(&rules)?;
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO slack_templates (id, name, category, recipient_id, recipient_label, body_template, ai_skill_id, sort_order, updated_at, rules_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?, ?)",
    )
    .bind(&id)
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(req.recipient_id.trim())
    .bind(req.recipient_label.trim())
    .bind(&req.body_template)
    .bind(&req.ai_skill_id)
    .bind(&now)
    .bind(&rules_json)
    .execute(&state.pool)
    .await?;

    let saved = slack_templates::get_evaluated_template(&state.pool, &id).await?;
    Ok(Json(saved))
}

pub async fn update_template(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertSlackTemplateReq>,
) -> AppResult<Json<SlackTemplateResponse>> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Template name cannot be empty".to_string()));
    }
    if req.body_template.trim().is_empty() {
        return Err(AppError::BadRequest("Template body cannot be empty".to_string()));
    }
    let rules = normalize_and_validate_rules(req.rules, Some(&id))?;
    let rules_json = serialize_rules_json(&rules)?;
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        "UPDATE slack_templates SET name = ?, category = ?, recipient_id = ?, recipient_label = ?, body_template = ?, ai_skill_id = ?, updated_at = ?, rules_json = ? WHERE id = ?",
    )
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(req.recipient_id.trim())
    .bind(req.recipient_label.trim())
    .bind(&req.body_template)
    .bind(&req.ai_skill_id)
    .bind(&now)
    .bind(&rules_json)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Slack template not found".to_string()));
    }

    let saved = slack_templates::get_evaluated_template(&state.pool, &id).await?;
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
    let _ = sqlx::query("DELETE FROM slack_followup_dismissals WHERE template_id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn dismiss_template_followup(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    slack_templates::dismiss_followup(&state.pool, &id).await?;
    Ok(Json(serde_json::json!({ "dismissed": true })))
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

#[derive(Debug, Deserialize)]
pub struct SlackMessageSearchQuery {
    pub q: String,
}

/// Message full-text search (`slackcli search messages`).
pub async fn search_slack_messages(
    State(state): State<AppState>,
    Query(query): Query<SlackMessageSearchQuery>,
) -> AppResult<Json<Vec<crate::services::slack::SlackMessageHit>>> {
    let hits = state
        .slack
        .search_messages(&query.q)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(hits))
}

#[derive(Debug, Deserialize)]
pub struct TranscriptQuery {
    pub file: String,
}

/// The transcript of a Slack clip/huddle recording. 409 while it is not ready or missing.
pub async fn get_transcript(
    Query(q): Query<TranscriptQuery>,
) -> AppResult<Json<crate::services::slack::SlackTranscript>> {
    let file = q.file.trim();
    if file.is_empty() {
        return Err(AppError::BadRequest("file is required".to_string()));
    }
    let t = crate::services::slack::fetch_transcript(file)
        .await
        .map_err(|e| AppError::Conflict(e.to_string()))?;
    Ok(Json(t))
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

/// Slack page action pane: open sweep items (emergencies first), the snoozed count and
/// the built-in sweep schedule's status. Done/snooze go through the attention routes
/// with each item's `key`.
pub async fn sweep_list(State(state): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    let (items, snoozed) = crate::services::slack_sweep::list_open(&state.pool).await?;
    let status = crate::services::slack_sweep::status(&state.pool).await?;
    Ok(Json(serde_json::json!({ "items": items, "snoozed_count": snoozed, "status": status })))
}

/// Runs the built-in Slack Sweep schedule now; returns the new front-door chat id.
pub async fn sweep_run(State(state): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    use crate::services::{scheduler, slack_sweep};
    let sched: crate::services::scheduler::ScheduledRoutine =
        sqlx::query_as("SELECT * FROM scheduled_routines WHERE id = ?")
            .bind(slack_sweep::SCHEDULE_ID)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Slack Sweep schedule not found".to_string()))?;
    let id = scheduler::execute_schedule(&state, &sched, true)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    if id == "skipped_overlap" {
        return Err(AppError::BadRequest("A Slack sweep is already running".to_string()));
    }
    Ok(Json(serde_json::json!({ "ok": true, "chat_id": id })))
}

/// Opens a front-door chat that drafts a fresh reply for one sweep item from the live thread.
pub async fn sweep_regenerate(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let it = crate::services::slack_sweep::get(&state.pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound("Sweep item not found".to_string()))?;
    let place = if it.channel_label.is_empty() { it.channel_id.clone() } else { format!("{} ({})", it.channel_label, it.channel_id) };
    let thread = it.thread_ts.clone().unwrap_or_else(|| it.message_ts.clone());
    let mut prompt = format!(
        "Draft a fresh Slack reply for me. Conversation: {place}, thread_ts {thread}, latest message ts {}. \
         Read it with slack_read first. What it is about: {}.",
        it.message_ts, it.summary
    );
    if !it.why.is_empty() {
        prompt.push_str(&format!(" Why it needs me: {}.", it.why));
    }
    if !it.draft_reply.is_empty() {
        prompt.push_str(&format!("\nEarlier suggested draft (may be stale):\n> {}", it.draft_reply.replace('\n', "\n> ")));
    }
    prompt.push_str(&format!(
        "\nShow me the new draft, then offer to send it as a reply in that thread with slack_send \
         (recipient_id {}, thread_ts {thread}); it needs my approval.",
        it.channel_id
    ));
    let title = format!("Slack reply · {}", if it.channel_label.is_empty() { &it.channel_id } else { &it.channel_label });
    let chat = crate::services::frontdoor::create_chat_with(
        &state,
        &prompt,
        None,
        None,
        Some(title),
        Some("hermes"),
        None,
        None,
        Vec::new(),
    )
    .await?;
    Ok(Json(serde_json::json!({ "ok": true, "chat_id": chat.id })))
}

// ------------------------------------------------------------ drafts, send later, edit/delete

fn label_or_id(label: Option<String>, id: &str) -> String {
    label.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| id.to_string())
}

fn require_message(recipient_id: &str, body: &str) -> AppResult<()> {
    if recipient_id.trim().is_empty() {
        return Err(AppError::BadRequest("Recipient ID is required".to_string()));
    }
    if body.trim().is_empty() {
        return Err(AppError::BadRequest("Message body cannot be empty".to_string()));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct DraftSlackReq {
    pub template_id: Option<String>,
    pub recipient_id: String,
    pub recipient_label: Option<String>,
    pub body: String,
    pub thread_ts: Option<String>,
}

/// Puts the message in the Slack composer as an unsent draft, for a last look before sending.
pub async fn draft_slack(
    State(state): State<AppState>,
    Json(req): Json<DraftSlackReq>,
) -> AppResult<Json<SlackSendLogRecord>> {
    require_message(&req.recipient_id, &req.body)?;
    let label = label_or_id(req.recipient_label, &req.recipient_id);
    let rec = slack_ops::create_draft(
        &state.pool,
        req.recipient_id.trim(),
        &label,
        &req.body,
        req.thread_ts.as_deref(),
        req.template_id,
    )
    .await
    .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(rec))
}

#[derive(Debug, Deserialize)]
pub struct MarkReadReq {
    pub channel: String,
    pub ts: String,
}

/// Marks a conversation read up to `ts` (never moves a newer read cursor back).
pub async fn mark_read_slack(
    State(_state): State<AppState>,
    Json(req): Json<MarkReadReq>,
) -> AppResult<Json<slack_ops::MarkReadResult>> {
    if req.channel.trim().is_empty() || req.ts.trim().is_empty() {
        return Err(AppError::BadRequest("channel and ts are required".to_string()));
    }
    let res = slack_ops::mark_read(req.channel.trim(), req.ts.trim())
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(res))
}

#[derive(Debug, Deserialize)]
pub struct EditSentReq {
    pub body: String,
}

pub async fn edit_sent(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<EditSentReq>,
) -> AppResult<Json<SlackSendLogRecord>> {
    let rec = slack_ops::edit_sent(&state.pool, &id, &req.body)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(rec))
}

pub async fn delete_sent(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<SlackSendLogRecord>> {
    let rec = slack_ops::delete_sent(&state.pool, &id)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(rec))
}

#[derive(Debug, Deserialize)]
pub struct ScheduleSlackReq {
    pub recipient_id: String,
    pub recipient_label: Option<String>,
    pub body: String,
    pub thread_ts: Option<String>,
    /// RFC 3339 time, or a duration from now: 45m, 2h, 1d, 1h30m.
    pub post_at: String,
}

/// Queues a one-off message that the Workbench scheduler posts at `post_at`.
pub async fn schedule_slack(
    State(state): State<AppState>,
    Json(req): Json<ScheduleSlackReq>,
) -> AppResult<Json<slack_ops::ScheduledSend>> {
    require_message(&req.recipient_id, &req.body)?;
    let at = slack_ops::parse_post_at(&req.post_at, Utc::now()).map_err(|e| AppError::BadRequest(e.to_string()))?;
    let label = label_or_id(req.recipient_label, &req.recipient_id);
    let rec = slack_ops::create_scheduled(&state.pool, req.recipient_id.trim(), &label, &req.body, req.thread_ts.as_deref(), at)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(rec))
}

pub async fn list_scheduled(State(state): State<AppState>) -> AppResult<Json<Vec<slack_ops::ScheduledSend>>> {
    Ok(Json(slack_ops::list_scheduled(&state.pool).await?))
}

pub async fn cancel_scheduled(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    if !slack_ops::cancel_scheduled(&state.pool, &id).await? {
        return Err(AppError::Conflict("That message is no longer pending".to_string()));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ------------------------------------------------------------ saved for later

pub async fn list_saved(State(_state): State<AppState>) -> AppResult<Json<Vec<slack_ops::SavedItem>>> {
    let items = slack_ops::saved_list_todo().await.map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(items))
}

#[derive(Debug, Deserialize)]
pub struct SavedAddReq {
    pub channel: String,
    pub ts: String,
    pub due: Option<String>,
}

pub async fn add_saved(
    State(_state): State<AppState>,
    Json(req): Json<SavedAddReq>,
) -> AppResult<Json<serde_json::Value>> {
    if req.channel.trim().is_empty() || req.ts.trim().is_empty() {
        return Err(AppError::BadRequest("channel and ts are required".to_string()));
    }
    slack_ops::saved_add(req.channel.trim(), req.ts.trim(), req.due.as_deref())
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
pub struct SavedCompleteReq {
    pub channel: String,
    pub ts: String,
}

pub async fn complete_saved(
    State(_state): State<AppState>,
    Json(req): Json<SavedCompleteReq>,
) -> AppResult<Json<serde_json::Value>> {
    if req.channel.trim().is_empty() || req.ts.trim().is_empty() {
        return Err(AppError::BadRequest("channel and ts are required".to_string()));
    }
    slack_ops::saved_complete(req.channel.trim(), req.ts.trim())
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
pub struct CanvasListQuery {
    pub channel: Option<String>,
}

/// Canvases visible to the user, or shared in one channel.
pub async fn list_canvases(
    Query(q): Query<CanvasListQuery>,
) -> AppResult<Json<Vec<slack_ops::SlackCanvas>>> {
    slack_ops::canvas_list(q.channel.as_deref())
        .await
        .map(Json)
        .map_err(|e| AppError::BadGateway(e.to_string()))
}

/// One canvas as Markdown (import only).
pub async fn get_canvas(Path(id): Path<String>) -> AppResult<Json<slack_ops::SlackCanvasContent>> {
    if id.trim().is_empty() {
        return Err(AppError::BadRequest("id is required".to_string()));
    }
    slack_ops::canvas_read(id.trim())
        .await
        .map(Json)
        .map_err(|e| AppError::BadGateway(e.to_string()))
}

/// Stored slackcli workspaces for the Settings picker (no token fields).
pub async fn list_workspaces() -> AppResult<Json<Vec<slack_ops::SlackWorkspace>>> {
    slack_ops::list_workspaces()
        .await
        .map(Json)
        .map_err(|e| AppError::BadGateway(e.to_string()))
}
