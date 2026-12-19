use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;

use crate::{
    error::AppResult,
    models::{MailSendLogRecord, MailTemplateRecord},
    services::mail_templates::{self as svc, SendMailReq, UpsertMailTemplateReq},
    state::AppState,
};

pub async fn list_templates(State(state): State<AppState>) -> AppResult<Json<Vec<MailTemplateRecord>>> {
    Ok(Json(svc::list_templates(&state.pool).await?))
}

pub async fn create_template(
    State(state): State<AppState>,
    Json(req): Json<UpsertMailTemplateReq>,
) -> AppResult<Json<MailTemplateRecord>> {
    Ok(Json(svc::create_template(&state.pool, req).await?))
}

pub async fn update_template(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertMailTemplateReq>,
) -> AppResult<Json<MailTemplateRecord>> {
    Ok(Json(svc::update_template(&state.pool, &id, req).await?))
}

pub async fn delete_template(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<serde_json::Value>> {
    svc::delete_template(&state.pool, &id).await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[derive(Debug, Deserialize)]
pub struct AccountsQuery {
    pub refresh: Option<String>,
}

pub async fn list_accounts(Query(q): Query<AccountsQuery>) -> AppResult<Json<serde_json::Value>> {
    let refresh = q.refresh.as_deref().is_some_and(|v| !matches!(v, "" | "0" | "false"));
    if !crate::services::amail::available() {
        return Ok(Json(serde_json::json!({
            "accounts": [], "fetched_at": null,
            "available": false, "reason": crate::services::amail::MACOS_ONLY,
        })));
    }
    let mut out = svc::accounts(refresh).await?;
    if let Some(o) = out.as_object_mut() {
        o.insert("available".into(), serde_json::json!(true));
    }
    Ok(Json(out))
}

pub async fn send_mail(State(state): State<AppState>, Json(req): Json<SendMailReq>) -> AppResult<Json<MailSendLogRecord>> {
    Ok(Json(svc::send(&state.pool, req).await?))
}

#[derive(Debug, Deserialize)]
pub struct SendsQuery {
    pub limit: Option<i64>,
}

pub async fn list_sends(State(state): State<AppState>, Query(q): Query<SendsQuery>) -> AppResult<Json<Vec<MailSendLogRecord>>> {
    Ok(Json(svc::list_sends(&state.pool, q.limit.unwrap_or(50)).await?))
}
