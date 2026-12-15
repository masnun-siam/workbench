//! The single path every tool call takes: tiering, confirmation tokens, audit log.

use std::time::Instant;

use serde_json::{json, Value};

use super::{
    catalog::{self, Tier},
    confirm::{self, FRONTDOOR_PREFIX},
    exec,
};
use crate::{db, error::AppError, state::AppState};

#[derive(Debug)]
pub enum Outcome {
    Ok(Value),
    Needs { token: String, summary: String, expires_at: String },
    Err(String),
}

impl Outcome {
    pub fn to_json(&self) -> Value {
        match self {
            Outcome::Ok(v) => v.clone(),
            Outcome::Needs { token, summary, expires_at } => json!({
                "needs_confirmation": true,
                "token": token,
                "summary": summary,
                "expires_at": expires_at,
            }),
            Outcome::Err(e) => json!({ "error": e }),
        }
    }
}

/// Effective tier of a call (some tools depend on their arguments or settings).
pub async fn effective_tier(state: &AppState, name: &str, args: &Value) -> Option<Tier> {
    let def = catalog::find(name)?;
    Some(match name {
        "make_run" => {
            let target = args.get("target").and_then(Value::as_str).unwrap_or("");
            let allow = db::get_settings(&state.pool).await.map(|s| s.mcp_make_allowlist).unwrap_or_default();
            if allow.iter().any(|t| t == target) {
                Tier::Local
            } else {
                Tier::Outward
            }
        }
        "run_start" => {
            if exec::run_permission_is_safe(args.get("permission_mode").and_then(Value::as_str)) {
                Tier::Local
            } else {
                Tier::Outward
            }
        }
        _ => def.tier,
    })
}

fn split_token(args: Value) -> (Value, Option<String>) {
    let mut args = if args.is_null() { json!({}) } else { args };
    let token = match args.as_object_mut() {
        Some(m) => m.remove("confirm_token").and_then(|v| v.as_str().map(str::to_string)),
        None => None,
    };
    (args, token)
}

/// Runs one tool call as `client` (via MCP).
pub async fn invoke(state: &AppState, client: &str, name: &str, raw_args: Value) -> Outcome {
    let started = Instant::now();
    let (mut args, token) = split_token(raw_args);
    if name == "notify" || name == "slack_sweep_report" {
        // The chat link comes from the caller's identity only; a model can't point it elsewhere.
        if let Value::Object(m) = &mut args {
            match confirm::chat_of(client).filter(|c| c != "hermes") {
                Some(chat) => m.insert("chat_id".into(), json!(chat)),
                None => m.remove("chat_id"),
            };
        }
    }
    let ms = || started.elapsed().as_millis() as i64;
    let args = match exec::prepare(state, name, args.clone()).await {
        Ok(a) => a,
        Err(e) => {
            let tier = effective_tier(state, name, &args).await.map(Tier::as_str).unwrap_or("read");
            confirm::log_call(&state.pool, client, name, &args, tier, false, "error", Some(&e), ms()).await;
            return Outcome::Err(e);
        }
    };
    let log = |tier: &'static str, confirmed: bool, status: &'static str, err: Option<String>, dur: i64| {
        let (pool, client, name, args) = (state.pool.clone(), client.to_string(), name.to_string(), args.clone());
        async move { confirm::log_call(&pool, &client, &name, &args, tier, confirmed, status, err.as_deref(), dur).await }
    };

    let Some(tier) = effective_tier(state, name, &args).await else {
        let e = format!("unknown tool '{name}'");
        log("read", false, "error", Some(e.clone()), ms()).await;
        return Outcome::Err(e);
    };

    if tier != Tier::Outward {
        let res = exec::dispatch(state, name, &args).await;
        return match res {
            Ok(v) => {
                log(tier.as_str(), false, "ok", None, ms()).await;
                Outcome::Ok(v)
            }
            Err(e) => {
                log(tier.as_str(), false, "error", Some(e.clone()), ms()).await;
                Outcome::Err(e)
            }
        };
    }

    // ---- outward ----
    let Some(token) = token else {
        let summary = exec::summarize(name, &args);
        return match confirm::create(&state.pool, name, &args, &summary, client).await {
            Ok(row) => {
                log("outward", false, "needs_confirmation", None, ms()).await;
                Outcome::Needs { token: row.token, summary: row.summary, expires_at: row.expires_at }
            }
            Err(e) => {
                let e = e.to_string();
                log("outward", false, "error", Some(e.clone()), ms()).await;
                Outcome::Err(e)
            }
        };
    };

    match redeem(state, client, name, &args, &token).await {
        Err(reason) => {
            log("outward", false, "denied", Some(reason.clone()), ms()).await;
            Outcome::Err(reason)
        }
        Ok(()) => match exec::dispatch(state, name, &args).await {
            Ok(v) => {
                log("outward", true, "ok", None, ms()).await;
                Outcome::Ok(v)
            }
            Err(e) => {
                log("outward", true, "error", Some(e.clone()), ms()).await;
                Outcome::Err(e)
            }
        },
    }
}

/// Validates and consumes a token presented over MCP.
async fn redeem(state: &AppState, client: &str, name: &str, args: &Value, token: &str) -> Result<(), String> {
    let pool = &state.pool;
    let row = confirm::get(pool, token)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "unknown confirmation token".to_string())?;
    if row.client.starts_with(FRONTDOOR_PREFIX) || client.starts_with(FRONTDOOR_PREFIX) {
        return Err("confirmations for the front-door agent can only be approved by the user in the Workbench UI".into());
    }
    if row.client != client {
        return Err("confirmation token belongs to another client".into());
    }
    if row.tool != name {
        return Err(format!("confirmation token is for tool '{}'", row.tool));
    }
    if row.status != "pending" {
        return Err(format!("confirmation token already {}", row.status));
    }
    if row.is_expired() {
        let _ = confirm::claim(pool, token, "expired").await;
        return Err("confirmation token expired".into());
    }
    if row.args() != *args {
        return Err("arguments differ from the ones that were confirmed".into());
    }
    match confirm::claim(pool, token, "executed").await {
        Ok(true) => Ok(()),
        Ok(false) => Err("confirmation token already used".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// UI approval: executes the confirmed call server-side. Returns the row and the tool result.
pub async fn approve(state: &AppState, token: &str) -> Result<(confirm::ConfirmationRow, Value), AppError> {
    let pool = &state.pool;
    let row = confirm::get(pool, token)
        .await?
        .ok_or_else(|| AppError::NotFound("confirmation not found".into()))?;
    if row.status != "pending" {
        return Err(AppError::Conflict(format!("confirmation is already {}", row.status)));
    }
    if row.is_expired() {
        let _ = confirm::claim(pool, token, "expired").await;
        return Err(AppError::Conflict("confirmation expired".into()));
    }
    if !confirm::claim(pool, token, "approved").await? {
        return Err(AppError::Conflict("confirmation is no longer pending".into()));
    }
    let started = Instant::now();
    let args = row.args();
    let res = exec::dispatch(state, &row.tool, &args).await;
    let dur = started.elapsed().as_millis() as i64;
    let _ = confirm::set_status(pool, token, "executed").await;
    let (result, status, err) = match res {
        Ok(v) => (v, "ok", None),
        Err(e) => (json!({ "error": e.clone() }), "error", Some(e)),
    };
    confirm::log_call(pool, &row.client, &row.tool, &args, "outward", true, status, err.as_deref(), dur).await;
    Ok((row, result))
}

pub async fn deny(state: &AppState, token: &str) -> Result<confirm::ConfirmationRow, AppError> {
    let row = confirm::get(&state.pool, token)
        .await?
        .ok_or_else(|| AppError::NotFound("confirmation not found".into()))?;
    if !confirm::claim(&state.pool, token, "denied").await? {
        return Err(AppError::Conflict(format!("confirmation is already {}", row.status)));
    }
    confirm::log_call(&state.pool, &row.client, &row.tool, &row.args(), "outward", false, "denied", Some("denied by user"), 0).await;
    Ok(row)
}
