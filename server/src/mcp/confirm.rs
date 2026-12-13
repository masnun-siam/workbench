//! Server-enforced confirmation tokens for outward tools and the audit log.

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::services::jev;

pub const TOKEN_TTL_MINUTES: i64 = 5;
pub const FRONTDOOR_PREFIX: &str = "frontdoor:";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ConfirmationRow {
    pub token: String,
    pub tool: String,
    pub args_json: String,
    pub summary: String,
    pub client: String,
    pub chat_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub expires_at: String,
    pub risk_level: Option<f64>,
    pub risk_confidence: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Confirmation {
    pub token: String,
    pub tool: String,
    pub args: Value,
    pub summary: String,
    pub client: String,
    pub chat_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub expires_at: String,
    /// jev risk level 0 (harmless) to 4 (production/payments/every tenant); `None` until scored or when jev is off.
    pub risk_level: Option<f64>,
    pub risk_confidence: Option<f64>,
}

impl From<ConfirmationRow> for Confirmation {
    fn from(r: ConfirmationRow) -> Self {
        Self {
            args: serde_json::from_str(&r.args_json).unwrap_or(Value::Null),
            token: r.token,
            tool: r.tool,
            summary: r.summary,
            client: r.client,
            chat_id: r.chat_id,
            status: r.status,
            created_at: r.created_at,
            expires_at: r.expires_at,
            risk_level: r.risk_level,
            risk_confidence: r.risk_confidence,
        }
    }
}

impl ConfirmationRow {
    pub fn is_expired(&self) -> bool {
        DateTime::parse_from_rfc3339(&self.expires_at)
            .map(|t| t.with_timezone(&Utc) <= Utc::now())
            .unwrap_or(true)
    }

    pub fn args(&self) -> Value {
        serde_json::from_str(&self.args_json).unwrap_or(Value::Null)
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CallRow {
    pub id: String,
    pub client: String,
    pub chat_id: Option<String>,
    pub tool: String,
    pub args_json: String,
    pub tier: String,
    pub confirmed: i64,
    pub status: String,
    pub error: Option<String>,
    pub duration_ms: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpCall {
    pub id: String,
    pub client: String,
    pub chat_id: Option<String>,
    pub tool: String,
    pub args: Value,
    pub tier: String,
    pub confirmed: bool,
    pub status: String,
    pub error: Option<String>,
    pub duration_ms: i64,
    pub created_at: String,
}

impl From<CallRow> for McpCall {
    fn from(r: CallRow) -> Self {
        Self {
            args: serde_json::from_str(&r.args_json).unwrap_or(Value::Null),
            id: r.id,
            client: r.client,
            chat_id: r.chat_id,
            tool: r.tool,
            tier: r.tier,
            confirmed: r.confirmed != 0,
            status: r.status,
            error: r.error,
            duration_ms: r.duration_ms,
            created_at: r.created_at,
        }
    }
}

/// `frontdoor:<chat_id>` -> the chat id.
pub fn chat_of(client: &str) -> Option<String> {
    client.strip_prefix(FRONTDOOR_PREFIX).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Client identity from the `X-Workbench-Client` header value.
pub fn client_from_header(value: Option<&str>) -> String {
    match value.map(str::trim) {
        Some(v) if chat_of(v).is_some() => v.to_string(),
        _ => "external".to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn log_call(
    pool: &SqlitePool,
    client: &str,
    tool: &str,
    args: &Value,
    tier: &str,
    confirmed: bool,
    status: &str,
    error: Option<&str>,
    duration_ms: i64,
) {
    let res = sqlx::query(
        "INSERT INTO mcp_calls (id, client, chat_id, tool, args_json, tier, confirmed, status, error, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(client)
    .bind(chat_of(client))
    .bind(tool)
    .bind(serde_json::to_string(args).unwrap_or_else(|_| "null".into()))
    .bind(tier)
    .bind(confirmed as i64)
    .bind(status)
    .bind(error)
    .bind(duration_ms)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await;
    if let Err(e) = res {
        tracing::warn!(error = ?e, "failed to write mcp_calls row");
    }
}

/// Creates (or re-uses an identical, still pending) confirmation for an outward call.
pub async fn create(
    pool: &SqlitePool,
    tool: &str,
    args: &Value,
    summary: &str,
    client: &str,
) -> sqlx::Result<ConfirmationRow> {
    let args_json = serde_json::to_string(args).unwrap_or_else(|_| "null".into());
    let existing: Vec<ConfirmationRow> = sqlx::query_as(
        "SELECT * FROM mcp_confirmations WHERE status = 'pending' AND tool = ? AND args_json = ? AND client = ?",
    )
    .bind(tool)
    .bind(&args_json)
    .bind(client)
    .fetch_all(pool)
    .await?;
    if let Some(row) = existing.into_iter().find(|r| !r.is_expired()) {
        return Ok(row);
    }
    let now = Utc::now();
    let row = ConfirmationRow {
        token: Uuid::new_v4().to_string(),
        tool: tool.to_string(),
        args_json,
        summary: summary.to_string(),
        client: client.to_string(),
        chat_id: chat_of(client),
        status: "pending".into(),
        created_at: now.to_rfc3339(),
        expires_at: (now + Duration::minutes(TOKEN_TTL_MINUTES)).to_rfc3339(),
        risk_level: None,
        risk_confidence: None,
    };
    sqlx::query(
        "INSERT INTO mcp_confirmations (token, tool, args_json, summary, client, chat_id, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    )
    .bind(&row.token)
    .bind(&row.tool)
    .bind(&row.args_json)
    .bind(&row.summary)
    .bind(&row.client)
    .bind(&row.chat_id)
    .bind(&row.created_at)
    .bind(&row.expires_at)
    .execute(pool)
    .await?;
    // Score the risk in the background: never delays the MCP response.
    let (p, token, tool, args, summary) = (pool.clone(), row.token.clone(), row.tool.clone(), args.clone(), row.summary.clone());
    tokio::spawn(async move { score_risk(&p, &token, &tool, &args, &summary).await });
    Ok(row)
}

const RISK_LEVELS: [&str; 5] = [
    "harmless, read-like, changes nothing",
    "local and easy to undo",
    "visible to other people but reversible (a comment, a Slack message, a review)",
    "hard to reverse (a merge, a settings change, starting a coordinator, bypassing permissions)",
    "touches production, payments, or every tenant/customer",
];

fn risk_question() -> Value {
    jev::score(
        "How risky is it to approve this action that an AI agent wants to run on the developer's behalf? Judge the tool, its summary and its arguments.",
        &RISK_LEVELS,
    )
}

/// Deterministic minimum level: merges and settings changes are never below 3.
pub fn risk_floor(tool: &str, args: &Value) -> Option<f64> {
    match tool {
        "settings_update" => Some(3.0),
        "pr_act" if args.get("action").and_then(Value::as_str) == Some("merge") => Some(3.0),
        _ => None,
    }
}

/// Combines the jev score (level, confidence) with the floor. `None` when there is neither.
pub fn apply_risk_floor(scored: Option<(f64, f64)>, floor: Option<f64>) -> Option<(f64, Option<f64>)> {
    match (scored, floor) {
        (Some((l, c)), Some(f)) => Some((l.max(f), Some(c))),
        (Some((l, c)), None) => Some((l.clamp(0.0, 4.0), Some(c))),
        (None, Some(f)) => Some((f, None)),
        (None, None) => None,
    }
}

async fn score_risk(pool: &SqlitePool, token: &str, tool: &str, args: &Value, summary: &str) {
    let state = serde_json::json!({ "tool": tool, "summary": summary, "args": args });
    let scored = jev::eval(pool, "mcp.confirm_risk", state, serde_json::json!({ "risk": risk_question() }), 3600)
        .await
        .ok()
        .and_then(|a| a.score("risk"));
    let Some((level, conf)) = apply_risk_floor(scored, risk_floor(tool, args)) else { return };
    let _ = sqlx::query("UPDATE mcp_confirmations SET risk_level = ?, risk_confidence = ? WHERE token = ?")
        .bind(level)
        .bind(conf)
        .bind(token)
        .execute(pool)
        .await;
}

pub async fn get(pool: &SqlitePool, token: &str) -> sqlx::Result<Option<ConfirmationRow>> {
    sqlx::query_as("SELECT * FROM mcp_confirmations WHERE token = ?").bind(token).fetch_optional(pool).await
}

/// Atomically moves a pending confirmation to `status`; `false` when somebody else got there first.
pub async fn claim(pool: &SqlitePool, token: &str, status: &str) -> sqlx::Result<bool> {
    let res = sqlx::query("UPDATE mcp_confirmations SET status = ? WHERE token = ? AND status = 'pending'")
        .bind(status)
        .bind(token)
        .execute(pool)
        .await?;
    Ok(res.rows_affected() == 1)
}

pub async fn set_status(pool: &SqlitePool, token: &str, status: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE mcp_confirmations SET status = ? WHERE token = ?").bind(status).bind(token).execute(pool).await?;
    Ok(())
}

/// Marks pending confirmations past their expiry as `expired`.
pub async fn expire_stale(pool: &SqlitePool) -> sqlx::Result<()> {
    let pending: Vec<ConfirmationRow> =
        sqlx::query_as("SELECT * FROM mcp_confirmations WHERE status = 'pending'").fetch_all(pool).await?;
    for r in pending.into_iter().filter(ConfirmationRow::is_expired) {
        claim(pool, &r.token, "expired").await?;
    }
    Ok(())
}

pub async fn list(pool: &SqlitePool, chat_id: Option<&str>, status: Option<&str>) -> sqlx::Result<Vec<Confirmation>> {
    expire_stale(pool).await?;
    let mut sql = String::from("SELECT * FROM mcp_confirmations WHERE 1=1");
    if chat_id.is_some() {
        sql.push_str(" AND chat_id = ?");
    }
    if status.is_some() {
        sql.push_str(" AND status = ?");
    }
    sql.push_str(" ORDER BY created_at DESC LIMIT 200");
    let mut q = sqlx::query_as::<_, ConfirmationRow>(&sql);
    if let Some(c) = chat_id {
        q = q.bind(c);
    }
    if let Some(s) = status {
        q = q.bind(s);
    }
    Ok(q.fetch_all(pool).await?.into_iter().map(Into::into).collect())
}

/// Stored `mcp_calls.status` for a `status` filter value (epic #1 D4):
/// `ok`, `error`, `denied`, `needs_confirmation`, and `pending` as an alias
/// of `needs_confirmation`. `None` for anything else.
pub fn call_status_filter(value: &str) -> Option<&'static str> {
    match value {
        "ok" => Some("ok"),
        "error" => Some("error"),
        "denied" => Some("denied"),
        "needs_confirmation" | "pending" => Some("needs_confirmation"),
        _ => None,
    }
}

pub async fn list_calls(
    pool: &SqlitePool,
    limit: i64,
    client: Option<&str>,
    chat_id: Option<&str>,
    status: Option<&str>,
) -> sqlx::Result<Vec<McpCall>> {
    let mut sql = String::from("SELECT * FROM mcp_calls WHERE 1=1");
    if client.is_some() {
        sql.push_str(" AND client = ?");
    }
    if chat_id.is_some() {
        sql.push_str(" AND chat_id = ?");
    }
    if status.is_some() {
        sql.push_str(" AND status = ?");
    }
    sql.push_str(" ORDER BY created_at DESC LIMIT ?");
    let mut q = sqlx::query_as::<_, CallRow>(&sql);
    if let Some(c) = client {
        q = q.bind(c);
    }
    if let Some(c) = chat_id {
        q = q.bind(c);
    }
    if let Some(s) = status {
        q = q.bind(s);
    }
    Ok(q.bind(limit.clamp(1, 500)).fetch_all(pool).await?.into_iter().map(Into::into).collect())
}

#[cfg(test)]
mod risk_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn floor_for_merge_and_settings() {
        assert_eq!(risk_floor("settings_update", &json!({})), Some(3.0));
        assert_eq!(risk_floor("pr_act", &json!({"action": "merge"})), Some(3.0));
        assert_eq!(risk_floor("pr_act", &json!({"action": "comment"})), None);
        assert_eq!(risk_floor("slack_send", &json!({})), None);
    }

    #[test]
    fn floor_raises_but_never_lowers() {
        assert_eq!(apply_risk_floor(Some((1.2, 0.8)), Some(3.0)), Some((3.0, Some(0.8))));
        assert_eq!(apply_risk_floor(Some((3.6, 0.8)), Some(3.0)), Some((3.6, Some(0.8))));
        assert_eq!(apply_risk_floor(Some((2.0, 0.7)), None), Some((2.0, Some(0.7))));
        assert_eq!(apply_risk_floor(None, Some(3.0)), Some((3.0, None)));
        assert_eq!(apply_risk_floor(None, None), None);
    }

    #[test]
    fn question_has_five_levels() {
        assert_eq!(risk_question()["criteria"].as_array().unwrap().len(), 5);
    }
}
