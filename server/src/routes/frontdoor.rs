use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    mcp::{confirm, pipeline},
    models::RunRecord,
    services::{frontdoor, hermes},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ChatReq {
    #[serde(default)]
    pub message: String,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub context: Option<Value>,
    #[serde(default)]
    pub attachments: Vec<frontdoor::Attachment>,
}

#[derive(Debug, Deserialize)]
pub struct ListChatsQuery {
    pub limit: Option<i64>,
}

pub async fn create_chat(State(state): State<AppState>, Json(req): Json<ChatReq>) -> AppResult<Json<Value>> {
    let chat = frontdoor::create_chat(
        &state,
        &req.message,
        req.engine.as_deref(),
        req.model.as_deref(),
        req.context,
        req.attachments,
    )
    .await?;
    Ok(Json(json!({ "chat": chat })))
}

pub async fn send_message(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<ChatReq>,
) -> AppResult<(StatusCode, Json<Value>)> {
    frontdoor::start_turn(
        &state,
        &id,
        &req.message,
        req.engine.as_deref(),
        req.model.as_deref(),
        req.context,
        req.attachments,
    )
    .await?;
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
pub struct BatchConfirmReq {
    pub tokens: Vec<String>,
    pub decision: String,
}

pub async fn batch_confirmations(
    State(state): State<AppState>,
    Json(req): Json<BatchConfirmReq>,
) -> AppResult<Json<Value>> {
    let approve = match req.decision.trim().to_ascii_lowercase().as_str() {
        "approve" => true,
        "deny" => false,
        other => return Err(AppError::BadRequest(format!("Invalid decision '{other}': use 'approve' or 'deny'"))),
    };
    if req.tokens.is_empty() {
        return Err(AppError::BadRequest("No confirmation tokens provided".into()));
    }
    let mut results = Vec::new();
    let mut by_chat: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
    for token in req.tokens {
        if approve {
            match pipeline::approve(&state, &token).await {
                Ok((row, res)) => {
                    let line = match res.get("error").and_then(Value::as_str) {
                        Some(e) => format!("- Approved but failed: {}. Error: {e}", row.summary),
                        None => format!("- Approved and executed: {}. Result: {}", row.summary, compact_result(&res)),
                    };
                    if let Some(chat) = row.chat_id {
                        by_chat.entry(chat).or_default().push(line);
                    }
                    results.push(json!({ "token": token, "ok": true, "result": res }));
                }
                Err(e) => results.push(json!({ "token": token, "ok": false, "error": e.to_string() })),
            }
        } else {
            match pipeline::deny(&state, &token).await {
                Ok(row) => {
                    if let Some(chat) = row.chat_id {
                        by_chat.entry(chat).or_default().push(format!("- Denied: {}", row.summary));
                    }
                    results.push(json!({ "token": token, "ok": true }));
                }
                Err(e) => results.push(json!({ "token": token, "ok": false, "error": e.to_string() })),
            }
        }
    }
    for (chat, lines) in by_chat {
        let st = state.clone();
        let text = format!("Batch confirmation results:\n{}", lines.join("\n"));
        tokio::spawn(async move { frontdoor::follow_up(&st, &chat, &text).await });
    }
    Ok(Json(json!({ "results": results })))
}

#[derive(Debug, Deserialize)]
pub struct RetryClaudeReq {
    pub model: Option<String>,
    pub message: Option<String>,
    pub context: Option<Value>,
}

pub async fn retry_with_claude(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<RetryClaudeReq>>,
) -> AppResult<Json<Value>> {
    let req = body.map(|Json(r)| r).unwrap_or(RetryClaudeReq { model: None, message: None, context: None });
    let chat = frontdoor::retry_with_claude(
        &state,
        &id,
        req.model.as_deref(),
        req.message.as_deref(),
        req.context,
    )
    .await?;
    Ok(Json(json!({ "chat": chat })))
}

#[derive(Debug, Deserialize)]
pub struct HandoffReq {
    pub project_id: Option<String>,
    pub repo_path: Option<String>,
    pub engine: Option<String>,
    pub permission_mode: Option<String>,
    pub title: Option<String>,
    pub extra_instructions: Option<String>,
    #[serde(default)]
    pub launch: bool,
    /// Machine to run on (id, hc name or `local`).
    pub host: Option<String>,
}

pub async fn handoff_to_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<HandoffReq>,
) -> AppResult<Json<Value>> {
    let (default_title, prompt) = frontdoor::build_handoff_prompt(&state, &id, req.extra_instructions.as_deref()).await?;
    let title = req.title.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or(default_title);
    if !req.launch {
        return Ok(Json(json!({ "title": title, "prompt": prompt })));
    }
    let create_req = crate::routes::runs::CreateRunReq {
        project_id: req.project_id,
        repo_path: req.repo_path,
        skill_id: None,
        title: Some(title),
        prompt,
        engine: req.engine,
        model: None,
        effort: None,
        permission_mode: req.permission_mode,
        issue_number: None,
        github_repo: None,
        pr_number: None,
        queue: None,
        mode: None,
        host: req.host,
    };
    let Json(run) = crate::routes::runs::create_run(State(state), Json(create_req)).await?;
    Ok(Json(json!({ "run": run })))
}

#[derive(Debug, Deserialize)]
pub struct UploadFrontdoorAssetQuery {
    pub filename: Option<String>,
}

pub async fn upload_asset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<UploadFrontdoorAssetQuery>,
    bytes: Bytes,
) -> AppResult<Json<frontdoor::Attachment>> {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream");
    let header_name = headers.get("x-filename").and_then(|v| v.to_str().ok());
    let filename = query.filename.as_deref().or(header_name);
    Ok(Json(frontdoor::save_asset(&state, ct, filename, &bytes)?))
}

pub async fn get_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<impl IntoResponse> {
    let (ct, bytes) = frontdoor::load_asset(&state, &id)?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, ct),
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable".to_string()),
        ],
        bytes,
    ))
}

#[derive(Debug, Deserialize)]
pub struct CallsQuery {
    pub limit: Option<i64>,
    pub client: Option<String>,
    pub chat_id: Option<String>,
    /// `ok`, `error`, `denied`, `needs_confirmation` or `pending` (alias).
    pub status: Option<String>,
}

pub async fn list_calls(State(state): State<AppState>, Query(q): Query<CallsQuery>) -> AppResult<Json<Vec<confirm::McpCall>>> {
    let status = match q.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => Some(confirm::call_status_filter(v).ok_or_else(|| {
            AppError::BadRequest(format!(
                "unknown status '{v}' (use ok, error, denied, needs_confirmation or pending)"
            ))
        })?),
        None => None,
    };
    let rows = confirm::list_calls(
        &state.pool,
        q.limit.unwrap_or(100),
        q.client.as_deref().filter(|s| !s.is_empty()),
        q.chat_id.as_deref().filter(|s| !s.is_empty()),
        status,
    )
    .await?;
    Ok(Json(rows))
}

pub async fn hermes_status(State(state): State<AppState>) -> AppResult<Json<hermes::HermesStatus>> {
    Ok(Json(hermes::status(&state).await))
}

pub async fn hermes_sync(State(state): State<AppState>) -> AppResult<Json<hermes::HermesStatus>> {
    Ok(Json(hermes::sync_models(&state).await?))
}

pub async fn hermes_benchmark(State(state): State<AppState>) -> AppResult<Json<hermes::HermesStatus>> {
    Ok(Json(hermes::benchmark_models(&state).await?))
}

pub async fn hermes_reset_stats(State(state): State<AppState>) -> AppResult<Json<hermes::HermesStatus>> {
    Ok(Json(hermes::reset_model_stats(&state).await?))
}

#[derive(Debug, Deserialize)]
pub struct UpdateHermesKeysReq {
    pub provider: Option<String>,
    pub api_key: Option<String>,
    pub hermes_bin: Option<String>,
}

pub async fn hermes_update_keys(
    State(state): State<AppState>,
    Json(req): Json<UpdateHermesKeysReq>,
) -> AppResult<Json<hermes::HermesStatus>> {
    if let Some(prov) = req.provider.as_deref() {
        let valid = hermes::PROVIDER_DEFS.iter().any(|(id, _)| *id == prov);
        if !valid {
            return Err(AppError::BadRequest(format!("Unknown provider '{prov}'")));
        }
        state
            .config
            .write_frontdoor_api_key(prov, req.api_key.as_deref())
            .map_err(AppError::Internal)?;
    }
    if req.hermes_bin.is_some() {
        state
            .config
            .write_hermes_bin(req.hermes_bin.as_deref())
            .map_err(AppError::Internal)?;
    }
    Ok(Json(hermes::sync_models(&state).await?))
}

#[derive(Debug, Deserialize)]
pub struct UpdateHermesConfigReq {
    pub monthly_budget_usd: Option<f64>,
    pub daily_budget_usd: Option<f64>,
    pub paid_enabled: Option<bool>,
    pub tokenharbor_enabled: Option<bool>,
    pub allow_gemini_pro: Option<bool>,
}

pub async fn hermes_update_config(
    State(state): State<AppState>,
    Json(req): Json<UpdateHermesConfigReq>,
) -> AppResult<Json<hermes::HermesStatus>> {
    for (name, v) in [("monthly_budget_usd", req.monthly_budget_usd), ("daily_budget_usd", req.daily_budget_usd)] {
        if v.map_or(false, |x| !x.is_finite() || x < 0.0) {
            return Err(AppError::BadRequest(format!("{name} must be a non-negative number")));
        }
    }
    if req.monthly_budget_usd.is_some() || req.daily_budget_usd.is_some() || req.paid_enabled.is_some() {
        let mut cfg = state.config.frontdoor_paid_config();
        if req.monthly_budget_usd.is_some() {
            cfg.monthly_budget_usd = req.monthly_budget_usd;
        }
        if req.daily_budget_usd.is_some() {
            cfg.daily_budget_usd = req.daily_budget_usd;
        }
        if req.paid_enabled.is_some() {
            cfg.enabled = req.paid_enabled;
        }
        state.config.write_frontdoor_paid_config(cfg).map_err(AppError::Internal)?;
    }
    if let Some(enabled) = req.tokenharbor_enabled {
        let mut cfg = state.config.tokenharbor_config();
        cfg.enabled = Some(enabled);
        state.config.write_tokenharbor_config(cfg).map_err(AppError::Internal)?;
    }
    if let Some(allow) = req.allow_gemini_pro {
        state.config.write_frontdoor_allow_gemini_pro(allow).map_err(AppError::Internal)?;
    }
    Ok(Json(hermes::sync_models(&state).await?))
}

#[derive(Debug, Deserialize)]
pub struct UpdateHermesCustomReq {
    pub enabled: Option<bool>,
    /// Empty string clears it.
    pub base_url: Option<String>,
    /// Empty string clears it.
    pub model: Option<String>,
    /// Absent: keep the stored key. Empty string: remove it.
    pub api_key: Option<String>,
}

pub async fn hermes_update_custom(
    State(state): State<AppState>,
    Json(req): Json<UpdateHermesCustomReq>,
) -> AppResult<Json<hermes::HermesStatus>> {
    let mut cfg = state.config.frontdoor_custom_config();
    if let Some(enabled) = req.enabled {
        cfg.enabled = Some(enabled);
    }
    if let Some(url) = req.base_url {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            cfg.base_url = None;
        } else {
            hermes::normalize_custom_base_url(trimmed)
                .ok_or_else(|| AppError::BadRequest("base_url must start with http:// or https://".to_string()))?;
            cfg.base_url = Some(trimmed.to_string());
        }
    }
    if let Some(model) = req.model {
        let m = model.trim();
        cfg.model = (!m.is_empty()).then(|| m.to_string());
    }
    state.config.write_frontdoor_custom_config(cfg).map_err(AppError::Internal)?;
    if let Some(key) = req.api_key {
        state.config.write_frontdoor_api_key("custom", Some(&key)).map_err(AppError::Internal)?;
    }
    Ok(Json(hermes::sync_models(&state).await?))
}

#[derive(Debug, Deserialize)]
pub struct CustomModelsQuery {
    pub base_url: Option<String>,
}

pub async fn hermes_custom_models(
    State(state): State<AppState>,
    Query(q): Query<CustomModelsQuery>,
) -> AppResult<Json<Vec<String>>> {
    Ok(Json(hermes::fetch_custom_models(&state, q.base_url.as_deref()).await?))
}

pub async fn hermes_get_memory(State(state): State<AppState>) -> AppResult<Json<hermes::HermesMemory>> {
    Ok(Json(hermes::read_memory(&state)))
}

#[derive(Debug, Deserialize)]
pub struct UpdateHermesMemoryReq {
    pub memory_md: Option<String>,
    pub user_md: Option<String>,
    pub soul_md: Option<String>,
}

pub async fn hermes_update_memory(
    State(state): State<AppState>,
    Json(req): Json<UpdateHermesMemoryReq>,
) -> AppResult<Json<hermes::HermesMemory>> {
    Ok(Json(hermes::write_memory(
        &state,
        req.memory_md.as_deref(),
        req.user_md.as_deref(),
        req.soul_md.as_deref(),
    )?))
}

pub async fn hermes_clear_memory(State(state): State<AppState>) -> AppResult<Json<hermes::HermesMemory>> {
    Ok(Json(hermes::clear_memory(&state)?))
}

pub async fn hermes_list_skills(State(state): State<AppState>) -> AppResult<Json<Vec<hermes::HermesSkillEntry>>> {
    Ok(Json(hermes::list_skills(&state)))
}


/// `@frontdoor` from a run's (or the home page's) input: see `services::mentions`.
pub async fn mention(
    State(state): State<AppState>,
    Json(req): Json<crate::services::mentions::FrontdoorMentionReq>,
) -> AppResult<Json<Value>> {
    let (chat, created) = crate::services::mentions::send_to_frontdoor(&state, req).await?;
    Ok(Json(json!({ "chat": chat, "created": created })))
}

#[derive(Debug, Deserialize)]
pub struct MentionFilesQuery {
    pub run_id: Option<String>,
    pub project_id: Option<String>,
    #[serde(default)]
    pub q: String,
    pub limit: Option<usize>,
}

/// File and folder suggestions for the `@` menu: the run's folder, else the project's.
pub async fn mention_files(
    State(state): State<AppState>,
    Query(q): Query<MentionFilesQuery>,
) -> AppResult<Json<Value>> {
    let root = crate::services::mentions::resolve_root(&state, q.run_id.as_deref(), q.project_id.as_deref()).await?;
    let files = match &root {
        Some(r) => crate::services::mentions::suggest(r, &q.q, q.limit).await,
        None => Vec::new(),
    };
    Ok(Json(json!({
        "root": root.as_ref().map(|r| r.display()),
        "host_name": root.as_ref().and_then(|r| r.host_name()),
        "files": files,
    })))
}
