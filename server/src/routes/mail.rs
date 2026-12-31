use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    models::{MailSendLogRecord, MailTemplateRecord},
    services::{
        himalaya::{Himalaya, NO_ACCOUNTS},
        mail_config::{self, MailAccountInput},
        mail_templates::{self as svc, SendMailReq, UpsertMailTemplateReq},
    },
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

pub async fn delete_template(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    svc::delete_template(&state.pool, &id).await?;
    Ok(Json(json!({ "deleted": true })))
}

/// The accounts to send from. `available: false` comes with the `reason` mail cannot be used.
pub async fn list_accounts() -> AppResult<Json<Value>> {
    let h = client()?;
    let reason = h.unavailable_reason().await;
    Ok(Json(json!({
        "accounts": h.account_list().unwrap_or_default(),
        "available": reason.is_none(),
        "reason": reason,
    })))
}

fn client() -> AppResult<Himalaya> {
    Himalaya::local().map_err(AppError::BadRequest)
}

/// Settings > Mail accounts: what is installed and what the config file holds (never a password).
pub async fn get_config() -> AppResult<Json<Value>> {
    let h = client()?;
    Ok(Json(json!({
        "version": h.version().await.map(|v| v.to_string()),
        "problem": h.unavailable_reason().await.filter(|r| r != NO_ACCOUNTS),
        "config_path": h.config_path(),
        "accounts": h.accounts().unwrap_or_default(),
    })))
}

pub async fn put_account(Path(name): Path<String>, Json(req): Json<MailAccountInput>) -> AppResult<Json<Value>> {
    mail_config::upsert(client()?.config_path(), name.trim(), &req).map_err(AppError::BadRequest)?;
    get_config().await
}

pub async fn delete_account(Path(name): Path<String>) -> AppResult<Json<Value>> {
    if !mail_config::remove(client()?.config_path(), &name).map_err(AppError::BadRequest)? {
        return Err(AppError::NotFound(format!("Mail account '{name}' not found")));
    }
    get_config().await
}

/// Signs in to the account's servers without sending anything.
pub async fn check_account(Path(name): Path<String>) -> AppResult<Json<Value>> {
    Ok(Json(client()?.check(&name).await.map_err(AppError::BadGateway)?))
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
