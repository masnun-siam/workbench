use std::{
    collections::HashMap,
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
    pub kind: String, // "channel" | "person" | "group"
    pub extra: Option<String>,
}

pub struct SlackService {
    cache: DashMap<String, (Instant, Vec<SlackSearchResult>)>,
    /// Message-search cache (60s), keyed by lower-cased query.
    msg_cache: DashMap<String, (Instant, Vec<SlackMessageHit>)>,
    /// Serialises directory refreshes so concurrent callers don't run slackcli twice.
    dir_lock: tokio::sync::Mutex<()>,
    /// Program run for searches; `slackcli` except in tests.
    search_cli: std::sync::RwLock<String>,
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
            msg_cache: DashMap::new(),
            dir_lock: tokio::sync::Mutex::new(()),
            search_cli: std::sync::RwLock::new("slackcli".to_string()),
        })
    }

    /// Points searches at another program (a fake CLI in tests).
    #[cfg(test)]
    pub fn set_search_cli(&self, program: &str) {
        *self.search_cli.write().unwrap() = program.to_string();
        self.cache.clear();
        self.msg_cache.clear();
    }

    /// The workspace changed: drop search caches and the stored directory (empty = stale, so the
    /// next read refreshes it for the new workspace).
    pub async fn on_workspace_changed(&self, pool: &SqlitePool) {
        self.cache.clear();
        self.msg_cache.clear();
        if let Err(e) = sqlx::query("DELETE FROM slack_directory").execute(pool).await {
            tracing::warn!("could not clear slack directory: {e}");
        }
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
        // User groups are optional: a failure here must not fail the whole refresh.
        let groups = match fetch_all_usergroups().await {
            Ok(g) => g,
            Err(e) => {
                tracing::warn!("slack usergroups fetch failed: {e}");
                Vec::new()
            }
        };
        let now = Utc::now().to_rfc3339();
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM slack_directory").execute(&mut *tx).await?;
        for (sort_key, item) in channels.iter().chain(people.iter()).chain(groups.iter()) {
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

        let program = self.search_cli.read().map(|p| p.clone()).unwrap_or_else(|_| "slackcli".to_string());
        let parsed = run_slackcli_search(&program, kind, q, SLACK_SEARCH_TIMEOUT).await?;
        self.cache.insert(cache_key, (Instant::now(), parsed.clone()));
        Ok(parsed)
    }

    /// Full-text message search (`slackcli search messages`), cached for 60s.
    pub async fn search_messages(&self, query: &str) -> anyhow::Result<Vec<SlackMessageHit>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let key = q.to_lowercase();
        if let Some(entry) = self.msg_cache.get(&key) {
            if entry.0.elapsed() < Duration::from_secs(60) {
                return Ok(entry.1.clone());
            }
        }
        let program = self.search_cli.read().map(|p| p.clone()).unwrap_or_else(|_| "slackcli".to_string());
        let hits = run_slackcli_message_search(&program, q, SLACK_SEARCH_TIMEOUT).await?;
        self.msg_cache.insert(key, (Instant::now(), hits.clone()));
        Ok(hits)
    }

    /// Sends a Slack message strictly once (never auto-retries) using request_id idempotency.
    /// Allows an explicit retry if a previous attempt with the same request_id failed.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_once(
        &self,
        pool: &SqlitePool,
        request_id: Option<String>,
        template_id: Option<String>,
        recipient_id: String,
        recipient_label: String,
        body: String,
        thread_ts: Option<String>,
    ) -> anyhow::Result<SlackSendLogRecord> {
        let thread = thread_ts.clone();
        self.send_once_with(
            pool,
            request_id,
            template_id,
            recipient_id,
            recipient_label,
            body,
            thread_ts,
            |rid, msg_body| async move { execute_slackcli_send(&rid, &msg_body, thread.as_deref()).await },
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn send_once_with<F, Fut, O>(
        &self,
        pool: &SqlitePool,
        request_id: Option<String>,
        template_id: Option<String>,
        recipient_id: String,
        recipient_label: String,
        body: String,
        thread_ts: Option<String>,
        sender: F,
    ) -> anyhow::Result<SlackSendLogRecord>
    where
        F: FnOnce(String, String) -> Fut,
        Fut: std::future::Future<Output = O>,
        O: Into<SendOutcome>,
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

        let SendOutcome { status, permalink, error_text, channel_id, ts } =
            sender(recipient_id.clone(), body.clone()).await.into();
        let now = Utc::now().to_rfc3339();

        let id = if let Some(prev_id) = existing_id {
            sqlx::query(
                "UPDATE slack_send_log
                 SET template_id = ?, recipient_id = ?, recipient_label = ?, body = ?, permalink = ?, status = ?, error_text = ?, sent_at = ?,
                     channel_id = ?, ts = ?, thread_ts = ?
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
            .bind(&channel_id)
            .bind(&ts)
            .bind(&thread_ts)
            .bind(&prev_id)
            .execute(pool)
            .await?;
            prev_id
        } else {
            let new_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO slack_send_log (id, request_id, template_id, recipient_id, recipient_label, body, permalink, status, error_text, sent_at, channel_id, ts, thread_ts)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
            .bind(&channel_id)
            .bind(&ts)
            .bind(&thread_ts)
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
            channel_id,
            ts,
            thread_ts,
            edited_at: None,
            deleted_at: None,
        })
    }

    /// Recent messages of a channel/DM, or one thread when `thread_ts` is set (oldest first).
    pub async fn read_conversation(
        &self,
        channel: &str,
        thread_ts: Option<&str>,
        limit: u32,
    ) -> anyhow::Result<SlackConversation> {
        let limit = limit.clamp(1, 200).to_string();
        // Only the message fields parse_conversation reads (users is a top-level key and is kept).
        let mut args = vec![
            "conversations", "read", channel, "--limit", &limit, "--json",
            "--fields", "ts,thread_ts,user,username,user_name,text,reply_count,reactions,bot_id,files",
        ];
        if let Some(t) = thread_ts.filter(|t| !t.trim().is_empty()) {
            args.push("--thread-ts");
            args.push(t);
        }
        let val = run_slackcli_json(&args).await?;
        Ok(parse_conversation(channel, &val))
    }

    /// Adds an emoji reaction (name without colons) to one message.
    pub async fn react(&self, channel: &str, ts: &str, emoji: &str) -> anyhow::Result<()> {
        let emoji = emoji.trim().trim_matches(':');
        if emoji.is_empty() {
            anyhow::bail!("emoji is required");
        }
        run_slackcli_json(&[
            "messages", "react", "--channel-id", channel, "--timestamp", ts, "--emoji", emoji, "--json",
        ])
        .await
        .map(|_| ())
        .or_else(|e| {
            // Some slackcli versions print nothing on success; only a non-zero exit is a failure.
            if e.to_string().contains("did not return JSON") { Ok(()) } else { Err(e) }
        })
    }

    /// Checks unread channels, DMs, group DMs, mentions, and followed threads within the last
    /// `hours` (default 24, clamped 1..=168) where someone else spoke last, and filters out FYI
    /// noise with `jev` `slack.needs_me`.
    pub async fn waiting(
        &self,
        pool: &SqlitePool,
        hours: u64,
        include_fyi: bool,
    ) -> anyhow::Result<SlackWaitingReport> {
        let hours = hours.clamp(1, 168);
        let cutoff_secs = Utc::now().timestamp() - (hours as i64) * 3600;

        let my_user_id = run_slackcli_json(&["auth", "whoami", "--json"])
            .await
            .ok()
            .and_then(|v| v.get("user_id").and_then(Value::as_str).map(str::to_string));

        let raw = match run_slackcli_json(&[
            "conversations",
            "unread",
            "--messages",
            "--max-conversations",
            "15",
            "--limit",
            "10",
            "--json",
        ])
        .await
        {
            Ok(v) => v,
            Err(_) => run_slackcli_json(&["conversations", "unread", "--json"]).await?,
        };

        let (mut candidates, scanned_conversations, scanned_threads) =
            extract_waiting_candidates(&raw, my_user_id.as_deref(), cutoff_secs);

        let triage_items: Vec<jev_checks::TriageItem> = candidates
            .iter()
            .map(|c| jev_checks::TriageItem {
                id: c.key.clone(),
                text: c.text.clone(),
                channel: c.channel_label.clone(),
                user: c.author_name.clone(),
            })
            .collect();

        let scores = jev_checks::triage(pool, triage_items).await;
        let jev_available = !scores.is_empty();

        let mut waiting = Vec::new();
        let mut filtered_out_count = 0usize;
        for mut item in candidates.drain(..) {
            let p = scores.get(&item.key).copied();
            item.needs_me_prob = p;
            let keep = if include_fyi {
                true
            } else if let Some(prob) = p {
                prob >= 0.45
            } else if !jev_available {
                // Fail-open on direct messages, group DMs, or explicit mentions if jev is unavailable.
                item.kind != "channel" || item.mention_count > 0
            } else {
                item.mention_count > 0
            };
            if keep {
                waiting.push(item);
            } else {
                filtered_out_count += 1;
            }
        }

        waiting.sort_by(|a, b| {
            b.needs_me_prob
                .unwrap_or(if b.mention_count > 0 { 0.85 } else { 0.5 })
                .partial_cmp(&a.needs_me_prob.unwrap_or(if a.mention_count > 0 { 0.85 } else { 0.5 }))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.mention_count.cmp(&a.mention_count))
                .then_with(|| b.latest_ts.cmp(&a.latest_ts))
        });

        Ok(SlackWaitingReport {
            hours,
            my_user_id,
            jev_filtered: jev_available && !include_fyi,
            scanned_conversations,
            scanned_threads,
            filtered_out_count,
            waiting,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SlackWaitingItem {
    pub key: String,
    /// `"dm"`, `"mpim"`, `"channel"`, or `"thread"`.
    pub kind: String,
    pub channel_id: String,
    pub channel_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_ts: Option<String>,
    pub latest_ts: String,
    pub author_id: String,
    pub author_name: String,
    pub text: String,
    pub message_count: usize,
    pub mention_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs_me_prob: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pr_hints: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub note_hints: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlackWaitingReport {
    pub hours: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub my_user_id: Option<String>,
    pub jev_filtered: bool,
    pub scanned_conversations: usize,
    pub scanned_threads: usize,
    pub filtered_out_count: usize,
    pub waiting: Vec<SlackWaitingItem>,
}

fn parse_slack_ts_secs(ts: &str) -> Option<i64> {
    ts.split('.').next()?.parse::<i64>().ok()
}

fn extract_hints(text: &str) -> (Vec<String>, Vec<String>) {
    let mut prs = Vec::new();
    let mut notes = Vec::new();
    for raw in text.split_whitespace() {
        let tok = raw.trim_matches(|c: char| matches!(c, '<' | '>' | '(' | ')' | '[' | ']' | ',' | '.' | ':' | ';' | '?' | '!' | '"' | '\'' | '`'));
        if tok.contains("/pull/") {
            if !prs.contains(&tok.to_string()) {
                prs.push(tok.to_string());
            }
        } else if let Some(rest) = tok.strip_prefix('#') {
            if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) && rest.len() <= 6 {
                let s = format!("#{rest}");
                if !prs.contains(&s) {
                    prs.push(s);
                }
            }
        }
        if tok.ends_with(".md") || tok.contains(".md#") {
            if !notes.contains(&tok.to_string()) {
                notes.push(tok.to_string());
            }
        }
    }
    (prs, notes)
}

fn extract_waiting_candidates(
    raw: &Value,
    my_user_id: Option<&str>,
    cutoff_secs: i64,
) -> (Vec<SlackWaitingItem>, usize, usize) {
    let mut user_names: HashMap<String, String> = HashMap::new();
    if let Some(users) = raw.get("users").and_then(Value::as_array) {
        for u in users {
            let Some(id) = u.get("id").and_then(Value::as_str) else { continue };
            let name = u
                .get("real_name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| u.get("name").and_then(Value::as_str))
                .unwrap_or(id);
            user_names.insert(id.to_string(), name.to_string());
        }
    }
    let resolve_user = |uid: &str| -> String {
        user_names
            .get(uid)
            .cloned()
            .unwrap_or_else(|| if uid.is_empty() { "someone".into() } else { uid.to_string() })
    };

    let mut out = Vec::new();
    let mut scanned_conversations = 0usize;
    let mut scanned_threads = 0usize;

    if let Some(channels) = raw.get("unread_channels").and_then(Value::as_array) {
        scanned_conversations = channels.len();
        for ch in channels {
            let Some(ch_id) = ch.get("id").and_then(Value::as_str) else { continue };
            let is_im = ch.get("is_im").and_then(Value::as_bool).unwrap_or(false);
            let is_mpim = ch.get("is_mpim").and_then(Value::as_bool).unwrap_or(false);
            let mention_count = ch.get("mention_count").and_then(Value::as_u64).unwrap_or(0);
            let raw_name = ch.get("name").and_then(Value::as_str).unwrap_or(ch_id);
            let channel_label = if is_im {
                format!("DM with {}", resolve_user(raw_name))
            } else if is_mpim {
                format!("Group DM ({raw_name})")
            } else {
                format!("#{raw_name}")
            };
            let kind = if is_im { "dm" } else if is_mpim { "mpim" } else { "channel" };

            let msgs = ch.get("messages").and_then(Value::as_array);
            let Some(msgs) = msgs else {
                // No messages array (e.g. beyond --max-conversations); include if DM or explicit mention.
                if is_im || is_mpim || mention_count > 0 {
                    out.push(SlackWaitingItem {
                        key: format!("ch:{ch_id}"),
                        kind: kind.into(),
                        channel_id: ch_id.into(),
                        channel_label,
                        thread_ts: None,
                        latest_ts: ch.get("latest").and_then(Value::as_str).unwrap_or("").into(),
                        author_id: String::new(),
                        author_name: "unread".into(),
                        text: format!("Unread messages in {raw_name} (call slack_read mode=channel to inspect)"),
                        message_count: 1,
                        mention_count,
                        needs_me_prob: None,
                        pr_hints: Vec::new(),
                        note_hints: Vec::new(),
                    });
                }
                continue;
            };

            let recent: Vec<&Value> = msgs
                .iter()
                .filter(|m| {
                    m.get("ts")
                        .and_then(Value::as_str)
                        .and_then(parse_slack_ts_secs)
                        .map(|s| s >= cutoff_secs)
                        .unwrap_or(true)
                })
                .collect();
            if recent.is_empty() {
                continue;
            }
            let Some(last) = recent.last() else { continue };
            let last_user = last.get("user").and_then(Value::as_str).unwrap_or("");
            if my_user_id.is_some() && Some(last_user) == my_user_id {
                continue;
            }
            let is_bot_only = recent.iter().all(|m| m.get("bot_id").and_then(Value::as_str).is_some());
            if is_bot_only && mention_count == 0 && !is_im {
                continue;
            }

            let combined = recent
                .iter()
                .filter_map(|m| {
                    let txt = m.get("text").and_then(Value::as_str)?.trim();
                    if txt.is_empty() { return None; }
                    let u = resolve_user(m.get("user").and_then(Value::as_str).unwrap_or(""));
                    Some(format!("{u}: {txt}"))
                })
                .collect::<Vec<_>>()
                .join("\n");
            if combined.trim().is_empty() {
                continue;
            }
            let (pr_hints, note_hints) = extract_hints(&combined);
            let latest_ts = last.get("ts").and_then(Value::as_str).unwrap_or("").to_string();
            let thread_ts = last
                .get("thread_ts")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            out.push(SlackWaitingItem {
                key: format!("ch:{ch_id}:{latest_ts}"),
                kind: kind.into(),
                channel_id: ch_id.into(),
                channel_label,
                thread_ts,
                latest_ts,
                author_id: last_user.into(),
                author_name: resolve_user(last_user),
                text: combined,
                message_count: recent.len(),
                mention_count,
                needs_me_prob: None,
                pr_hints,
                note_hints,
            });
        }
    }

    if let Some(items) = raw.pointer("/threads/items").and_then(Value::as_array) {
        scanned_threads = items.len();
        for th in items {
            let Some(ch_id) = th.get("channel_id").and_then(Value::as_str) else { continue };
            let Some(thread_ts) = th.get("thread_ts").and_then(Value::as_str) else { continue };
            let replies = th
                .get("unread_replies")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let recent: Vec<&Value> = replies
                .iter()
                .filter(|m| {
                    m.get("ts")
                        .and_then(Value::as_str)
                        .and_then(parse_slack_ts_secs)
                        .map(|s| s >= cutoff_secs)
                        .unwrap_or(true)
                })
                .collect();
            if recent.is_empty() {
                continue;
            }
            let Some(last) = recent.last() else { continue };
            let last_user = last.get("user").and_then(Value::as_str).unwrap_or("");
            if my_user_id.is_some() && Some(last_user) == my_user_id {
                continue;
            }
            let root_text = th
                .pointer("/root/text")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let replies_text = recent
                .iter()
                .filter_map(|m| {
                    let txt = m.get("text").and_then(Value::as_str)?.trim();
                    if txt.is_empty() { return None; }
                    let u = resolve_user(m.get("user").and_then(Value::as_str).unwrap_or(""));
                    Some(format!("{u}: {txt}"))
                })
                .collect::<Vec<_>>()
                .join("\n");
            let combined = if root_text.is_empty() {
                replies_text
            } else {
                format!("[Thread root] {root_text}\n{replies_text}")
            };
            if combined.trim().is_empty() {
                continue;
            }
            let (pr_hints, note_hints) = extract_hints(&combined);
            let latest_ts = last.get("ts").and_then(Value::as_str).unwrap_or(thread_ts).to_string();

            out.push(SlackWaitingItem {
                key: format!("th:{ch_id}:{thread_ts}"),
                kind: "thread".into(),
                channel_id: ch_id.into(),
                channel_label: format!("Thread in {ch_id}"),
                thread_ts: Some(thread_ts.into()),
                latest_ts,
                author_id: last_user.into(),
                author_name: resolve_user(last_user),
                text: combined,
                message_count: recent.len(),
                mention_count: 1,
                needs_me_prob: None,
                pr_hints,
                note_hints,
            });
        }
    }

    (out, scanned_conversations, scanned_threads)
}

/// What one delivery attempt produced.
#[derive(Debug, Clone, Default)]
pub struct SendOutcome {
    pub status: String,
    pub permalink: Option<String>,
    pub error_text: Option<String>,
    pub channel_id: Option<String>,
    pub ts: Option<String>,
}

impl From<(String, Option<String>, Option<String>)> for SendOutcome {
    fn from((status, permalink, error_text): (String, Option<String>, Option<String>)) -> Self {
        Self { status, permalink, error_text, ..Default::default() }
    }
}

impl SendOutcome {
    fn failed(err: impl ToString) -> Self {
        Self { status: "failed".into(), error_text: Some(err.to_string()), ..Default::default() }
    }
}

/// A body is Block Kit when it is a JSON array of blocks, or an object with a `blocks` array
/// (optionally with a `text` notification fallback). Returns (blocks JSON, fallback text).
pub fn parse_block_kit(body: &str) -> Option<(String, String)> {
    let t = body.trim();
    if !(t.starts_with('[') || t.starts_with('{')) {
        return None;
    }
    let val: Value = serde_json::from_str(t).ok()?;
    let (blocks, text) = match &val {
        Value::Array(_) => (val.clone(), None),
        Value::Object(o) => (
            o.get("blocks").filter(|b| b.is_array())?.clone(),
            o.get("text").and_then(Value::as_str).map(str::to_string),
        ),
        _ => return None,
    };
    let arr = blocks.as_array()?;
    if arr.is_empty() || !arr.iter().all(|b| b.get("type").and_then(Value::as_str).is_some()) {
        return None;
    }
    let fallback = text.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
        let mut parts = Vec::new();
        collect_block_text(&blocks, &mut parts);
        let joined = parts.join("\n");
        let clipped: String = joined.chars().take(300).collect();
        if clipped.trim().is_empty() { "New message".to_string() } else { clipped }
    });
    Some((blocks.to_string(), fallback))
}

fn collect_block_text(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(o) => {
            if let Some(Value::String(s)) = o.get("text") {
                out.push(s.clone());
            }
            for (k, child) in o {
                if k != "text" || !child.is_string() {
                    collect_block_text(child, out);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|c| collect_block_text(c, out)),
        _ => {}
    }
}

/// Slack ts from a permalink's `p1712345678123456` segment, and the channel id before it.
fn coords_from_permalink(permalink: &str) -> (Option<String>, Option<String>) {
    let mut segs = permalink.trim_end_matches('/').rsplit('/');
    let last = segs.next().unwrap_or("");
    let last = last.split('?').next().unwrap_or(last);
    let chan = segs.next().map(str::to_string);
    let ts = last.strip_prefix('p').filter(|d| d.len() > 6 && d.chars().all(|c| c.is_ascii_digit())).map(|d| {
        let (a, b) = d.split_at(d.len() - 6);
        format!("{a}.{b}")
    });
    (chan.filter(|_| ts.is_some()), ts)
}

async fn execute_slackcli_send(recipient_id: &str, body: &str, thread_ts: Option<&str>) -> SendOutcome {
    let blocks = parse_block_kit(body);
    let text = blocks.as_ref().map(|(_, fb)| fb.as_str()).unwrap_or(body);

    let mut tmp = match NamedTempFile::new() {
        Ok(t) => t,
        Err(e) => return SendOutcome::failed(e),
    };
    if let Err(e) = tmp.write_all(text.as_bytes()).and_then(|_| tmp.flush()) {
        return SendOutcome::failed(e);
    }
    let tmp_path = tmp.path().to_string_lossy().to_string();

    // Blocks go through a file too: large JSON on argv is fragile.
    let mut blocks_tmp = None;
    if let Some((json, _)) = &blocks {
        let mut f = match NamedTempFile::new() {
            Ok(t) => t,
            Err(e) => return SendOutcome::failed(e),
        };
        if let Err(e) = f.write_all(json.as_bytes()).and_then(|_| f.flush()) {
            return SendOutcome::failed(e);
        }
        blocks_tmp = Some(f);
    }

    let mut args: Vec<String> = vec![
        "messages".into(),
        "send".into(),
        "--recipient-id".into(),
        recipient_id.into(),
        "--message-file".into(),
        tmp_path,
        "--json".into(),
    ];
    if let Some(f) = &blocks_tmp {
        args.push("--blocks".into());
        args.push(format!("@{}", f.path().to_string_lossy()));
    }
    if let Some(t) = thread_ts.filter(|t| !t.trim().is_empty()) {
        args.push("--thread-ts".into());
        args.push(t.trim().into());
    }

    let output = slackcli_command("slackcli").args(&args).output().await;

    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let v = extract_json_block(&stdout);
            let field = |k: &str| {
                v.as_ref().and_then(|v| {
                    v.get(k)
                        .or_else(|| v.get("message").and_then(|m| m.get(k)))
                        .and_then(|p| p.as_str())
                        .map(|s| s.to_string())
                })
            };
            let permalink = field("permalink");
            let (pl_chan, pl_ts) = permalink.as_deref().map(coords_from_permalink).unwrap_or((None, None));
            SendOutcome {
                status: "sent".into(),
                channel_id: field("channel_id").or_else(|| field("channel")).or(pl_chan),
                ts: field("ts").or(pl_ts),
                permalink,
                error_text: None,
            }
        }
        Ok(out) => {
            let err = slackcli_error_text(&String::from_utf8_lossy(&out.stderr));
            let err = if err.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { err };
            SendOutcome::failed(err)
        }
        Err(err) => SendOutcome::failed(err),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SlackReaction {
    pub name: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlackMessage {
    pub ts: String,
    pub thread_ts: Option<String>,
    pub user: Option<String>,
    pub user_name: Option<String>,
    pub text: String,
    pub reply_count: u64,
    pub reactions: Vec<SlackReaction>,
    pub is_bot: bool,
    pub files: Vec<SlackFile>,
}

/// A file attached to a message. `kind` is "audio" | "video" | "other".
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackFile {
    pub id: String,
    pub name: String,
    pub kind: String,
}

fn parse_files(m: &Value) -> Vec<SlackFile> {
    m.get("files")
        .and_then(Value::as_array)
        .map(|fs| {
            fs.iter()
                .filter_map(|f| {
                    let id = f.get("id").and_then(Value::as_str)?.to_string();
                    let name = ["name", "title"]
                        .iter()
                        .find_map(|k| f.get(*k).and_then(Value::as_str).filter(|s| !s.is_empty()))
                        .unwrap_or(&id)
                        .to_string();
                    let mime = f.get("mimetype").and_then(Value::as_str).unwrap_or("");
                    let ft = f.get("filetype").and_then(Value::as_str).unwrap_or("");
                    let kind = if mime.starts_with("audio/") || matches!(ft, "mp3" | "m4a" | "wav" | "ogg" | "aac") {
                        "audio"
                    } else if mime.starts_with("video/") || matches!(ft, "mp4" | "mov" | "webm" | "mkv") {
                        "video"
                    } else {
                        "other"
                    };
                    Some(SlackFile { id, name, kind: kind.to_string() })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
pub struct SlackConversation {
    pub channel_id: String,
    pub has_more: bool,
    pub messages: Vec<SlackMessage>,
}

/// Normalises `slackcli conversations read --json` output; resolves user names from its `users`.
pub fn parse_conversation(channel: &str, val: &Value) -> SlackConversation {
    let mut names = std::collections::HashMap::new();
    if let Some(users) = val.get("users").and_then(Value::as_array) {
        for u in users {
            let Some(id) = u.get("id").and_then(Value::as_str) else { continue };
            let p = u.get("profile");
            let pick = |k: &str| {
                p.and_then(|p| p.get(k))
                    .or_else(|| u.get(k))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            };
            if let Some(n) = pick("display_name").or_else(|| pick("real_name")).or_else(|| pick("name")) {
                names.insert(id.to_string(), n);
            }
        }
    }
    let messages = val
        .get("messages")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let ts = m.get("ts").and_then(Value::as_str)?.to_string();
                    let user = m.get("user").and_then(Value::as_str).map(str::to_string);
                    let user_name = user
                        .as_ref()
                        .and_then(|u| names.get(u).cloned())
                        .or_else(|| m.get("user_name").and_then(Value::as_str).map(str::to_string))
                        .or_else(|| m.get("username").and_then(Value::as_str).map(str::to_string));
                    let reactions = m
                        .get("reactions")
                        .and_then(Value::as_array)
                        .map(|rs| {
                            rs.iter()
                                .filter_map(|r| {
                                    Some(SlackReaction {
                                        name: r.get("name").and_then(Value::as_str)?.to_string(),
                                        count: r.get("count").and_then(Value::as_u64).unwrap_or(1),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(SlackMessage {
                        thread_ts: m.get("thread_ts").and_then(Value::as_str).map(str::to_string),
                        user,
                        user_name,
                        text: m.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                        reply_count: m.get("reply_count").and_then(Value::as_u64).unwrap_or(0),
                        reactions,
                        is_bot: m.get("bot_id").map(|b| !b.is_null()).unwrap_or(false),
                        files: parse_files(m),
                        ts,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    SlackConversation {
        channel_id: val
            .get("channel_id")
            .and_then(Value::as_str)
            .unwrap_or(channel)
            .to_string(),
        has_more: val.get("has_more").and_then(Value::as_bool).unwrap_or(false),
        messages,
    }
}

/// Runs a template's AI skill headlessly (`claude -p`) and returns the drafted message text.
/// Draft only: the run gets no MCP servers and Bash is limited to read-only `gh` calls, so the
/// skill cannot post to Slack itself; the user still reviews and sends the result.
pub async fn draft_with_skill(skill_command: &str, template_body: &str, context: &str, today: &str) -> anyhow::Result<String> {
    let format_hint = if parse_block_kit(template_body).is_some() {
        "The template is Slack Block Kit JSON. Return ONLY the filled Block Kit JSON (same shape), no code fences."
    } else {
        "Return ONLY the final Slack mrkdwn message text, no preamble and no code fences."
    };
    let prompt = format!(
        "{skill_command} {context}\n\n\
         ---\n\
         DRAFT MODE (Workbench): Do NOT post, send or schedule anything to Slack or anywhere else. \
         Gather what you need, then fill this message template and output it as your final answer. \
         Today is {today}. Replace every {{{{placeholder}}}} in it. {format_hint}\n\n\
         Template:\n{template_body}\n"
    );
    let allowed = "Read,Grep,Glob,WebFetch,Bash(gh pr view:*),Bash(gh pr diff:*),Bash(gh pr list:*),Bash(gh issue view:*),Bash(gh issue list:*),Bash(gh api:*),Bash(git log:*)";
    let disallowed = "Edit,Write,NotebookEdit,Bash(slackcli:*),Bash(curl:*)";
    let run = Command::new("claude")
        .args([
            "-p",
            &prompt,
            "--output-format",
            "json",
            // dontAsk: anything not in --allowedTools is denied, whatever the user's default
            // mode is (an inherited `auto` mode could otherwise approve other Bash commands).
            "--permission-mode",
            "dontAsk",
            "--strict-mcp-config",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
            "--allowedTools",
            allowed,
            "--disallowedTools",
            disallowed,
        ])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(300), run)
        .await
        .map_err(|_| anyhow::anyhow!("AI draft timed out after 5 minutes"))??;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let val = extract_json_block(&stdout);
    if let Some(v) = &val {
        if v.get("is_error").and_then(Value::as_bool) == Some(true) {
            anyhow::bail!(
                "AI draft failed: {}",
                v.get("result").and_then(Value::as_str).unwrap_or("unknown error")
            );
        }
        if let Some(r) = v.get("result").and_then(Value::as_str) {
            return Ok(strip_code_fence(r));
        }
    }
    anyhow::bail!(
        "AI draft failed (exit {:?}): {}",
        out.status.code(),
        String::from_utf8_lossy(&out.stderr).trim().chars().take(800).collect::<String>()
    )
}

fn strip_code_fence(s: &str) -> String {
    let t = s.trim();
    if let Some(rest) = t.strip_prefix("```") {
        let rest = rest.split_once('\n').map(|(_, r)| r).unwrap_or("");
        return rest.trim_end().trim_end_matches("```").trim().to_string();
    }
    t.to_string()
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

static WORKSPACE: std::sync::OnceLock<std::sync::RwLock<String>> = std::sync::OnceLock::new();

fn workspace_cell() -> &'static std::sync::RwLock<String> {
    WORKSPACE.get_or_init(|| std::sync::RwLock::new(String::new()))
}

/// Sets the Slack workspace every spawned slackcli uses (`slack_workspace` setting; empty =
/// slackcli's stored default). Returns true when the value changed.
pub fn set_slack_workspace(ws: &str) -> bool {
    let ws = ws.trim();
    let Ok(mut g) = workspace_cell().write() else { return false };
    if *g == ws {
        return false;
    }
    *g = ws.to_string();
    true
}

pub fn slack_workspace() -> String {
    workspace_cell().read().map(|g| g.clone()).unwrap_or_default()
}

/// Every slackcli process Workbench spawns goes through this so it honours the chosen workspace.
pub fn slackcli_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    apply_workspace(&mut cmd, &slack_workspace());
    cmd
}

pub(crate) fn apply_workspace(cmd: &mut Command, ws: &str) {
    if !ws.trim().is_empty() {
        cmd.env("SLACKCLI_WORKSPACE", ws.trim());
    }
}

pub(crate) async fn run_slackcli_json(args: &[&str]) -> anyhow::Result<Value> {
    run_slackcli_json_opt(args)
        .await?
        .ok_or_else(|| anyhow::anyhow!("slackcli did not return JSON output"))
}

/// Like [`run_slackcli_json`], but a successful run with no JSON on stdout (slackcli prints
/// nothing for an empty result) is `Ok(None)` instead of an error.
pub(crate) async fn run_slackcli_json_opt(args: &[&str]) -> anyhow::Result<Option<Value>> {
    let out = slackcli_command("slackcli").args(args).stdin(std::process::Stdio::null()).output().await?;
    if !out.status.success() {
        anyhow::bail!(
            "slackcli {} failed: {}",
            args.iter().take(2).copied().collect::<Vec<_>>().join(" "),
            slackcli_error_text(&String::from_utf8_lossy(&out.stderr))
        );
    }
    Ok(extract_json_block(&String::from_utf8_lossy(&out.stdout)))
}

/// With `--json`, slackcli's last stderr line on failure is
/// `{"error":{code,message,hint?,retryable}}`; turn it into "message (hint)".
/// Anything else is returned trimmed as it is.
pub fn slackcli_error_text(stderr: &str) -> String {
    let last = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if let Ok(v) = serde_json::from_str::<Value>(last) {
        if let Some(e) = v.get("error") {
            let msg = e.get("message").and_then(Value::as_str).unwrap_or("").trim();
            let hint = e.get("hint").and_then(Value::as_str).map(str::trim).filter(|h| !h.is_empty());
            if !msg.is_empty() {
                return match hint {
                    Some(h) => format!("{msg} ({h})"),
                    None => msg.to_string(),
                };
            }
        }
    }
    stderr.trim().to_string()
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

async fn fetch_all_usergroups() -> anyhow::Result<Vec<(i64, SlackSearchResult)>> {
    let val = run_slackcli_json(&["usergroups", "list", "--json", "--fields", "id,handle,name,user_count"]).await?;
    Ok(parse_usergroups(&val))
}

/// `slackcli usergroups list --json` as directory items of kind "group" (label `@handle`,
/// extra = the group's name). Groups sort after channels and people.
pub fn parse_usergroups(val: &Value) -> Vec<(i64, SlackSearchResult)> {
    let Some(arr) = val.get("usergroups").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|g| {
            let id = g.get("id")?.as_str()?;
            let handle = g.get("handle").and_then(Value::as_str).map(|h| h.trim_start_matches('@')).filter(|h| !h.is_empty());
            let name = g.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).map(str::to_string);
            let label = match handle {
                Some(h) => format!("@{h}"),
                None => format!("@{}", name.as_deref().unwrap_or(id)),
            };
            Some((2, SlackSearchResult { id: id.to_string(), label, kind: "group".to_string(), extra: name }))
        })
        .collect()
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

/// Limit for one `slackcli search` call (epic #1 D9).
pub const SLACK_SEARCH_TIMEOUT: Duration = Duration::from_secs(30);

/// Runs `<program> search <channels|people> <q> --json` with a time limit and
/// interprets the result (see [`interpret_slackcli_search`]). `program` and
/// `limit` are parameters so tests can inject a fake CLI and a short limit.
pub async fn run_slackcli_search(
    program: &str,
    kind: &str,
    q: &str,
    limit: Duration,
) -> anyhow::Result<Vec<SlackSearchResult>> {
    let sub = match kind {
        "people" | "person" => "people",
        _ => "channels",
    };
    let run = slackcli_command(program)
        .args(["search", sub, q, "--json"])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = match tokio::time::timeout(limit, run).await {
        Err(_) => anyhow::bail!("Slack search timed out. Try again in a moment."),
        Ok(Err(e)) => anyhow::bail!("Slack search could not start slackcli: {e}"),
        Ok(Ok(out)) => out,
    };
    interpret_slackcli_search(
        sub,
        out.status.success(),
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )
}

/// One message-search hit.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackMessageHit {
    pub channel_id: String,
    pub channel_name: String,
    pub ts: String,
    pub user: String,
    pub text: String,
    pub permalink: Option<String>,
}

/// Runs `slackcli search messages <q> --json --limit 20` with a time limit.
pub async fn run_slackcli_message_search(program: &str, q: &str, limit: Duration) -> anyhow::Result<Vec<SlackMessageHit>> {
    let run = slackcli_command(program)
        .args([
            "search", "messages", q, "--json", "--limit", "20", "--fields",
            "ts,user,username,text,channel.id,channel.name,permalink",
        ])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = match tokio::time::timeout(limit, run).await {
        Err(_) => anyhow::bail!("Slack search timed out. Try again in a moment."),
        Ok(Err(e)) => anyhow::bail!("Slack search could not start slackcli: {e}"),
        Ok(Ok(out)) => out,
    };
    if !out.status.success() {
        anyhow::bail!("Slack search failed: {}", slackcli_error_text(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(extract_json_block(&String::from_utf8_lossy(&out.stdout)).map(|v| parse_message_hits(&v)).unwrap_or_default())
}

/// `search messages --json` output (`{matches:[{ts,user,username,text,channel:{id,name},permalink}]}`).
/// `user` is the display name when slackcli resolved one, else the username, else the user id.
pub fn parse_message_hits(val: &Value) -> Vec<SlackMessageHit> {
    let Some(arr) = val.get("matches").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|m| {
            let ts = m.get("ts").and_then(Value::as_str)?.to_string();
            let channel_id = m.pointer("/channel/id").and_then(Value::as_str)?.to_string();
            let channel_name = m
                .pointer("/channel/name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&channel_id)
                .to_string();
            let pick = |k: &str| m.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
            let user = pick("username").or_else(|| pick("user")).unwrap_or("").to_string();
            Some(SlackMessageHit {
                channel_id,
                channel_name,
                ts,
                user,
                text: m.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                permalink: pick("permalink").map(str::to_string),
            })
        })
        .collect()
}

/// A clip/huddle transcript (cues dropped).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SlackTranscript {
    pub id: String,
    pub name: String,
    pub text: String,
}

/// `slackcli files transcript <id> --json` output (`{id,name,locale,status,cues,text}`).
pub fn parse_transcript(file: &str, val: &Value) -> anyhow::Result<SlackTranscript> {
    let text = val.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if text.is_empty() {
        anyhow::bail!("This file has no transcript yet");
    }
    let id = val.get("id").and_then(Value::as_str).unwrap_or(file).to_string();
    let name = val.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(&id).to_string();
    Ok(SlackTranscript { id, name, text })
}

pub async fn fetch_transcript(file: &str) -> anyhow::Result<SlackTranscript> {
    let val = run_slackcli_json(&["files", "transcript", file, "--json", "--fields", "start"]).await?;
    // `--fields` limits only the cues; id and name stay as top-level keys.
    parse_transcript(file, &val)
}

/// Turns one `slackcli search` run into results. Exit 0 with empty or
/// non-JSON output (for example "No channels found") is an empty result;
/// a non-zero exit is a plain-language error, never the raw stderr dump.
pub fn interpret_slackcli_search(
    sub: &str,
    success: bool,
    stdout: &str,
    stderr: &str,
) -> anyhow::Result<Vec<SlackSearchResult>> {
    if !success {
        let reason = extract_json_block(stderr)
            .or_else(|| extract_json_block(stdout))
            .and_then(|v| {
                v.pointer("/error/message")
                    .or_else(|| v.get("error"))
                    .and_then(Value::as_str)
                    .map(|m| m.trim().trim_end_matches('.').chars().take(200).collect::<String>())
            })
            .filter(|m| !m.is_empty());
        match reason {
            Some(m) => anyhow::bail!("Slack search failed: {m}. Check that slackcli is signed in."),
            None => anyhow::bail!("Slack search failed. Check that slackcli is signed in."),
        }
    }
    if extract_json_block(stdout).is_none() {
        return Ok(Vec::new());
    }
    parse_slackcli_search_json(sub, stdout)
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

    #[test]
    fn workspace_env_follows_the_setting() {
        let env_of = |ws: &str| {
            let mut cmd = Command::new("true");
            apply_workspace(&mut cmd, ws);
            cmd.as_std().get_envs().find(|(k, _)| *k == "SLACKCLI_WORKSPACE").and_then(|(_, v)| v.map(|v| v.to_string_lossy().to_string()))
        };
        assert_eq!(env_of("T123"), Some("T123".to_string()));
        assert_eq!(env_of("  "), None);
        assert_eq!(env_of(""), None);
        // the process-global feeds slackcli_command
        set_slack_workspace("Acme");
        let cmd = slackcli_command("true");
        assert!(cmd.as_std().get_envs().any(|(k, v)| k == "SLACKCLI_WORKSPACE" && v.is_some_and(|v| v == "Acme")));
        assert!(!set_slack_workspace("Acme"));
        set_slack_workspace("");
        assert!(!slackcli_command("true").as_std().get_envs().any(|(k, _)| k == "SLACKCLI_WORKSPACE"));
    }

    use super::*;

    #[test]
    fn message_hits_parse() {
        let v = serde_json::json!({"query":"x","matches":[
            {"ts":"1.2","user":"U1","username":"ann","text":"hello","channel":{"id":"C1","name":"dev"},"permalink":"https://a.slack.com/archives/C1/p12"},
            {"ts":"3.4","user":null,"text":"x","channel":{"id":"C2"}},
            {"text":"no ts"}
        ]});
        let hits = parse_message_hits(&v);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].user, "ann");
        assert_eq!(hits[0].channel_name, "dev");
        assert_eq!(hits[0].permalink.as_deref(), Some("https://a.slack.com/archives/C1/p12"));
        assert_eq!(hits[1].channel_name, "C2");
        assert!(hits[1].permalink.is_none());
        assert!(parse_message_hits(&serde_json::json!({"matches":[]})).is_empty());
    }

    #[test]
    fn conversation_parses_files() {
        let v = serde_json::json!({"messages":[{"ts":"1.0","text":"clip","files":[
            {"id":"F1","name":"standup.mp4","mimetype":"video/mp4"},
            {"id":"F2","title":"call","filetype":"m4a"},
            {"id":"F3","name":"a.pdf","mimetype":"application/pdf"}
        ]},{"ts":"2.0","text":"plain"}]});
        let c = parse_conversation("C1", &v);
        let kinds: Vec<_> = c.messages[0].files.iter().map(|f| (f.id.as_str(), f.name.as_str(), f.kind.as_str())).collect();
        assert_eq!(kinds, [("F1", "standup.mp4", "video"), ("F2", "call", "audio"), ("F3", "a.pdf", "other")]);
        assert!(c.messages[1].files.is_empty());
    }

    #[test]
    fn usergroups_become_group_items() {
        let v = serde_json::json!({"usergroup_count":2,"usergroups":[
            {"id":"S1","handle":"backend","name":"Backend team","user_count":4},
            {"id":"S2","name":"Ops"},
            {"handle":"x"}
        ]});
        let g = parse_usergroups(&v);
        assert_eq!(g.len(), 2);
        assert_eq!((g[0].1.label.as_str(), g[0].1.kind.as_str(), g[0].1.extra.as_deref()), ("@backend", "group", Some("Backend team")));
        assert_eq!(g[1].1.label, "@Ops");
        assert!(parse_usergroups(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn transcript_parses_text_and_rejects_empty() {
        let v = serde_json::json!({"id":"F1","name":"Clip","status":"ready","cues":[{"start":"0"}],"text":"hello\nworld"});
        let t = parse_transcript("F1", &v).unwrap();
        assert_eq!((t.id.as_str(), t.name.as_str(), t.text.as_str()), ("F1", "Clip", "hello\nworld"));
        assert!(parse_transcript("F1", &serde_json::json!({"text":" "})).is_err());
    }

    #[test]
    fn slack_search_exit_zero_without_json_is_empty() {
        let none = "- Searching channels for \"x\"...\n\u{2714} No channels found";
        assert!(interpret_slackcli_search("channels", true, none, "").unwrap().is_empty());
        assert!(interpret_slackcli_search("channels", true, "", "").unwrap().is_empty());
        assert!(interpret_slackcli_search("people", true, "No people found\n", "").unwrap().is_empty());
    }

    #[test]
    fn slack_search_exit_zero_with_json_parses_rows() {
        let raw = r#"{"query":"dc","channels":[{"id":"C2","name":"dc-supports","is_archived":false}]}"#;
        let res = interpret_slackcli_search("channels", true, raw, "").unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].id, "C2");
    }

    #[test]
    fn slack_search_non_zero_exit_is_plain_error() {
        let err = interpret_slackcli_search(
            "channels",
            false,
            "",
            "Error: something\n    at Object.<anonymous> (/x/y.js:1:1)\n    at stack frames",
        )
        .unwrap_err()
        .to_string();
        assert_eq!(err, "Slack search failed. Check that slackcli is signed in.");
        assert!(!err.contains("stack"));

        let err = interpret_slackcli_search(
            "channels",
            false,
            r#"{"error":{"code":"x","message":"Workspace not found"}}"#,
            "",
        )
        .unwrap_err()
        .to_string();
        assert_eq!(err, "Slack search failed: Workspace not found. Check that slackcli is signed in.");
    }

    #[cfg(unix)]
    fn fake_cli(dir: &std::path::Path, script: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join("fake-slackcli");
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn slack_search_runs_cli_and_handles_empty_failure_and_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let empty = fake_cli(dir.path(), "echo '- Searching...'; echo 'No channels found'");
        let res = run_slackcli_search(&empty, "channels", "x", Duration::from_secs(10)).await.unwrap();
        assert!(res.is_empty());

        let failing = fake_cli(dir.path(), "echo 'boom trace' >&2; exit 1");
        let err = run_slackcli_search(&failing, "channels", "x", Duration::from_secs(10)).await.unwrap_err();
        assert_eq!(err.to_string(), "Slack search failed. Check that slackcli is signed in.");

        let slow = fake_cli(dir.path(), "sleep 5");
        let started = Instant::now();
        let err = run_slackcli_search(&slow, "channels", "x", Duration::from_millis(200)).await.unwrap_err();
        assert!(err.to_string().contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }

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
                None,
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
                None,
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
                None,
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
                None,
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

    #[test]
    fn block_kit_detection_and_fallback_text() {
        assert!(parse_block_kit("Hello *world*").is_none());
        assert!(parse_block_kit("[not json").is_none());
        assert!(parse_block_kit("[]").is_none());
        assert!(parse_block_kit(r#"[{"no_type":1}]"#).is_none());

        let (blocks, fb) = parse_block_kit(
            r#"[{"type":"header","text":{"type":"plain_text","text":"Standup"}},
                {"type":"section","text":{"type":"mrkdwn","text":"*Today* ship it"}}]"#,
        )
        .unwrap();
        assert!(blocks.starts_with('['));
        assert_eq!(fb, "Standup\n*Today* ship it");

        let (_, fb) = parse_block_kit(r#"{"text":"Release out","blocks":[{"type":"divider"}]}"#).unwrap();
        assert_eq!(fb, "Release out");
        let (_, fb) = parse_block_kit(r#"{"blocks":[{"type":"divider"}]}"#).unwrap();
        assert_eq!(fb, "New message");
    }

    #[test]
    fn permalink_coords() {
        let (c, t) = coords_from_permalink("https://acme.slack.com/archives/C0123/p1712345678123456");
        assert_eq!(c.as_deref(), Some("C0123"));
        assert_eq!(t.as_deref(), Some("1712345678.123456"));
        let (c, t) = coords_from_permalink("https://acme.slack.com/archives/C0123/p1712345678123456?thread_ts=1.2");
        assert_eq!((c.as_deref(), t.as_deref()), (Some("C0123"), Some("1712345678.123456")));
        assert_eq!(coords_from_permalink("https://slack/p1"), (None, None));
    }

    #[test]
    fn parses_conversation_with_user_names_and_reactions() {
        let val: Value = serde_json::from_str(
            r#"{"channel_id":"C9","has_more":true,
                "messages":[
                  {"ts":"1.1","user":"U1","text":"hi","reply_count":2,"thread_ts":"1.1",
                   "reactions":[{"name":"eyes","count":3,"users":["U2"]}]},
                  {"ts":"1.2","bot_id":"B1","username":"deploybot","text":"done"},
                  {"text":"no ts, dropped"}
                ],
                "users":[{"id":"U1","profile":{"display_name":"","real_name":"Ana"}}]}"#,
        )
        .unwrap();
        let c = parse_conversation("general", &val);
        assert_eq!(c.channel_id, "C9");
        assert!(c.has_more);
        assert_eq!(c.messages.len(), 2);
        assert_eq!(c.messages[0].user_name.as_deref(), Some("Ana"));
        assert_eq!(c.messages[0].reply_count, 2);
        assert_eq!(c.messages[0].reactions[0].name, "eyes");
        assert_eq!(c.messages[0].reactions[0].count, 3);
        assert!(c.messages[1].is_bot);
        assert_eq!(c.messages[1].user_name.as_deref(), Some("deploybot"));
    }

    #[test]
    fn strips_code_fences_from_drafts() {
        assert_eq!(strip_code_fence("```json\n[1]\n```"), "[1]");
        assert_eq!(strip_code_fence("  plain  "), "plain");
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

        #[test]
        fn waiting_candidates_filters_self_old_and_extracts_hints() {
            let now = 1_700_000_000i64;
            let cutoff = now - 24 * 3600;
            let raw = json!({
                "users": [
                    { "id": "U_ME", "real_name": "Siam" },
                    { "id": "U_ALICE", "real_name": "Alice" }
                ],
                "unread_channels": [
                    {
                        "id": "D1",
                        "name": "U_ALICE",
                        "is_im": true,
                        "mention_count": 1,
                        "messages": [
                            { "ts": format!("{}.000100", now - 600), "user": "U_ALICE", "text": "Hey can you review PR #42 and docs/prd.md?" }
                        ]
                    },
                    {
                        "id": "D2",
                        "name": "U_ALICE",
                        "is_im": true,
                        "mention_count": 0,
                        "messages": [
                            { "ts": format!("{}.000100", now - 300), "user": "U_ME", "text": "Sure, on it!" }
                        ]
                    },
                    {
                        "id": "C_OLD",
                        "name": "general",
                        "is_im": false,
                        "mention_count": 0,
                        "messages": [
                            { "ts": format!("{}.000100", cutoff - 3600), "user": "U_ALICE", "text": "Old message" }
                        ]
                    }
                ],
                "threads": {
                    "items": [
                        {
                            "channel_id": "C_ENG",
                            "thread_ts": format!("{}.000001", now - 7200),
                            "root": { "text": "Release checklist" },
                            "unread_replies": [
                                { "ts": format!("{}.000200", now - 120), "user": "U_ALICE", "text": "Are we good to ship https://github.com/org/repo/pull/99 ?" }
                            ]
                        }
                    ]
                }
            });

            let (items, chs, ths) = crate::services::slack::extract_waiting_candidates(&raw, Some("U_ME"), cutoff);
            assert_eq!(chs, 3);
            assert_eq!(ths, 1);
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].channel_id, "D1");
            assert_eq!(items[0].author_name, "Alice");
            assert_eq!(items[0].pr_hints, vec!["#42"]);
            assert_eq!(items[0].note_hints, vec!["docs/prd.md"]);
            assert_eq!(items[1].kind, "thread");
            assert_eq!(items[1].pr_hints, vec!["https://github.com/org/repo/pull/99"]);
        }
    }
}
