use std::{
    io::Write,
    sync::Arc,
    time::{Duration, Instant},
};

use chrono::Utc;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use tempfile::NamedTempFile;
use tokio::process::Command;
use uuid::Uuid;

use crate::models::SlackSendLogRecord;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlackSearchResult {
    pub id: String,
    pub label: String,
    pub kind: String, // "channel" | "person"
    pub extra: Option<String>,
}

pub struct SlackService {
    cache: DashMap<String, (Instant, Vec<SlackSearchResult>)>,
    /// Serialises directory refreshes so concurrent callers don't run slackcli twice.
    dir_lock: tokio::sync::Mutex<()>,
}

/// Cached directory older than this is refreshed in the background on read.
pub const DIRECTORY_TTL_SECS: i64 = 24 * 3600;
const CONVERSATION_PAGE_LIMIT: usize = 20;

#[derive(Debug, Clone, Serialize)]
pub struct SlackDirectory {
    pub items: Vec<SlackSearchResult>,
    pub updated_at: Option<String>,
}

impl SlackService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            cache: DashMap::new(),
            dir_lock: tokio::sync::Mutex::new(()),
        })
    }

    pub fn is_refreshing(&self) -> bool {
        self.dir_lock.try_lock().is_err()
    }

    /// Cached channels + people, members-first channels then people by name.
    pub async fn load_directory(pool: &SqlitePool) -> anyhow::Result<SlackDirectory> {
        let rows: Vec<(String, String, String, Option<String>, String)> = sqlx::query_as(
            "SELECT id, kind, label, extra, updated_at FROM slack_directory
             ORDER BY kind ASC, sort_key ASC, label COLLATE NOCASE ASC",
        )
        .fetch_all(pool)
        .await?;
        let updated_at = rows.iter().map(|r| r.4.clone()).max();
        let items = rows
            .into_iter()
            .map(|(id, kind, label, extra, _)| SlackSearchResult { id, label, kind, extra })
            .collect();
        Ok(SlackDirectory { items, updated_at })
    }

    pub fn directory_is_stale(dir: &SlackDirectory) -> bool {
        let Some(ts) = dir.updated_at.as_deref() else {
            return true;
        };
        match chrono::DateTime::parse_from_rfc3339(ts) {
            Ok(t) => (Utc::now() - t.with_timezone(&Utc)).num_seconds() > DIRECTORY_TTL_SECS,
            Err(_) => true,
        }
    }

    /// Fetch every channel and active person via slackcli and replace the cached directory.
    /// If a refresh is already running, waits for it and returns its result.
    pub async fn refresh_directory(&self, pool: &SqlitePool) -> anyhow::Result<SlackDirectory> {
        let was_running = self.is_refreshing();
        let _guard = self.dir_lock.lock().await;
        if was_running {
            return Self::load_directory(pool).await;
        }

        let (channels, people) = tokio::try_join!(fetch_all_channels(), fetch_all_people())?;
        let now = Utc::now().to_rfc3339();
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM slack_directory").execute(&mut *tx).await?;
        for (sort_key, item) in channels.iter().chain(people.iter()) {
            sqlx::query(
                "INSERT OR REPLACE INTO slack_directory (id, kind, label, extra, sort_key, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&item.id)
            .bind(&item.kind)
            .bind(&item.label)
            .bind(&item.extra)
            .bind(sort_key)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Self::load_directory(pool).await
    }

    pub async fn search(&self, kind: &str, query: &str) -> anyhow::Result<Vec<SlackSearchResult>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let cache_key = format!("{kind}:{}", q.to_lowercase());
        if let Some(entry) = self.cache.get(&cache_key) {
            if entry.0.elapsed() < Duration::from_secs(60) {
                return Ok(entry.1.clone());
            }
        }

        let sub = match kind {
            "people" | "person" => "people",
            _ => "channels",
        };
        let out = Command::new("slackcli")
            .args(["search", sub, q, "--json"])
            .output()
            .await?;

        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            anyhow::bail!("slackcli search {sub} failed: {err}");
        }

        let stdout = String::from_utf8_lossy(&out.stdout);
        let parsed = parse_slackcli_search_json(sub, &stdout)?;
        self.cache.insert(cache_key, (Instant::now(), parsed.clone()));
        Ok(parsed)
    }

    /// Sends a Slack message strictly once (never auto-retries) using request_id idempotency.
    /// Allows an explicit retry if a previous attempt with the same request_id failed.
    pub async fn send_once(
        &self,
        pool: &SqlitePool,
        request_id: Option<String>,
        template_id: Option<String>,
        recipient_id: String,
        recipient_label: String,
        body: String,
    ) -> anyhow::Result<SlackSendLogRecord> {
        self.send_once_with(
            pool,
            request_id,
            template_id,
            recipient_id,
            recipient_label,
            body,
            |rid, msg_body| async move { execute_slackcli_send(&rid, &msg_body).await },
        )
        .await
    }

    pub async fn send_once_with<F, Fut>(
        &self,
        pool: &SqlitePool,
        request_id: Option<String>,
        template_id: Option<String>,
        recipient_id: String,
        recipient_label: String,
        body: String,
        sender: F,
    ) -> anyhow::Result<SlackSendLogRecord>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: std::future::Future<Output = (String, Option<String>, Option<String>)>,
    {
        let existing_id = if let Some(ref req_id) = request_id {
            if let Some(existing) = sqlx::query_as::<_, SlackSendLogRecord>(
                "SELECT * FROM slack_send_log WHERE request_id = ?",
            )
            .bind(req_id)
            .fetch_optional(pool)
            .await?
            {
                if existing.status == "sent" {
                    return Ok(existing);
                }
                Some(existing.id)
            } else {
                None
            }
        } else {
            None
        };

        let (status, permalink, error_text) = sender(recipient_id.clone(), body.clone()).await;
        let now = Utc::now().to_rfc3339();

        let id = if let Some(prev_id) = existing_id {
            sqlx::query(
                "UPDATE slack_send_log
                 SET template_id = ?, recipient_id = ?, recipient_label = ?, body = ?, permalink = ?, status = ?, error_text = ?, sent_at = ?
                 WHERE id = ?",
            )
            .bind(&template_id)
            .bind(&recipient_id)
            .bind(&recipient_label)
            .bind(&body)
            .bind(&permalink)
            .bind(&status)
            .bind(&error_text)
            .bind(&now)
            .bind(&prev_id)
            .execute(pool)
            .await?;
            prev_id
        } else {
            let new_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO slack_send_log (id, request_id, template_id, recipient_id, recipient_label, body, permalink, status, error_text, sent_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&new_id)
            .bind(&request_id)
            .bind(&template_id)
            .bind(&recipient_id)
            .bind(&recipient_label)
            .bind(&body)
            .bind(&permalink)
            .bind(&status)
            .bind(&error_text)
            .bind(&now)
            .execute(pool)
            .await?;
            new_id
        };

        Ok(SlackSendLogRecord {
            id,
            request_id,
            template_id,
            recipient_id,
            recipient_label,
            body,
            permalink,
            status,
            error_text,
            sent_at: now,
        })
    }
}

async fn execute_slackcli_send(
    recipient_id: &str,
    body: &str,
) -> (String, Option<String>, Option<String>) {
    let mut tmp = match NamedTempFile::new() {
        Ok(t) => t,
        Err(e) => return ("failed".to_string(), None, Some(e.to_string())),
    };
    if let Err(e) = tmp.write_all(body.as_bytes()).and_then(|_| tmp.flush()) {
        return ("failed".to_string(), None, Some(e.to_string()));
    }
    let tmp_path = tmp.path().to_string_lossy().to_string();

    let output = Command::new("slackcli")
        .args([
            "messages",
            "send",
            "--recipient-id",
            recipient_id,
            "--message-file",
            &tmp_path,
            "--json",
        ])
        .output()
        .await;

    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let permalink = extract_json_block(&stdout).and_then(|v| {
                v.get("permalink")
                    .or_else(|| v.get("message").and_then(|m| m.get("permalink")))
                    .and_then(|p| p.as_str())
                    .map(|s| s.to_string())
            });
            ("sent".to_string(), permalink, None)
        }
        Ok(out) => {
            let err = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            ("failed".to_string(), None, Some(err.trim().to_string()))
        }
        Err(err) => ("failed".to_string(), None, Some(err.to_string())),
    }
}

/// First JSON object in slackcli output; tolerates status lines before it and
/// notices (e.g. "Update available") after it.
pub fn extract_json_block(stdout: &str) -> Option<Value> {
    let start = stdout.find('{')?;
    serde_json::Deserializer::from_str(&stdout[start..])
        .into_iter::<Value>()
        .next()?
        .ok()
}

async fn run_slackcli_json(args: &[&str]) -> anyhow::Result<Value> {
    let out = Command::new("slackcli").args(args).output().await?;
    if !out.status.success() {
        anyhow::bail!(
            "slackcli {} failed: {}",
            args.iter().take(2).copied().collect::<Vec<_>>().join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    extract_json_block(&String::from_utf8_lossy(&out.stdout))
        .ok_or_else(|| anyhow::anyhow!("slackcli did not return JSON output"))
}

/// (sort_key, item): channels you are a member of sort first.
async fn fetch_all_channels() -> anyhow::Result<Vec<(i64, SlackSearchResult)>> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..CONVERSATION_PAGE_LIMIT {
        let mut args = vec![
            "conversations",
            "list",
            "--types",
            "public_channel,private_channel",
            "--exclude-archived",
            "--limit",
            "1000",
            "--json",
            "--fields",
            "id,name,is_private,is_member,is_archived",
        ];
        if let Some(c) = cursor.as_deref() {
            args.extend(["--cursor", c]);
        }
        let val = run_slackcli_json(&args).await?;
        out.extend(parse_conversations_page(&val));
        cursor = val
            .get("next_cursor")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    Ok(out)
}

async fn fetch_all_people() -> anyhow::Result<Vec<(i64, SlackSearchResult)>> {
    let val = run_slackcli_json(&[
        "users",
        "list",
        "--status",
        "active",
        "--limit",
        "10000",
        "--json",
        "--fields",
        "id,name,real_name,title,status,deleted",
    ])
    .await?;
    Ok(parse_users_list(&val))
}

pub fn parse_conversations_page(val: &Value) -> Vec<(i64, SlackSearchResult)> {
    let Some(arr) = val.get("conversations").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter(|c| c.get("is_archived").and_then(|v| v.as_bool()) != Some(true))
        .filter_map(|c| {
            let id = c.get("id")?.as_str()?;
            let name = c.get("name").and_then(|v| v.as_str()).unwrap_or(id);
            let private = c.get("is_private").and_then(|v| v.as_bool()).unwrap_or(false);
            let member = c.get("is_member").and_then(|v| v.as_bool()).unwrap_or(false);
            let extra = format!(
                "{} · {}",
                if private { "private" } else { "public" },
                if member { "member" } else { "not a member" }
            );
            Some((
                if member { 0 } else { 1 },
                SlackSearchResult {
                    id: id.to_string(),
                    label: format!("#{name}"),
                    kind: "channel".to_string(),
                    extra: Some(extra),
                },
            ))
        })
        .collect()
}

/// Active humans only: bots, Slackbot and deactivated accounts are dropped.
pub fn parse_users_list(val: &Value) -> Vec<(i64, SlackSearchResult)> {
    let Some(arr) = val.get("users").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|u| {
            let id = u.get("id")?.as_str()?;
            let status = u.get("status").and_then(|v| v.as_str()).unwrap_or("active");
            if id == "USLACKBOT"
                || u.get("deleted").and_then(|v| v.as_bool()) == Some(true)
                || status.eq_ignore_ascii_case("bot")
                || status.eq_ignore_ascii_case("deactivated")
            {
                return None;
            }
            let handle = u.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
            let real = u.get("real_name").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
            let label = match (real, handle) {
                (Some(r), Some(h)) => format!("{r} (@{h})"),
                (Some(r), None) => r.to_string(),
                (None, Some(h)) => format!("@{h}"),
                _ => id.to_string(),
            };
            let title = u
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let is_guest = status.starts_with("guest");
            let extra = match (title, is_guest) {
                (Some(t), true) => Some(format!("guest · {t}")),
                (Some(t), false) => Some(t),
                (None, true) => Some("guest".to_string()),
                (None, false) => None,
            };
            Some((
                0,
                SlackSearchResult {
                    id: id.to_string(),
                    label,
                    kind: "person".to_string(),
                    extra,
                },
            ))
        })
        .collect()
}

pub fn parse_slackcli_search_json(sub: &str, stdout: &str) -> anyhow::Result<Vec<SlackSearchResult>> {
    let val = extract_json_block(stdout)
        .ok_or_else(|| anyhow::anyhow!("slackcli did not return JSON output"))?;

    let mut results = Vec::new();
    if sub == "people" {
        if let Some(arr) = val.get("people").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let profile = item.get("profile");
                let display = profile
                    .and_then(|p| p.get("display_name"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty());
                let real = profile
                    .and_then(|p| p.get("real_name"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty());
                let title = profile
                    .and_then(|p| p.get("title"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let label = match (display, real) {
                    (Some(d), Some(r)) if d != r => format!("{r} (@{d})"),
                    (_, Some(r)) => r.to_string(),
                    (Some(d), None) => d.to_string(),
                    _ => id.to_string(),
                };
                results.push(SlackSearchResult {
                    id: id.to_string(),
                    label,
                    kind: "person".to_string(),
                    extra: title,
                });
            }
        }
    } else if let Some(arr) = val.get("channels").and_then(|v| v.as_array()) {
        for item in arr {
            if item.get("is_archived").and_then(|v| v.as_bool()) == Some(true) {
                continue;
            }
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(id);
            let is_private = item
                .get("is_private")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            results.push(SlackSearchResult {
                id: id.to_string(),
                label: format!("#{name}"),
                kind: "channel".to_string(),
                extra: Some(if is_private { "private" } else { "public" }.to_string()),
            });
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_slackcli_output_with_leading_status_lines() {
        let raw = r#"- Searching channels for "dc"...
✔ Found 2 matching channels (showing 2)
{
  "query": "dc",
  "channels": [
    {"id": "C1", "name": "dc-archived", "is_archived": true, "is_private": false},
    {"id": "C2", "name": "dc-supports", "is_archived": false, "is_private": false}
  ]
}"#;
        let res = parse_slackcli_search_json("channels", raw).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].id, "C2");
        assert_eq!(res[0].label, "#dc-supports");
    }

    #[test]
    fn extract_json_ignores_trailing_update_notice() {
        let raw = "✔ Listed 1 users\n{\"users\": []}\n\n  Update available: v1 → v2\n  Run: brew upgrade slackcli\n";
        assert!(extract_json_block(raw).unwrap().get("users").is_some());
    }

    #[test]
    fn parses_conversations_members_first() {
        let val: Value = serde_json::from_str(
            r#"{"conversations":[
                {"id":"C1","name":"general","is_private":false,"is_member":true},
                {"id":"C2","name":"secret","is_private":true,"is_member":false},
                {"id":"C3","name":"old","is_archived":true}
            ],"next_cursor":null}"#,
        )
        .unwrap();
        let res = parse_conversations_page(&val);
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].0, 0);
        assert_eq!(res[0].1.label, "#general");
        assert_eq!(res[0].1.extra.as_deref(), Some("public · member"));
        assert_eq!(res[1].0, 1);
        assert_eq!(res[1].1.extra.as_deref(), Some("private · not a member"));
    }

    #[test]
    fn parses_users_skipping_bots_and_deactivated() {
        let val: Value = serde_json::from_str(
            r#"{"users":[
                {"id":"USLACKBOT","name":"slackbot","real_name":"Slackbot","status":"active"},
                {"id":"U1","name":"jane","real_name":"Jane Doe","title":"Dev","status":"active"},
                {"id":"U2","name":"ci","real_name":"CI","status":"bot"},
                {"id":"U3","name":"gone","real_name":"Gone","status":"DEACTIVATED","deleted":true},
                {"id":"U4","name":"vis","real_name":"","title":"","status":"guest (single-channel)"}
            ]}"#,
        )
        .unwrap();
        let res: Vec<_> = parse_users_list(&val).into_iter().map(|(_, r)| r).collect();
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].label, "Jane Doe (@jane)");
        assert_eq!(res[0].extra.as_deref(), Some("Dev"));
        assert_eq!(res[1].label, "@vis");
        assert_eq!(res[1].extra.as_deref(), Some("guest"));
    }

    #[tokio::test]
    async fn directory_load_and_staleness() {
        use tempfile::TempDir;
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("dir.db")).await.unwrap();
        let empty = SlackService::load_directory(&pool).await.unwrap();
        assert!(empty.items.is_empty() && SlackService::directory_is_stale(&empty));

        let now = Utc::now().to_rfc3339();
        for (id, kind, label, sk) in [("U1", "person", "Ann", 0), ("C2", "channel", "#b", 1), ("C1", "channel", "#z", 0)] {
            sqlx::query("INSERT INTO slack_directory (id, kind, label, extra, sort_key, updated_at) VALUES (?, ?, ?, NULL, ?, ?)")
                .bind(id).bind(kind).bind(label).bind(sk).bind(&now)
                .execute(&pool).await.unwrap();
        }
        let dir = SlackService::load_directory(&pool).await.unwrap();
        let ids: Vec<_> = dir.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["C1", "C2", "U1"]);
        assert!(!SlackService::directory_is_stale(&dir));
    }

    #[tokio::test]
    async fn send_once_deduplicates_sent_and_retries_after_failed() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tempfile::TempDir;

        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("slack.db")).await.unwrap();
        let svc = SlackService::new();

        // 1. Strict send-once when status == "sent"
        let calls_sent = Arc::new(AtomicUsize::new(0));
        let c1 = Arc::clone(&calls_sent);
        let first = svc
            .send_once_with(
                &pool,
                Some("req-sent-1".to_string()),
                None,
                "C123".to_string(),
                "#test".to_string(),
                "hello".to_string(),
                move |_, _| {
                    c1.fetch_add(1, Ordering::SeqCst);
                    async { ("sent".to_string(), Some("https://slack/p1".to_string()), None) }
                },
            )
            .await
            .unwrap();
        assert_eq!(first.status, "sent");
        assert_eq!(calls_sent.load(Ordering::SeqCst), 1);

        let c2 = Arc::clone(&calls_sent);
        let dup = svc
            .send_once_with(
                &pool,
                Some("req-sent-1".to_string()),
                None,
                "C123".to_string(),
                "#test".to_string(),
                "hello".to_string(),
                move |_, _| {
                    c2.fetch_add(1, Ordering::SeqCst);
                    async { ("sent".to_string(), None, None) }
                },
            )
            .await
            .unwrap();
        assert_eq!(dup.id, first.id);
        assert_eq!(calls_sent.load(Ordering::SeqCst), 1);

        // 2. Retry allowed when previous attempt with same request_id failed
        let calls_retry = Arc::new(AtomicUsize::new(0));
        let r1 = Arc::clone(&calls_retry);
        let failed = svc
            .send_once_with(
                &pool,
                Some("req-retry-1".to_string()),
                None,
                "C123".to_string(),
                "#test".to_string(),
                "retry body".to_string(),
                move |_, _| {
                    r1.fetch_add(1, Ordering::SeqCst);
                    async { ("failed".to_string(), None, Some("network error".to_string())) }
                },
            )
            .await
            .unwrap();
        assert_eq!(failed.status, "failed");
        assert_eq!(failed.error_text.as_deref(), Some("network error"));

        let r2 = Arc::clone(&calls_retry);
        let retried = svc
            .send_once_with(
                &pool,
                Some("req-retry-1".to_string()),
                None,
                "C123".to_string(),
                "#test".to_string(),
                "retry body".to_string(),
                move |_, _| {
                    r2.fetch_add(1, Ordering::SeqCst);
                    async { ("sent".to_string(), Some("https://slack/p2".to_string()), None) }
                },
            )
            .await
            .unwrap();
        assert_eq!(calls_retry.load(Ordering::SeqCst), 2);
        assert_eq!(retried.id, failed.id);
        assert_eq!(retried.status, "sent");
        assert_eq!(retried.permalink.as_deref(), Some("https://slack/p2"));
        assert!(retried.error_text.is_none());
    }
}

// ---- jev advisory checks (fail soft) ----

pub mod jev_checks {
    use std::collections::HashMap;

    use futures::future::join_all;
    use serde::{Deserialize, Serialize};
    use serde_json::{json, Value};
    use sqlx::SqlitePool;

    use crate::services::jev::{self, Answers};

    const NEEDS_ME_TTL: i64 = 3600;
    const MAX_ITEMS: usize = 50;
    /// Flags at or above this probability are reported by the pre-send check.
    pub const WARN_THRESHOLD: f64 = 0.6;

    #[derive(Debug, Clone, Deserialize)]
    pub struct TriageItem {
        pub id: String,
        pub text: String,
        #[serde(default)]
        pub channel: String,
        #[serde(default)]
        pub user: String,
    }

    pub fn needs_me_state(i: &TriageItem) -> String {
        format!(
            "Slack message in {} from {}:\n{}",
            if i.channel.is_empty() { "a channel" } else { &i.channel },
            if i.user.is_empty() { "someone" } else { &i.user },
            i.text
        )
    }

    pub fn needs_me_questions() -> Value {
        json!({
            "needs_me": jev::noul(
                "Does this message ask me (the reader) to reply, decide, review or do something?",
                Some("it asks or expects the reader to answer, decide, review or act"),
                Some("informational, a status update, a thanks, or addressed to nobody in particular"),
            )
        })
    }

    pub async fn triage(pool: &SqlitePool, items: Vec<TriageItem>) -> HashMap<String, f64> {
        let futs = items
            .into_iter()
            .filter(|i| !i.text.trim().is_empty())
            .take(MAX_ITEMS)
            .map(|i| async move {
                let r = jev::eval(
                    pool,
                    "slack.needs_me",
                    Value::String(needs_me_state(&i)),
                    needs_me_questions(),
                    NEEDS_ME_TTL,
                )
                .await;
                (i.id, r.ok().and_then(|a| a.noul("needs_me")))
            });
        join_all(futs)
            .await
            .into_iter()
            .filter_map(|(k, v)| v.map(|v| (k, v)))
            .collect()
    }

    #[derive(Debug, Clone, Serialize, PartialEq)]
    pub struct PrecheckFlag {
        pub id: &'static str,
        pub label: &'static str,
        pub p: f64,
    }

    pub const PRECHECK_IDS: [(&str, &str); 4] = [
        ("secret", "May contain a secret (password, key, token or connection string)"),
        ("personal_data", "May contain customer personal or payment data"),
        ("harsh_tone", "Tone may come across as harsh"),
        ("incomplete", "Looks unfinished (placeholders or TODOs)"),
    ];

    pub fn precheck_questions() -> Value {
        json!({
            "secret": jev::noul(
                "Does the message contain a password, API key, token, private key or connection string?",
                Some("it includes an actual credential value"),
                Some("no credential values; merely mentioning the word password or token does not count"),
            ),
            "personal_data": jev::noul(
                "Does the message contain customer personal or payment data: phone numbers, addresses, card or order details of real customers?",
                Some("it includes real customer personal or payment details"),
                Some("no such details"),
            ),
            "harsh_tone": jev::noul(
                "Is the tone of the message harsh, rude, blaming or aggressive towards colleagues?",
                Some("harsh, rude or blaming"),
                Some("neutral, friendly or professional"),
            ),
            "incomplete": jev::noul(
                "Does the message look unfinished, with placeholders like TODO, XXX, <name> or [fill in]?",
                Some("contains placeholders or is clearly cut off"),
                Some("reads as complete"),
            ),
        })
    }

    pub fn precheck_state(channel: &str, text: &str) -> String {
        format!(
            "Draft Slack message to {}:\n{}",
            if channel.trim().is_empty() { "a channel" } else { channel },
            text
        )
    }

    pub fn map_precheck(a: &Answers) -> Vec<PrecheckFlag> {
        PRECHECK_IDS
            .iter()
            .filter_map(|(id, label)| {
                let p = a.noul(id)?;
                (p >= WARN_THRESHOLD).then_some(PrecheckFlag { id, label, p })
            })
            .collect()
    }

    /// `None` when jev failed (caller sends as before).
    pub async fn precheck(pool: &SqlitePool, channel: &str, text: &str) -> Option<Vec<PrecheckFlag>> {
        if text.trim().is_empty() {
            return None;
        }
        let a = jev::eval(
            pool,
            "slack.precheck",
            Value::String(precheck_state(channel, text)),
            precheck_questions(),
            0,
        )
        .await
        .ok()?;
        Some(map_precheck(&a))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn precheck_flags_only_above_threshold() {
            let a = Answers(json!({
                "secret": {"noul": 0.9},
                "personal_data": {"noul": 0.59},
                "harsh_tone": {"noul": 0.6},
                "incomplete": {"noul": 0.01}
            }));
            let f = map_precheck(&a);
            let ids: Vec<_> = f.iter().map(|f| f.id).collect();
            assert_eq!(ids, vec!["secret", "harsh_tone"]);
        }

        #[test]
        fn precheck_missing_answers_yield_no_flags() {
            assert!(map_precheck(&Answers(json!({}))).is_empty());
            assert_eq!(precheck_questions().as_object().unwrap().len(), 4);
        }

        #[test]
        fn needs_me_state_has_context() {
            let s = needs_me_state(&TriageItem {
                id: "1".into(),
                text: "can you review?".into(),
                channel: "#dev".into(),
                user: "sam".into(),
            });
            assert!(s.contains("#dev") && s.contains("sam") && s.contains("review"));
        }
    }
}
