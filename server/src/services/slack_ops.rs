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

// ---------------------------------------------------------------- saved for later

/// One "Saved for later" (to-do) message.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SavedItem {
    pub channel_id: String,
    pub channel_name: String,
    pub ts: String,
    pub text: String,
    /// Unix seconds.
    pub date_saved: i64,
    /// Unix seconds, when a due date is set.
    pub date_due: Option<i64>,
}

/// `slackcli saved list --json` (`{item_count, items:[{type, channel_id, channel_name,
/// message:{ts,text}, date_saved, todo_state, date_due?}]}`). Only message items are kept.
pub fn parse_saved_list(val: &Value) -> Vec<SavedItem> {
    let Some(arr) = val.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|i| {
            if i.get("type").and_then(Value::as_str).is_some_and(|t| t != "message") {
                return None;
            }
            let channel_id = i.get("channel_id").and_then(Value::as_str)?.to_string();
            let ts = i.pointer("/message/ts").and_then(Value::as_str)?.to_string();
            let channel_name = i
                .get("channel_name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&channel_id)
                .to_string();
            Some(SavedItem {
                text: i.pointer("/message/text").and_then(Value::as_str).unwrap_or("").to_string(),
                date_saved: i.get("date_saved").and_then(Value::as_i64).unwrap_or(0),
                date_due: i.get("date_due").and_then(Value::as_i64).filter(|d| *d > 0),
                channel_id,
                channel_name,
                ts,
            })
        })
        .collect()
}

/// The to-do items on the Later list. An empty list prints nothing on stdout, which is an
/// empty result, not an error.
pub async fn saved_list_todo() -> anyhow::Result<Vec<SavedItem>> {
    let v = crate::services::slack::run_slackcli_json_opt(&["saved", "list", "--state", "to_do", "--json"]).await?;
    Ok(v.map(|v| parse_saved_list(&v)).unwrap_or_default())
}

/// Adds a message to the Later list (optionally due at `due`, e.g. "2026-10-12 09:50").
pub async fn saved_add(channel: &str, ts: &str, due: Option<&str>) -> anyhow::Result<Value> {
    let mut args = vec!["saved", "add", "--channel-id", channel, "--timestamp", ts, "--json"];
    if let Some(d) = due.map(str::trim).filter(|d| !d.is_empty()) {
        args.extend(["--due", d]);
    }
    let v = run_slackcli_json(&args).await;
    invalidate_saved_cache();
    v
}

/// Marks a Later item completed.
pub async fn saved_complete(channel: &str, ts: &str) -> anyhow::Result<Value> {
    let v = run_slackcli_json(&["saved", "complete", "--channel-id", channel, "--timestamp", ts, "--json"]).await;
    invalidate_saved_cache();
    v
}

const SAVED_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(120);
type SavedCache = Option<(std::time::Instant, Vec<SavedItem>)>;

fn saved_cache() -> &'static std::sync::Mutex<SavedCache> {
    static C: std::sync::OnceLock<std::sync::Mutex<SavedCache>> = std::sync::OnceLock::new();
    C.get_or_init(|| std::sync::Mutex::new(None))
}

fn invalidate_saved_cache() {
    if let Ok(mut c) = saved_cache().lock() {
        *c = None;
    }
}

/// Fail-soft, cached (about 2 minutes) list for the attention inbox: a slackcli error is
/// logged and cached as "no items" so a broken CLI is not called on every refresh.
async fn saved_todo_cached() -> Vec<SavedItem> {
    if let Ok(c) = saved_cache().lock() {
        if let Some((at, items)) = c.as_ref() {
            if at.elapsed() < SAVED_CACHE_TTL {
                return items.clone();
            }
        }
    }
    let items = match saved_list_todo().await {
        Ok(items) => items,
        Err(e) => {
            tracing::warn!("slack saved list failed: {e}");
            Vec::new()
        }
    };
    if let Ok(mut c) = saved_cache().lock() {
        *c = Some((std::time::Instant::now(), items.clone()));
    }
    items
}

/// Slack Later to-dos as attention items.
pub async fn saved_attention_items(pool: &SqlitePool) -> Vec<crate::services::attention::AttentionItem> {
    // Unit tests must not talk to the real slackcli.
    if cfg!(test) {
        return Vec::new();
    }
    let items = saved_todo_cached().await;
    if items.is_empty() {
        return Vec::new();
    }
    let origin = crate::services::slack_sweep::workspace_origin(pool).await;
    items.iter().map(|i| saved_attention_item(i, origin.as_deref())).collect()
}

pub fn saved_attention_item(i: &SavedItem, origin: Option<&str>) -> crate::services::attention::AttentionItem {
    use crate::services::attention::{clip, AttentionItem};
    let place = if i.channel_name.starts_with(['C', 'D', 'G']) && i.channel_name == i.channel_id {
        "a conversation".to_string()
    } else {
        format!("#{}", i.channel_name.trim_start_matches('#'))
    };
    let text = clip(&i.text, 100);
    AttentionItem {
        key: format!("slack_saved:{}:{}", i.channel_id, i.ts),
        kind: "slack_saved".to_string(),
        severity: "info".to_string(),
        notify: false,
        title: if text.is_empty() { format!("Slack Later · {place}") } else { format!("Slack Later · {place}: {text}") },
        subtitle: match i.date_due {
            Some(d) => format!("Saved for later, due {}", DateTime::from_timestamp(d, 0).map(|t| t.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default()),
            None => "Saved for later".to_string(),
        },
        timestamp: DateTime::from_timestamp(i.date_saved, 0).unwrap_or_else(Utc::now).to_rfc3339(),
        project_id: None,
        project_name: None,
        run_id: None,
        pr_number: None,
        pr_url: origin.map(|o| crate::services::slack_sweep::build_permalink(o, &i.channel_id, &i.ts, None)),
        task_id: None,
        token: None,
        chat_id: None,
        snoozed_until: None,
        dismissed: false,
    }
}

// ---------- Canvases (read only) ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackCanvas {
    pub id: String,
    pub title: String,
    pub edited_at: Option<i64>,
    pub permalink: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackCanvasContent {
    pub id: String,
    pub title: String,
    pub markdown: String,
}

/// `canvas list --json` (`{canvas_count, canvases:[{id,title,created,edit_timestamp,user,editors,size,permalink}]}`).
pub fn parse_canvas_list(v: &Value) -> Vec<SlackCanvas> {
    v.get("canvases")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| {
                    let id = c.get("id").and_then(Value::as_str)?.to_string();
                    Some(SlackCanvas {
                        title: c.get("title").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).unwrap_or("Untitled canvas").to_string(),
                        edited_at: c.get("edit_timestamp").and_then(Value::as_i64),
                        permalink: c.get("permalink").and_then(Value::as_str).map(str::to_string),
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `canvas read --json` (`{id,title,...,markdown}`).
pub fn parse_canvas_read(requested: &str, v: &Value) -> SlackCanvasContent {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    SlackCanvasContent {
        id: v.get("id").and_then(Value::as_str).unwrap_or(requested).to_string(),
        title: s("title"),
        markdown: s("markdown"),
    }
}

pub async fn canvas_list(channel: Option<&str>) -> anyhow::Result<Vec<SlackCanvas>> {
    let mut args = vec!["canvas", "list", "--limit", "50", "--json"];
    if let Some(c) = channel.map(str::trim).filter(|c| !c.is_empty()) {
        args.extend(["--channel", c]);
    }
    Ok(crate::services::slack::run_slackcli_json_opt(&args).await?.map(|v| parse_canvas_list(&v)).unwrap_or_default())
}

pub async fn canvas_read(id: &str) -> anyhow::Result<SlackCanvasContent> {
    let v = run_slackcli_json(&["canvas", "read", id, "--json"]).await?;
    Ok(parse_canvas_read(id, &v))
}

// ---------- Workspaces ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackWorkspace {
    pub id: String,
    pub name: String,
    pub auth_type: String,
    pub is_default: bool,
}

/// `auth list --json` (`{default, workspaces:[{profile, workspace_id, workspace_name, auth_type,
/// is_default, ...}]}`). Whitelists four keys: stored profiles can carry token fields that must
/// never reach the UI.
pub fn parse_workspaces(v: &Value) -> Vec<SlackWorkspace> {
    v.get("workspaces")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|w| {
                    let id = w.get("workspace_id").and_then(Value::as_str)?.to_string();
                    let st = |k: &str| w.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                    Some(SlackWorkspace {
                        name: st("workspace_name"),
                        auth_type: st("auth_type"),
                        is_default: w.get("is_default").and_then(Value::as_bool).unwrap_or(false),
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Lists stored workspaces. Runs without the workspace override: this is the picker's source.
pub async fn list_workspaces() -> anyhow::Result<Vec<SlackWorkspace>> {
    let v = run_slackcli_json(&["auth", "list", "--json"]).await?;
    Ok(parse_workspaces(&v))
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

    #[test]
    fn saved_list_parses_message_items() {
        let v = serde_json::json!({"item_count":2,"items":[
            {"type":"message","channel_id":"C1","channel_name":"dev","message":{"ts":"1.5","text":"hi"},"date_saved":100,"todo_state":"to_do"},
            {"type":"message","channel_id":"D1","channel_name":"D1","message":{"ts":"2.5"},"date_saved":200,"date_due":300},
            {"type":"file","channel_id":"C2","message":{"ts":"3.5"}},
            {"type":"message","channel_id":"C3"}
        ]});
        let items = parse_saved_list(&v);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].channel_name, "dev");
        assert_eq!(items[0].date_due, None);
        assert_eq!(items[1].date_due, Some(300));
        assert!(parse_saved_list(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn saved_attention_item_shape() {
        let it = SavedItem { channel_id: "C1".into(), channel_name: "dev".into(), ts: "1700000000.000100".into(), text: "ship  it".into(), date_saved: 1700000100, date_due: None };
        let a = saved_attention_item(&it, Some("https://x.slack.com"));
        assert_eq!(a.key, "slack_saved:C1:1700000000.000100");
        assert_eq!(a.kind, "slack_saved");
        assert_eq!(a.title, "Slack Later · #dev: ship it");
        assert_eq!(a.pr_url.as_deref(), Some("https://x.slack.com/archives/C1/p1700000000000100"));
        assert!(saved_attention_item(&it, None).pr_url.is_none());
    }

    #[test]
    fn canvas_list_parses_and_defaults_titles() {
        let v = serde_json::json!({"canvas_count":2,"canvases":[
            {"id":"F1","title":" Plan ","created":1,"edit_timestamp":5,"user":"U1","editors":[],"size":3,"permalink":"https://x/F1"},
            {"id":"F2","title":""},{"title":"no id"}]});
        let c = parse_canvas_list(&v);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0], SlackCanvas { id: "F1".into(), title: "Plan".into(), edited_at: Some(5), permalink: Some("https://x/F1".into()) });
        assert_eq!(c[1].title, "Untitled canvas");
        assert!(parse_canvas_list(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn canvas_read_parses() {
        let v = serde_json::json!({"id":"F1","title":"Plan","markdown":"# Hi\n","size":1});
        let c = parse_canvas_read("Fx", &v);
        assert_eq!((c.id.as_str(), c.title.as_str(), c.markdown.as_str()), ("F1", "Plan", "# Hi\n"));
        assert_eq!(parse_canvas_read("Fx", &serde_json::json!({})).id, "Fx");
    }

    #[test]
    fn workspaces_whitelist_keys_and_drop_tokens() {
        let v = serde_json::json!({"default":"acme","workspaces":[
            {"profile":"acme","workspace_id":"T1","workspace_name":"Acme","auth_type":"browser","is_default":true,
             "secret_backend":"keychain","token":"xoxc-SECRET","cookie":"xoxd-SECRET","email":"a@b.c"},
            {"workspace_id":"T2","workspace_name":"Beta","auth_type":"standard","is_default":false}]});
        let w = parse_workspaces(&v);
        assert_eq!(w.len(), 2);
        assert!(w[0].is_default && w[0].id == "T1" && w[0].name == "Acme" && w[0].auth_type == "browser");
        let out = serde_json::to_string(&w).unwrap();
        assert!(!out.contains("SECRET") && !out.contains("token") && !out.contains("a@b.c"));
        let keys: Vec<_> = serde_json::to_value(&w[0]).unwrap().as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys.len(), 4);
    }
}
