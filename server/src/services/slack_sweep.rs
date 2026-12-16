//! Slack Sweep action pane (`slack_sweep_items`, migration 0025).
//!
//! A front-door chat (usually the built-in `builtin:slack-sweep` schedule) reports the Slack
//! conversations that need the user through the `slack_sweep_report` MCP tool. Items are
//! upserted per conversation. Done and snooze state lives in `attention_state` under key
//! `sweep:<id>`, so the Slack page pane and the Needs Attention inbox share it; open urgent
//! items are notifying attention items (desktop/phone alert) that open the Slack page.

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::services::attention::AttentionItem;

/// The built-in schedule the pane runs and reports on.
pub const SCHEDULE_ID: &str = "builtin:slack-sweep";
pub const SCHEDULE_NAME: &str = "Slack Sweep";
pub const SCHEDULE_DESC: &str = "Hourly Slack triage into the Slack page's action pane.";
pub const SCHEDULE_CRON: &str = "15 9-20 * * 1-5";
pub const SCHEDULE_PROMPT: &str = "Slack sweep. Call slack_waiting (24h) and read the threads you need to judge each conversation. \
Then call slack_sweep_report exactly once with complete=true and one item per conversation that needs me (an empty list if none does). \
severity: 'urgent' only for emergencies (production or client-facing breakage, an escalation, a blocker, someone waiting on me with a deadline today); otherwise 'action'. \
Each item: channel_id, channel_label, ts (latest message ts), thread_ts (when it is a thread), author_name, summary (one line), why (why it needs me), \
excerpt (short quote), deadline (if any), suggested_action (what I should do), draft_reply (a reply I could send; never send it yourself). \
Do not call notify: urgent items alert me on their own. Finish with a two-line summary.";

const KEY_PREFIX: &str = "sweep:";
const MAX_ITEMS: usize = 50;
/// Resolved items older than this are deleted.
const RETAIN_DAYS: i64 = 14;

fn clip(s: &str, n: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= n {
        t.to_string()
    } else {
        let mut out: String = t.chars().take(n.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn ts_secs(ts: &str) -> Option<f64> {
    ts.trim().parse::<f64>().ok().filter(|v| *v > 0.0)
}

/// One reported conversation, as the tool receives it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReportedItem {
    pub channel_id: String,
    /// Latest message ts the sweep saw.
    pub ts: String,
    #[serde(default)]
    pub thread_ts: Option<String>,
    #[serde(default)]
    pub severity: Option<String>,
    #[serde(default)]
    pub channel_label: Option<String>,
    #[serde(default)]
    pub author_name: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub why: Option<String>,
    #[serde(default)]
    pub excerpt: Option<String>,
    #[serde(default)]
    pub deadline: Option<String>,
    #[serde(default)]
    pub suggested_action: Option<String>,
    #[serde(default)]
    pub draft_reply: Option<String>,
    #[serde(default)]
    pub permalink: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReportOutcome {
    pub added: usize,
    pub updated: usize,
    pub reopened: usize,
    pub resolved: usize,
}

/// Conversation key: the thread, or the message itself when it is top-level.
fn item_key(channel_id: &str, ts: &str, thread_ts: Option<&str>) -> String {
    let anchor = thread_ts.map(str::trim).filter(|t| !t.is_empty()).unwrap_or(ts.trim());
    format!("{}:{}", channel_id.trim(), anchor)
}

fn norm_severity(s: Option<&str>) -> Result<&'static str, String> {
    match s.map(str::trim).unwrap_or("") {
        "" | "action" | "warning" | "info" => Ok("action"),
        "urgent" | "emergency" => Ok("urgent"),
        other => Err(format!("severity must be 'urgent' or 'action', got '{other}'")),
    }
}

fn validate(it: &ReportedItem) -> Result<(), String> {
    if it.channel_id.trim().is_empty() {
        return Err("each item needs 'channel_id'".into());
    }
    if ts_secs(&it.ts).is_none() {
        return Err(format!("item in {} needs a Slack message 'ts' like 1712345678.123456", it.channel_id.trim()));
    }
    if let Some(t) = it.thread_ts.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        if ts_secs(t).is_none() {
            return Err(format!("invalid thread_ts '{t}'"));
        }
    }
    if it.summary.trim().is_empty() {
        return Err(format!("item in {} needs a 'summary'", it.channel_id.trim()));
    }
    norm_severity(it.severity.as_deref())?;
    Ok(())
}

/// Stores a sweep report. `complete` means `items` is the whole list of what needs the user:
/// open items it leaves out are resolved. A newer message in a done or snoozed conversation
/// reopens it.
pub async fn report(
    pool: &SqlitePool,
    items: Vec<ReportedItem>,
    complete: bool,
    chat_id: Option<&str>,
) -> Result<ReportOutcome, String> {
    if items.len() > MAX_ITEMS {
        return Err(format!("at most {MAX_ITEMS} items per report"));
    }
    for it in &items {
        validate(it)?;
    }
    let now = Utc::now().to_rfc3339();
    let mut out = ReportOutcome { added: 0, updated: 0, reopened: 0, resolved: 0 };
    let mut seen: Vec<String> = Vec::new();
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for it in items {
        let thread = it.thread_ts.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
        let key = item_key(&it.channel_id, &it.ts, thread.as_deref());
        if seen.contains(&key) {
            continue;
        }
        seen.push(key.clone());
        let sev = norm_severity(it.severity.as_deref())?;
        let opt = |v: &Option<String>, n: usize| v.as_deref().map(|s| clip(s, n)).unwrap_or_default();
        let permalink = it.permalink.as_deref().map(str::trim).filter(|p| p.starts_with("https://")).map(str::to_string);
        let existing: Option<(String, String)> =
            sqlx::query_as("SELECT id, message_ts FROM slack_sweep_items WHERE item_key = ?")
                .bind(&key)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        let id = match existing {
            Some((id, prev_ts)) => {
                let newer = ts_secs(&it.ts).unwrap_or(0.0) > ts_secs(&prev_ts).unwrap_or(0.0);
                if newer {
                    let res = sqlx::query("DELETE FROM attention_state WHERE item_key = ?")
                        .bind(format!("{KEY_PREFIX}{id}"))
                        .execute(&mut *tx)
                        .await
                        .map_err(|e| e.to_string())?;
                    if res.rows_affected() > 0 {
                        out.reopened += 1;
                    }
                }
                out.updated += 1;
                id
            }
            None => {
                out.added += 1;
                uuid::Uuid::new_v4().to_string()
            }
        };
        sqlx::query(
            "INSERT INTO slack_sweep_items
               (id, item_key, severity, channel_id, channel_label, thread_ts, message_ts, author_name, summary, why,
                excerpt, deadline, suggested_action, draft_reply, permalink, chat_id, first_seen_at, last_seen_at, resolved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(item_key) DO UPDATE SET
               severity = excluded.severity,
               channel_label = CASE WHEN excluded.channel_label = '' THEN slack_sweep_items.channel_label ELSE excluded.channel_label END,
               thread_ts = COALESCE(excluded.thread_ts, slack_sweep_items.thread_ts),
               message_ts = CASE WHEN CAST(excluded.message_ts AS REAL) > CAST(slack_sweep_items.message_ts AS REAL)
                                 THEN excluded.message_ts ELSE slack_sweep_items.message_ts END,
               author_name = excluded.author_name,
               summary = excluded.summary,
               why = excluded.why,
               excerpt = excluded.excerpt,
               deadline = excluded.deadline,
               suggested_action = excluded.suggested_action,
               draft_reply = excluded.draft_reply,
               permalink = COALESCE(excluded.permalink, slack_sweep_items.permalink),
               chat_id = COALESCE(excluded.chat_id, slack_sweep_items.chat_id),
               last_seen_at = excluded.last_seen_at,
               resolved_at = NULL",
        )
        .bind(&id)
        .bind(&key)
        .bind(sev)
        .bind(it.channel_id.trim())
        .bind(opt(&it.channel_label, 80))
        .bind(&thread)
        .bind(it.ts.trim())
        .bind(opt(&it.author_name, 80))
        .bind(clip(&it.summary, 200))
        .bind(opt(&it.why, 300))
        .bind(opt(&it.excerpt, 400))
        .bind(opt(&it.deadline, 80))
        .bind(opt(&it.suggested_action, 300))
        .bind(opt(&it.draft_reply, 3000))
        .bind(&permalink)
        .bind(chat_id)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }
    if complete {
        let open: Vec<(String, String)> =
            sqlx::query_as("SELECT id, item_key FROM slack_sweep_items WHERE resolved_at IS NULL")
                .fetch_all(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        for (id, _) in open.into_iter().filter(|(_, k)| !seen.contains(k)) {
            sqlx::query("UPDATE slack_sweep_items SET resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            out.resolved += 1;
        }
    }
    let cutoff = (Utc::now() - chrono::Duration::days(RETAIN_DAYS)).to_rfc3339();
    sqlx::query("DELETE FROM attention_state WHERE item_key IN (SELECT 'sweep:' || id FROM slack_sweep_items WHERE resolved_at < ?)")
        .bind(&cutoff)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM slack_sweep_items WHERE resolved_at < ?")
        .bind(&cutoff)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(out)
}

/// An open item as the pane shows it.
#[derive(Debug, Clone, Serialize)]
pub struct SweepItem {
    pub id: String,
    /// Attention key (`sweep:<id>`) for done/snooze.
    pub key: String,
    /// `urgent` (Emergencies) | `action` (Suggested actions)
    pub severity: String,
    pub channel_id: String,
    pub channel_label: String,
    pub thread_ts: Option<String>,
    pub message_ts: String,
    /// `message_ts` as RFC 3339.
    pub message_at: Option<String>,
    pub author_name: String,
    pub summary: String,
    pub why: String,
    pub excerpt: String,
    pub deadline: String,
    pub suggested_action: String,
    pub draft_reply: String,
    pub permalink: Option<String>,
    pub chat_id: Option<String>,
    pub first_seen_at: String,
    pub last_seen_at: String,
}

#[derive(Debug, sqlx::FromRow)]
struct Row {
    id: String,
    severity: String,
    channel_id: String,
    channel_label: String,
    thread_ts: Option<String>,
    message_ts: String,
    author_name: String,
    summary: String,
    why: String,
    excerpt: String,
    deadline: String,
    suggested_action: String,
    draft_reply: String,
    permalink: Option<String>,
    chat_id: Option<String>,
    first_seen_at: String,
    last_seen_at: String,
    dismissed_at: Option<String>,
    snoozed_until: Option<String>,
}

fn ts_to_rfc3339(ts: &str) -> Option<String> {
    let secs = ts_secs(ts)?;
    DateTime::<Utc>::from_timestamp(secs.trunc() as i64, 0).map(|d| d.to_rfc3339())
}

/// `https://<workspace>.slack.com/archives/<channel>/p<ts>` from a workspace origin.
pub(crate) fn build_permalink(origin: &str, channel: &str, ts: &str, thread_ts: Option<&str>) -> String {
    let p = ts.replace('.', "");
    match thread_ts.filter(|t| *t != ts) {
        Some(t) => format!("{origin}/archives/{channel}/p{p}?thread_ts={t}&cid={channel}"),
        None => format!("{origin}/archives/{channel}/p{p}"),
    }
}

/// The workspace origin (`https://acme.slack.com`) from a permalink Workbench has seen.
pub(crate) async fn workspace_origin(pool: &SqlitePool) -> Option<String> {
    let found: Option<(String,)> = sqlx::query_as(
        "SELECT permalink FROM (
           SELECT permalink FROM slack_sweep_items WHERE permalink LIKE 'https://%.slack.com/archives/%'
           UNION ALL
           SELECT permalink FROM slack_send_log WHERE permalink LIKE 'https://%.slack.com/archives/%'
         ) LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let link = found?.0;
    let idx = link.find("/archives/")?;
    Some(link[..idx].to_string())
}

impl Row {
    fn into_item(self, origin: Option<&str>) -> SweepItem {
        let permalink = self.permalink.clone().or_else(|| {
            origin.map(|o| build_permalink(o, &self.channel_id, &self.message_ts, self.thread_ts.as_deref()))
        });
        SweepItem {
            key: format!("{KEY_PREFIX}{}", self.id),
            message_at: ts_to_rfc3339(&self.message_ts),
            id: self.id,
            severity: self.severity,
            channel_id: self.channel_id,
            channel_label: self.channel_label,
            thread_ts: self.thread_ts,
            message_ts: self.message_ts,
            author_name: self.author_name,
            summary: self.summary,
            why: self.why,
            excerpt: self.excerpt,
            deadline: self.deadline,
            suggested_action: self.suggested_action,
            draft_reply: self.draft_reply,
            permalink,
            chat_id: self.chat_id,
            first_seen_at: self.first_seen_at,
            last_seen_at: self.last_seen_at,
        }
    }
}

const SELECT_OPEN: &str = "SELECT i.id, i.severity, i.channel_id, i.channel_label, i.thread_ts, i.message_ts, i.author_name,
        i.summary, i.why, i.excerpt, i.deadline, i.suggested_action, i.draft_reply, i.permalink, i.chat_id,
        i.first_seen_at, i.last_seen_at, s.dismissed_at, s.snoozed_until
 FROM slack_sweep_items i
 LEFT JOIN attention_state s ON s.item_key = 'sweep:' || i.id
 WHERE i.resolved_at IS NULL
 ORDER BY CASE i.severity WHEN 'urgent' THEN 0 ELSE 1 END, CAST(i.message_ts AS REAL) DESC";

fn is_snoozed(snoozed_until: Option<&str>, now: DateTime<Utc>) -> bool {
    snoozed_until
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.with_timezone(&Utc) > now)
        .unwrap_or(false)
}

/// Open items not done and not snoozed, plus how many are snoozed.
pub async fn list_open(pool: &SqlitePool) -> anyhow::Result<(Vec<SweepItem>, usize)> {
    let rows: Vec<Row> = sqlx::query_as(SELECT_OPEN).fetch_all(pool).await?;
    let now = Utc::now();
    let origin = workspace_origin(pool).await;
    let mut snoozed = 0;
    let mut items = Vec::new();
    for r in rows {
        if r.dismissed_at.is_some() {
            continue;
        }
        if is_snoozed(r.snoozed_until.as_deref(), now) {
            snoozed += 1;
            continue;
        }
        items.push(r.into_item(origin.as_deref()));
    }
    Ok((items, snoozed))
}

/// Open urgent items as notifying attention items (fast tick). Done/snooze come from
/// attention_state like every other kind.
pub async fn attention_items(pool: &SqlitePool) -> Vec<AttentionItem> {
    let rows: Vec<Row> = sqlx::query_as(SELECT_OPEN).fetch_all(pool).await.unwrap_or_default();
    rows.into_iter()
        .filter(|r| r.severity == "urgent")
        .map(|r| {
            let it = r.into_item(None);
            let place = if it.channel_label.is_empty() { it.channel_id.clone() } else { it.channel_label.clone() };
            let who = if it.author_name.is_empty() { place } else { format!("{} in {place}", it.author_name) };
            AttentionItem {
                key: it.key,
                kind: "slack_sweep".to_string(),
                severity: "urgent".to_string(),
                notify: true,
                title: format!("Slack: {}", it.summary),
                subtitle: if it.suggested_action.is_empty() { who } else { format!("{who} · {}", it.suggested_action) },
                timestamp: it.message_at.unwrap_or(it.last_seen_at),
                project_id: None,
                project_name: None,
                run_id: None,
                pr_number: None,
                pr_url: None,
                task_id: None,
                token: None,
                chat_id: None,
                snoozed_until: None,
                dismissed: false,
            }
        })
        .collect()
}

/// One item by id, whatever its state.
pub async fn get(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<SweepItem>> {
    let sql = SELECT_OPEN
        .replace("WHERE i.resolved_at IS NULL", "WHERE i.id = ?")
        .replace(" ORDER BY CASE i.severity WHEN 'urgent' THEN 0 ELSE 1 END, CAST(i.message_ts AS REAL) DESC", "");
    let row: Option<Row> = sqlx::query_as(&sql).bind(id).fetch_optional(pool).await?;
    let origin = workspace_origin(pool).await;
    Ok(row.map(|r| r.into_item(origin.as_deref())))
}

/// Status of the built-in sweep schedule for the pane header.
#[derive(Debug, Clone, Serialize, Default)]
pub struct SweepStatus {
    pub schedule_id: String,
    pub exists: bool,
    pub enabled: bool,
    pub last_run_at: Option<String>,
    /// The last sweep's front-door chat (run id).
    pub last_chat_id: Option<String>,
    /// That chat's run status: running, completed, failed, …
    pub last_run_status: Option<String>,
    pub next_run_at: Option<String>,
}

pub async fn status(pool: &SqlitePool) -> anyhow::Result<SweepStatus> {
    let row: Option<(String, i64, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT cron_expr, enabled, last_run_at, last_run_id FROM scheduled_routines WHERE id = ?",
    )
    .bind(SCHEDULE_ID)
    .fetch_optional(pool)
    .await?;
    let Some((cron, enabled, last_run_at, last_run_id)) = row else {
        return Ok(SweepStatus { schedule_id: SCHEDULE_ID.into(), ..Default::default() });
    };
    let last_run_status = match last_run_id.as_deref() {
        Some(id) => sqlx::query_as::<_, (String,)>("SELECT status FROM runs WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .map(|(s,)| s),
        None => None,
    };
    let next_run_at = (enabled != 0)
        .then(|| crate::services::scheduler::next_run_after(&cron, Local::now()))
        .flatten()
        .map(|t| t.to_rfc3339());
    Ok(SweepStatus {
        schedule_id: SCHEDULE_ID.into(),
        exists: true,
        enabled: enabled != 0,
        last_run_at,
        last_chat_id: last_run_id,
        last_run_status,
        next_run_at,
    })
}

/// Parses the tool's `items` argument.
pub fn parse_items(v: Option<&Value>) -> Result<Vec<ReportedItem>, String> {
    match v {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(_)) => serde_json::from_value(v.cloned().unwrap_or(Value::Null))
            .map_err(|e| format!("invalid items: {e}")),
        Some(_) => Err("'items' must be an array".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn item(ch: &str, ts: &str, thread: Option<&str>, sev: &str) -> ReportedItem {
        ReportedItem {
            channel_id: ch.into(),
            ts: ts.into(),
            thread_ts: thread.map(str::to_string),
            severity: Some(sev.into()),
            channel_label: Some("#ops".into()),
            author_name: Some("Rafi".into()),
            summary: "Prod checkout failing".into(),
            draft_reply: Some("On it.".into()),
            ..Default::default()
        }
    }

    async fn pool(tmp: &TempDir) -> SqlitePool {
        crate::db::init_pool(&tmp.path().join("sweep.db")).await.unwrap()
    }

    #[test]
    fn keys_and_validation() {
        assert_eq!(item_key("C1", "2.0", Some("1.0")), "C1:1.0");
        assert_eq!(item_key("C1", "2.0", None), "C1:2.0");
        assert!(validate(&item("C1", "abc", None, "urgent")).is_err());
        assert!(validate(&item("", "1.0", None, "urgent")).is_err());
        assert!(validate(&item("C1", "1.0", None, "panic")).is_err());
        assert!(validate(&item("C1", "1.0", None, "action")).is_ok());
        assert_eq!(
            build_permalink("https://acme.slack.com", "C1", "1712345678.123456", Some("1712345600.000100")),
            "https://acme.slack.com/archives/C1/p1712345678123456?thread_ts=1712345600.000100&cid=C1"
        );
    }

    #[tokio::test]
    async fn upserts_resolves_and_reopens() {
        let tmp = TempDir::new().unwrap();
        let pool = pool(&tmp).await;
        let out = report(&pool, vec![item("C1", "10.0", None, "urgent"), item("C2", "11.0", Some("9.0"), "action")], true, Some("chat-1"))
            .await
            .unwrap();
        assert_eq!(out, ReportOutcome { added: 2, updated: 0, reopened: 0, resolved: 0 });
        let (open, snoozed) = list_open(&pool).await.unwrap();
        assert_eq!((open.len(), snoozed), (2, 0));
        assert_eq!(open[0].severity, "urgent", "emergencies first");
        assert_eq!(open[0].chat_id.as_deref(), Some("chat-1"));

        // Urgent item alerts; marking it done hides it from the pane and the inbox.
        let att = attention_items(&pool).await;
        assert_eq!(att.len(), 1);
        assert_eq!(att[0].kind, "slack_sweep");
        crate::services::attention::dismiss_item(&pool, &open[0].key).await.unwrap();
        let (open2, _) = list_open(&pool).await.unwrap();
        assert_eq!(open2.len(), 1);

        // A partial report never resolves; a newer message in the done thread reopens it.
        let out = report(&pool, vec![item("C1", "12.0", Some("10.0"), "urgent")], false, None).await.unwrap();
        assert_eq!(out, ReportOutcome { added: 0, updated: 1, reopened: 1, resolved: 0 });
        let (open3, _) = list_open(&pool).await.unwrap();
        assert_eq!(open3.len(), 2);
        assert_eq!(open3[0].message_ts, "12.0");
        assert_eq!(open3[0].chat_id.as_deref(), Some("chat-1"), "chat kept when a report has none");

        // Snoozed items are counted, not listed.
        crate::services::attention::snooze_item(&pool, &open3[1].key, 60).await.unwrap();
        let (open4, snoozed) = list_open(&pool).await.unwrap();
        assert_eq!((open4.len(), snoozed), (1, 1));

        // A complete report without C2 resolves it.
        let out = report(&pool, vec![item("C1", "12.0", Some("10.0"), "urgent")], true, None).await.unwrap();
        assert_eq!(out.resolved, 1);
        let (_, snoozed) = list_open(&pool).await.unwrap();
        assert_eq!(snoozed, 0);
    }

    #[tokio::test]
    async fn same_ts_does_not_reopen_done() {
        let tmp = TempDir::new().unwrap();
        let pool = pool(&tmp).await;
        report(&pool, vec![item("C1", "10.0", None, "action")], true, None).await.unwrap();
        let (open, _) = list_open(&pool).await.unwrap();
        crate::services::attention::dismiss_item(&pool, &open[0].key).await.unwrap();
        let out = report(&pool, vec![item("C1", "10.0", None, "action")], true, None).await.unwrap();
        assert_eq!(out.reopened, 0);
        assert!(list_open(&pool).await.unwrap().0.is_empty());
    }
}
