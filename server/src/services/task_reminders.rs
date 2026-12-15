//! Time-of-day reminders on tsk tasks (`task_reminders`, migration 0024).
//!
//! tsk only stores a due day, so Workbench owns reminders. A reminder whose `remind_at`
//! has passed becomes a `tsk_reminder` attention item (`notify: true`, key `reminder:<id>`),
//! so the existing SSE alerts, dismiss and snooze work unchanged on web and Android.

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::Serialize;
use sqlx::SqlitePool;

use crate::services::{attention::AttentionItem, tsk};

/// Due reminders stay in the inbox this long unless dismissed first.
const DUE_WINDOW_DAYS: i64 = 7;
/// Reminders older than this are deleted.
const RETAIN_DAYS: i64 = 30;
/// Small grace so "now" from a slow client is not refused as past.
const PAST_GRACE_SECS: i64 = 60;
const MAX_NOTE: usize = 300;

#[derive(Debug, Clone, Serialize)]
pub struct Reminder {
    pub id: String,
    pub task_id: String,
    pub task_number: Option<i64>,
    pub task_title: String,
    pub project: Option<String>,
    pub remind_at: String,
    pub note: String,
    pub created_at: String,
    /// `scheduled` | `due` | `snoozed` | `done` (dismissed in the inbox).
    pub state: String,
    pub snoozed_until: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct ReminderRow {
    id: String,
    task_id: String,
    task_number: Option<i64>,
    task_title: String,
    project: Option<String>,
    remind_at: String,
    note: String,
    created_at: String,
    dismissed_at: Option<String>,
    snoozed_until: Option<String>,
}

impl ReminderRow {
    fn into_reminder(self, now: DateTime<Utc>) -> Reminder {
        let at = parse_rfc3339(&self.remind_at);
        let snoozed = self
            .snoozed_until
            .as_deref()
            .and_then(parse_rfc3339)
            .filter(|t| *t > now)
            .map(|t| t.to_rfc3339());
        let state = if at.map(|t| t > now).unwrap_or(false) {
            "scheduled"
        } else if self.dismissed_at.is_some() {
            "done"
        } else if snoozed.is_some() {
            "snoozed"
        } else {
            "due"
        };
        Reminder {
            id: self.id,
            task_id: self.task_id,
            task_number: self.task_number,
            task_title: self.task_title,
            project: self.project,
            remind_at: self.remind_at,
            note: self.note,
            created_at: self.created_at,
            state: state.to_string(),
            snoozed_until: snoozed,
        }
    }
}

/// One fixed format (`2026-12-15T09:00:00Z`) so SQL string comparison orders correctly.
fn ts(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn parse_rfc3339(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc))
}

/// Parses a reminder time: an RFC 3339 timestamp (with offset), or a relative
/// offset from now such as `30m`, `2h`, `1d` or `1w`.
pub fn parse_when(input: &str, now: DateTime<Utc>) -> anyhow::Result<DateTime<Utc>> {
    let s = input.trim();
    if s.is_empty() {
        anyhow::bail!("'remind_at' is required");
    }
    if let Some(t) = parse_rfc3339(s) {
        return Ok(t);
    }
    let lower = s.to_ascii_lowercase();
    let lower = lower.strip_prefix("in ").unwrap_or(&lower).trim();
    let split = lower.find(|c: char| !c.is_ascii_digit()).unwrap_or(lower.len());
    let (num, unit) = lower.split_at(split);
    let n: i64 = num.parse().map_err(|_| bad_when(s))?;
    let d = match unit.trim() {
        "m" | "min" | "mins" | "minute" | "minutes" => Duration::minutes(n),
        "h" | "hr" | "hrs" | "hour" | "hours" => Duration::hours(n),
        "d" | "day" | "days" => Duration::days(n),
        "w" | "week" | "weeks" => Duration::weeks(n),
        _ => return Err(bad_when(s)),
    };
    if n <= 0 || n > 10_000 {
        return Err(bad_when(s));
    }
    Ok(now + d)
}

fn bad_when(s: &str) -> anyhow::Error {
    anyhow::anyhow!("invalid remind_at '{s}': use an RFC 3339 time (2026-12-16T09:00:00+06:00) or an offset like 30m, 2h, 1d")
}

const SELECT: &str = "SELECT r.id, r.task_id, r.task_number, r.task_title, r.project, r.remind_at, r.note, r.created_at,
        s.dismissed_at, s.snoozed_until
 FROM task_reminders r
 LEFT JOIN attention_state s ON s.item_key = 'reminder:' || r.id";

/// Creates a reminder for a task (number or UUID). The task must exist in tsk.
pub async fn create(pool: &SqlitePool, task: &str, remind_at: &str, note: Option<&str>) -> anyhow::Result<Reminder> {
    let now = Utc::now();
    let at = parse_when(remind_at, now)?;
    if at < now - Duration::seconds(PAST_GRACE_SECS) {
        anyhow::bail!("remind_at is in the past");
    }
    let t = tsk::get_task(task.trim()).await.map_err(|e| {
        if e.to_string().contains("unknown task") || e.to_string().contains("unknown-task") {
            anyhow::anyhow!("unknown-task: {}", task.trim())
        } else {
            e
        }
    })?;
    let task_id = t
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| task.trim().to_string());
    let number = t.get("number").and_then(|v| v.as_i64());
    let title = t.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let project = t.get("project").and_then(|v| v.as_str()).map(str::to_string);
    let note: String = note.unwrap_or("").trim().chars().take(MAX_NOTE).collect();
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO task_reminders (id, task_id, task_number, task_title, project, remind_at, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&task_id)
    .bind(number)
    .bind(&title)
    .bind(&project)
    .bind(ts(at))
    .bind(&note)
    .bind(ts(now))
    .execute(pool)
    .await?;
    get(pool, &id).await?.ok_or_else(|| anyhow::anyhow!("reminder vanished after insert"))
}

pub async fn get(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<Reminder>> {
    let row: Option<ReminderRow> = sqlx::query_as(&format!("{SELECT} WHERE r.id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|r| r.into_reminder(Utc::now())))
}

/// Reminders, soonest first. `task` filters by task number or UUID; dismissed
/// reminders are left out unless `include_done`.
pub async fn list(pool: &SqlitePool, task: Option<&str>, include_done: bool) -> anyhow::Result<Vec<Reminder>> {
    let task = task.map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<ReminderRow> = match task {
        Some(t) => {
            let t = t.trim_start_matches(['T', 't']);
            sqlx::query_as(&format!(
                "{SELECT} WHERE r.task_id = ? OR CAST(r.task_number AS TEXT) = ? ORDER BY r.remind_at ASC"
            ))
            .bind(t)
            .bind(t)
            .fetch_all(pool)
            .await?
        }
        None => sqlx::query_as(&format!("{SELECT} ORDER BY r.remind_at ASC LIMIT 500"))
            .fetch_all(pool)
            .await?,
    };
    let now = Utc::now();
    Ok(rows
        .into_iter()
        .map(|r| r.into_reminder(now))
        .filter(|r| include_done || r.state != "done")
        .collect())
}

/// Deletes a reminder. Returns false when there was none.
pub async fn delete(pool: &SqlitePool, id: &str) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM task_reminders WHERE id = ?").bind(id).execute(pool).await?;
    sqlx::query("DELETE FROM attention_state WHERE item_key = ?")
        .bind(format!("reminder:{id}"))
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

/// Due reminders as notifying attention items (fast tick). Also prunes old rows.
pub async fn attention_items(pool: &SqlitePool) -> Vec<AttentionItem> {
    let now = Utc::now();
    let _ = sqlx::query("DELETE FROM task_reminders WHERE remind_at < ?")
        .bind(ts(now - Duration::days(RETAIN_DAYS)))
        .execute(pool)
        .await;
    let rows: Vec<ReminderRow> = sqlx::query_as(&format!(
        "{SELECT} WHERE r.remind_at <= ? AND r.remind_at > ? ORDER BY r.remind_at DESC LIMIT 50"
    ))
    .bind(ts(now))
    .bind(ts(now - Duration::days(DUE_WINDOW_DAYS)))
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows.into_iter().map(|r| reminder_item(r.into_reminder(now))).collect()
}

fn reminder_item(r: Reminder) -> AttentionItem {
    let label = r.task_number.map(|n| format!("T{n}")).unwrap_or_else(|| "Task".to_string());
    let title = if r.task_title.is_empty() { label.clone() } else { format!("{label} · {}", r.task_title) };
    AttentionItem {
        key: format!("reminder:{}", r.id),
        kind: "tsk_reminder".to_string(),
        severity: "warning".to_string(),
        notify: true,
        title: format!("Reminder: {title}"),
        subtitle: if r.note.is_empty() { "Task reminder".to_string() } else { r.note },
        timestamp: r.remind_at,
        project_id: None,
        project_name: r.project.map(|p| p.rsplit('/').next().unwrap_or(&p).to_string()),
        run_id: None,
        pr_number: None,
        pr_url: None,
        task_id: Some(r.task_number.map(|n| n.to_string()).unwrap_or(r.task_id)),
        token: None,
        chat_id: None,
        snoozed_until: None,
        dismissed: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        parse_rfc3339("2026-12-15T10:00:00Z").unwrap()
    }

    #[test]
    fn parses_absolute_and_relative_times() {
        assert_eq!(
            parse_when("2026-12-16T09:00:00+06:00", now()).unwrap(),
            parse_rfc3339("2026-12-16T03:00:00Z").unwrap()
        );
        assert_eq!(parse_when("30m", now()).unwrap(), now() + Duration::minutes(30));
        assert_eq!(parse_when("in 2 hours", now()).unwrap(), now() + Duration::hours(2));
        assert_eq!(parse_when("1d", now()).unwrap(), now() + Duration::days(1));
        assert_eq!(parse_when("1W", now()).unwrap(), now() + Duration::weeks(1));
        for bad in ["", "soon", "0m", "-5m", "5y", "tomorrow"] {
            assert!(parse_when(bad, now()).is_err(), "{bad}");
        }
    }

    fn row(remind_at: &str, dismissed: bool, snoozed: Option<&str>) -> ReminderRow {
        ReminderRow {
            id: "r1".into(),
            task_id: "uuid".into(),
            task_number: Some(7),
            task_title: "Ship it".into(),
            project: Some("/x/workbench".into()),
            remind_at: remind_at.into(),
            note: String::new(),
            created_at: "2026-12-15T09:00:00Z".into(),
            dismissed_at: dismissed.then(|| "2026-12-15T09:30:00Z".to_string()),
            snoozed_until: snoozed.map(str::to_string),
        }
    }

    #[test]
    fn derives_state() {
        assert_eq!(row("2026-12-15T11:00:00Z", false, None).into_reminder(now()).state, "scheduled");
        assert_eq!(row("2026-12-15T09:00:00Z", false, None).into_reminder(now()).state, "due");
        assert_eq!(row("2026-12-15T09:00:00Z", true, None).into_reminder(now()).state, "done");
        assert_eq!(
            row("2026-12-15T09:00:00Z", false, Some("2026-12-15T12:00:00Z")).into_reminder(now()).state,
            "snoozed"
        );
        // An expired snooze is due again.
        assert_eq!(
            row("2026-12-15T09:00:00Z", false, Some("2026-12-15T09:30:00Z")).into_reminder(now()).state,
            "due"
        );
    }

    #[test]
    fn attention_item_shape() {
        let item = reminder_item(row("2026-12-15T09:00:00Z", false, None).into_reminder(now()));
        assert_eq!(item.key, "reminder:r1");
        assert_eq!(item.kind, "tsk_reminder");
        assert!(item.notify);
        assert_eq!(item.title, "Reminder: T7 · Ship it");
        assert_eq!(item.task_id.as_deref(), Some("7"));
        assert_eq!(item.project_name.as_deref(), Some("workbench"));
    }
}
