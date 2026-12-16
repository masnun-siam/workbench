//! Slack actions beyond send/react: mark read, drafts, edit/delete of sent messages, and
//! one-off "send later" messages posted by the scheduler loop.

use std::io::Write;

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::{models::SlackSendLogRecord, services::slack::run_slackcli_json, state::AppState};

/// A scheduled send due more than this long ago (the daemon was down) is marked missed
/// instead of posting a stale message.
pub const MISSED_AFTER_MINUTES: i64 = 6 * 60;

fn ts_value(ts: &str) -> Option<f64> {
    ts.trim().trim_start_matches('p').parse::<f64>().ok()
}

/// A temp file holding `text`, for `--message-file` (long text on argv is fragile).
fn text_file(text: &str) -> anyhow::Result<NamedTempFile> {
    let mut f = NamedTempFile::new()?;
    f.write_all(text.as_bytes())?;
    f.flush()?;
    Ok(f)
}

// ---------------------------------------------------------------- mark read

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MarkReadResult {
    pub channel_id: String,
    pub ts: String,
    /// The read cursor was already past `ts`: it was put back, so nothing newer became unread.
    pub kept_newer_cursor: bool,
}

/// Whether moving the read cursor from `previous` to `ts` moved it backwards.
pub fn cursor_moved_back(previous: Option<&str>, ts: &str) -> bool {
    match (previous.and_then(ts_value), ts_value(ts)) {
        (Some(prev), Some(new)) => prev > new,
        _ => false,
    }
}

/// Marks a conversation read up to `ts`. slackcli sets the cursor even when that moves it
/// back, so when the previous cursor was newer it is restored right away.
pub async fn mark_read(channel: &str, ts: &str) -> anyhow::Result<MarkReadResult> {
    let v = run_slackcli_json(&["conversations", "mark-read", channel, "--ts", ts, "--yes", "--json"]).await?;
    let channel_id = v.get("channel_id").and_then(Value::as_str).unwrap_or(channel).to_string();
    let previous = v.get("previous_last_read").and_then(Value::as_str).map(str::to_string);
    let kept_newer_cursor = cursor_moved_back(previous.as_deref(), ts);
    if kept_newer_cursor {
        let prev = previous.unwrap_or_default();
        run_slackcli_json(&["conversations", "mark-read", &channel_id, "--ts", &prev, "--yes", "--json"]).await?;
    }
    Ok(MarkReadResult { channel_id, ts: ts.to_string(), kept_newer_cursor })
}

// ---------------------------------------------------------------- drafts

/// Creates an unsent draft in the Slack composer (browser auth only) and logs it in the
/// send history with status `drafted`.
pub async fn create_draft(
    pool: &SqlitePool,
    recipient_id: &str,
    recipient_label: &str,
    body: &str,
    thread_ts: Option<&str>,
    template_id: Option<String>,
) -> anyhow::Result<SlackSendLogRecord> {
    let file = text_file(body)?;
    let path = file.path().to_string_lossy().to_string();
    let mut args = vec!["messages", "draft", "--recipient-id", recipient_id, "--message-file", &path, "--json"];
    if let Some(t) = thread_ts.filter(|t| !t.trim().is_empty()) {
        args.extend(["--thread-ts", t]);
    }
    let v = run_slackcli_json(&args).await?;
    let channel_id = v.get("channel_id").and_then(Value::as_str).map(str::to_string);
    let now = Utc::now().to_rfc3339();
    let id = Uuid::new_v4().to_string();
    let thread = thread_ts.filter(|t| !t.trim().is_empty()).map(str::to_string);
    sqlx::query(
        "INSERT INTO slack_send_log (id, request_id, template_id, recipient_id, recipient_label, body, permalink, status, error_text, sent_at, channel_id, ts, thread_ts)
         VALUES (?, NULL, ?, ?, ?, ?, NULL, 'drafted', NULL, ?, ?, NULL, ?)",
    )
    .bind(&id)
    .bind(&template_id)
    .bind(recipient_id)
    .bind(recipient_label)
    .bind(body)
    .bind(&now)
    .bind(&channel_id)
    .bind(&thread)
    .execute(pool)
    .await?;
    Ok(SlackSendLogRecord {
        id,
        request_id: None,
        template_id,
        recipient_id: recipient_id.to_string(),
        recipient_label: recipient_label.to_string(),
        body: body.to_string(),
        permalink: None,
        status: "drafted".into(),
        error_text: None,
        sent_at: now,
        channel_id,
        ts: None,
        thread_ts: thread,
        edited_at: None,
        deleted_at: None,
    })
}

// ---------------------------------------------------------------- edit / delete

async fn sent_message(pool: &SqlitePool, id: &str) -> anyhow::Result<(SlackSendLogRecord, String, String)> {
    let rec: SlackSendLogRecord = sqlx::query_as("SELECT * FROM slack_send_log WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| anyhow::anyhow!("No sent message with id {id}"))?;
    if rec.status != "sent" || rec.deleted_at.is_some() {
        anyhow::bail!("Only a sent message that still exists can be changed");
    }
    let (Some(ch), Some(ts)) = (rec.channel_id.clone(), rec.ts.clone()) else {
        anyhow::bail!("This message was sent before Workbench kept its channel and timestamp");
    };
    Ok((rec, ch, ts))
}

/// Replaces the text of a message sent through Workbench.
pub async fn edit_sent(pool: &SqlitePool, id: &str, body: &str) -> anyhow::Result<SlackSendLogRecord> {
    if body.trim().is_empty() {
        anyhow::bail!("Message body cannot be empty");
    }
    let (mut rec, ch, ts) = sent_message(pool, id).await?;
    let file = text_file(body)?;
    let path = file.path().to_string_lossy().to_string();
    run_slackcli_json(&["messages", "edit", "--channel-id", &ch, "--timestamp", &ts, "--message-file", &path, "--json"])
        .await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE slack_send_log SET body = ?, edited_at = ? WHERE id = ?")
        .bind(body)
        .bind(&now)
        .bind(id)
        .execute(pool)
        .await?;
    rec.body = body.to_string();
    rec.edited_at = Some(now);
    Ok(rec)
}

/// Deletes a message sent through Workbench (already-deleted counts as done).
pub async fn delete_sent(pool: &SqlitePool, id: &str) -> anyhow::Result<SlackSendLogRecord> {
    let (mut rec, ch, ts) = sent_message(pool, id).await?;
    run_slackcli_json(&["messages", "delete", "--channel-id", &ch, "--timestamp", &ts, "--yes", "--json"]).await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE slack_send_log SET deleted_at = ? WHERE id = ?")
        .bind(&now)
        .bind(id)
        .execute(pool)
        .await?;
    rec.deleted_at = Some(now);
    Ok(rec)
}

// ---------------------------------------------------------------- send later

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ScheduledSend {
    pub id: String,
    pub recipient_id: String,
    pub recipient_label: String,
    pub body: String,
    pub thread_ts: Option<String>,
    pub post_at: String,
    pub status: String,
    pub send_log_id: Option<String>,
    pub error_text: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// `post_at` as RFC 3339 (any offset) or a relative "45m" / "2h" / "1d" / "1h30m".
pub fn parse_post_at(raw: &str, now: DateTime<Utc>) -> anyhow::Result<DateTime<Utc>> {
    let s = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(dt.with_timezone(&Utc));
    }
    let mut total = 0i64;
    let mut num = String::new();
    for c in s.chars() {
        if c.is_ascii_digit() {
            num.push(c);
            continue;
        }
        let n: i64 = num.parse().map_err(|_| anyhow::anyhow!("Invalid time '{s}'"))?;
        num.clear();
        total += match c {
            'm' => n,
            'h' => n * 60,
            'd' => n * 24 * 60,
            _ => anyhow::bail!("Invalid time '{s}': use RFC 3339 or a duration like 45m, 2h, 1d"),
        };
    }
    if !num.is_empty() || total == 0 {
        anyhow::bail!("Invalid time '{s}': use RFC 3339 or a duration like 45m, 2h, 1d");
    }
    Ok(now + ChronoDuration::minutes(total))
}

pub async fn create_scheduled(
    pool: &SqlitePool,
    recipient_id: &str,
    recipient_label: &str,
    body: &str,
    thread_ts: Option<&str>,
    post_at: DateTime<Utc>,
) -> anyhow::Result<ScheduledSend> {
    if post_at <= Utc::now() {
        anyhow::bail!("The send time must be in the future");
    }
    if post_at > Utc::now() + ChronoDuration::days(120) {
        anyhow::bail!("The send time must be within 120 days");
    }
    let now = Utc::now().to_rfc3339();
    let rec = ScheduledSend {
        id: Uuid::new_v4().to_string(),
        recipient_id: recipient_id.to_string(),
        recipient_label: recipient_label.to_string(),
        body: body.to_string(),
        thread_ts: thread_ts.filter(|t| !t.trim().is_empty()).map(str::to_string),
        post_at: post_at.to_rfc3339(),
        status: "pending".into(),
        send_log_id: None,
        error_text: None,
        created_at: now.clone(),
        updated_at: now,
    };
    sqlx::query(
        "INSERT INTO slack_scheduled_sends (id, recipient_id, recipient_label, body, thread_ts, post_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    )
    .bind(&rec.id)
    .bind(&rec.recipient_id)
    .bind(&rec.recipient_label)
    .bind(&rec.body)
    .bind(&rec.thread_ts)
    .bind(&rec.post_at)
    .bind(&rec.created_at)
    .bind(&rec.updated_at)
    .execute(pool)
    .await?;
    Ok(rec)
}

/// Pending sends first (soonest first), then the 20 most recent finished ones.
pub async fn list_scheduled(pool: &SqlitePool) -> anyhow::Result<Vec<ScheduledSend>> {
    let mut rows: Vec<ScheduledSend> =
        sqlx::query_as("SELECT * FROM slack_scheduled_sends WHERE status IN ('pending','sending') ORDER BY post_at ASC")
            .fetch_all(pool)
            .await?;
    let done: Vec<ScheduledSend> = sqlx::query_as(
        "SELECT * FROM slack_scheduled_sends WHERE status NOT IN ('pending','sending') ORDER BY updated_at DESC LIMIT 20",
    )
    .fetch_all(pool)
    .await?;
    rows.extend(done);
    Ok(rows)
}

/// Cancels a pending send. Returns false when it is no longer pending.
pub async fn cancel_scheduled(pool: &SqlitePool, id: &str) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE slack_scheduled_sends SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'")
        .bind(Utc::now().to_rfc3339())
        .bind(id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected() == 1)
}

/// Posts every pending send whose time has come. Each row is claimed (pending → sending)
/// before posting so two ticks never post it twice; the send uses the row id as its request id.
pub async fn deliver_due(state: &AppState) -> anyhow::Result<usize> {
    let now = Utc::now();
    let due: Vec<ScheduledSend> =
        sqlx::query_as("SELECT * FROM slack_scheduled_sends WHERE status = 'pending' AND post_at <= ?")
            .bind(now.to_rfc3339())
            .fetch_all(&state.pool)
            .await?;
    let mut posted = 0;
    for s in due {
        let late = DateTime::parse_from_rfc3339(&s.post_at)
            .map(|t| now - t.with_timezone(&Utc) > ChronoDuration::minutes(MISSED_AFTER_MINUTES))
            .unwrap_or(false);
        let next = if late { "missed" } else { "sending" };
        let claimed = sqlx::query("UPDATE slack_scheduled_sends SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
            .bind(next)
            .bind(now.to_rfc3339())
            .bind(&s.id)
            .execute(&state.pool)
            .await?
            .rows_affected()
            == 1;
        if !claimed || late {
            continue;
        }
        let res = state
            .slack
            .send_once(
                &state.pool,
                Some(format!("later:{}", s.id)),
                None,
                s.recipient_id.clone(),
                s.recipient_label.clone(),
                s.body.clone(),
                s.thread_ts.clone(),
            )
            .await;
        let (status, log_id, err) = match res {
            Ok(log) if log.status == "sent" => ("sent", Some(log.id), None),
            Ok(log) => ("failed", Some(log.id), log.error_text),
            Err(e) => ("failed", None, Some(e.to_string())),
        };
        if status == "sent" {
            posted += 1;
        }
        sqlx::query("UPDATE slack_scheduled_sends SET status = ?, send_log_id = ?, error_text = ?, updated_at = ? WHERE id = ?")
            .bind(status)
            .bind(&log_id)
            .bind(&err)
            .bind(Utc::now().to_rfc3339())
            .bind(&s.id)
            .execute(&state.pool)
            .await?;
    }
    Ok(posted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use tempfile::TempDir;

    #[test]
    fn slackcli_error_text_reads_the_json_error_line() {
        use crate::services::slack::slackcli_error_text;
        let stderr = "progress...\n{\"error\":{\"code\":\"not_in_channel\",\"message\":\"You are not in that channel\",\"hint\":\"Join it first\",\"retryable\":false}}\n";
        assert_eq!(slackcli_error_text(stderr), "You are not in that channel (Join it first)");
        let no_hint = r#"{"error":{"code":"x","message":"Boom","retryable":true}}"#;
        assert_eq!(slackcli_error_text(no_hint), "Boom");
        assert_eq!(slackcli_error_text("  plain failure \n"), "plain failure");
    }

    #[test]
    fn cursor_moved_back_only_when_previous_is_newer() {
        assert!(cursor_moved_back(Some("1700000100.000200"), "1700000000.000100"));
        assert!(!cursor_moved_back(Some("1700000000.000100"), "1700000100.000200"));
        assert!(!cursor_moved_back(None, "1700000000.000100"));
        assert!(!cursor_moved_back(Some("1700000000.000100"), "1700000000.000100"));
    }

    #[test]
    fn parse_post_at_accepts_rfc3339_and_durations() {
        let now = Utc.with_ymd_and_hms(2026, 12, 15, 10, 0, 0).unwrap();
        assert_eq!(parse_post_at("2026-12-15T18:30:00+06:00", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 15, 12, 30, 0).unwrap());
        assert_eq!(parse_post_at("45m", now).unwrap(), now + ChronoDuration::minutes(45));
        assert_eq!(parse_post_at("1h30m", now).unwrap(), now + ChronoDuration::minutes(90));
        assert_eq!(parse_post_at("2d", now).unwrap(), now + ChronoDuration::days(2));
        for bad in ["", "soon", "10", "5s", "0m"] {
            assert!(parse_post_at(bad, now).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn scheduled_send_create_list_cancel() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        let at = Utc::now() + ChronoDuration::hours(1);
        let s = create_scheduled(&pool, "C1", "#general", "hi", None, at).await.unwrap();
        assert_eq!(s.status, "pending");
        assert!(create_scheduled(&pool, "C1", "#general", "hi", None, Utc::now() - ChronoDuration::minutes(1)).await.is_err());
        let list = list_scheduled(&pool).await.unwrap();
        assert_eq!(list.len(), 1);
        assert!(cancel_scheduled(&pool, &s.id).await.unwrap());
        assert!(!cancel_scheduled(&pool, &s.id).await.unwrap());
        assert_eq!(list_scheduled(&pool).await.unwrap()[0].status, "cancelled");
    }
}
