//! Unified "Needs Attention" aggregator and SSE alert broadcaster.
//!
//! Fast tick (5s): active alerts from runs (`waiting_for_input`, recent `failed`,
//! `jev_health` looping/stuck) and active coordinator runs (`needs_you`).
//! Slow tick (90s, cached): passive items from pinned projects' GitHub PRs
//! (failing CI / review needed) and blocked `tsk` tasks.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use tokio::sync::broadcast;

use crate::{
    models::{ProjectRecord, RunRecord},
    services::{coordinator_monitor, github, run_health::RunHealth, tsk},
    state::AppState,
};

const FAST_INTERVAL: Duration = Duration::from_secs(5);
const PASSIVE_TTL: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AttentionItem {
    pub key: String,
    /// `run_waiting` | `run_failed` | `run_unhealthy` | `coordinator_stall` | `hermes_budget`
    /// | `pr_failing_ci` | `pr_needs_review` | `tsk_blocked` | `tsk_reminder` | `mcp_confirmation` | `notification` | `slack_sweep` | `slack_saved`
    pub kind: String,
    /// `urgent` | `warning` | `info`
    pub severity: String,
    /// True for high-signal events that should trigger active notifications.
    pub notify: bool,
    pub title: String,
    pub subtitle: String,
    pub timestamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr_number: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// MCP confirmation token (`mcp_confirmation` only); used to approve or deny.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// Front-door chat that raised it (`notification` only); clients open that chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snoozed_until: Option<String>,
    pub dismissed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AttentionSnapshot {
    pub items: Vec<AttentionItem>,
    pub active_count: usize,
    pub passive_count: usize,
    pub total_count: usize,
    pub snoozed_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttentionStreamEvent {
    Snapshot { snapshot: AttentionSnapshot },
    Alert { item: AttentionItem },
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct AttentionStateRow {
    item_key: String,
    dismissed_at: Option<String>,
    snoozed_until: Option<String>,
}

struct PassiveCache {
    items: Vec<AttentionItem>,
    fetched_at: Option<Instant>,
}

pub struct AttentionHub {
    tx: broadcast::Sender<AttentionStreamEvent>,
    snapshot: RwLock<AttentionSnapshot>,
    /// Active alert keys currently live; used to emit `Alert` only on transitions into live set.
    seen_alerts: RwLock<HashSet<String>>,
    /// Guard so the very first startup tick doesn't blast notifications for pre-existing items.
    initialized: RwLock<bool>,
    passive: tokio::sync::Mutex<PassiveCache>,
    /// Hermes budget / allowance alerts, pushed by the attention loop.
    hermes_alerts: RwLock<Vec<AttentionItem>>,
}

impl AttentionHub {
    pub fn new() -> Arc<Self> {
        let (tx, _) = broadcast::channel(128);
        Arc::new(Self {
            tx,
            snapshot: RwLock::new(AttentionSnapshot {
                updated_at: Utc::now().to_rfc3339(),
                ..Default::default()
            }),
            seen_alerts: RwLock::new(HashSet::new()),
            initialized: RwLock::new(false),
            passive: tokio::sync::Mutex::new(PassiveCache {
                items: Vec::new(),
                fetched_at: None,
            }),
            hermes_alerts: RwLock::new(Vec::new()),
        })
    }

    pub fn set_hermes_alerts(&self, items: Vec<AttentionItem>) {
        if let Ok(mut g) = self.hermes_alerts.write() {
            *g = items;
        }
    }

    fn hermes_alert_items(&self) -> Vec<AttentionItem> {
        self.hermes_alerts.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AttentionStreamEvent> {
        self.tx.subscribe()
    }

    pub fn current_snapshot(&self) -> AttentionSnapshot {
        self.snapshot
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Recomputes attention items (optionally forcing a passive refresh) and broadcasts updates.
    pub async fn refresh(&self, pool: &SqlitePool, force_passive: bool) -> anyhow::Result<AttentionSnapshot> {
        let projects: Vec<ProjectRecord> =
            sqlx::query_as("SELECT * FROM projects WHERE path NOT LIKE 'hc://%' ORDER BY pinned DESC, name ASC")
                .fetch_all(pool)
                .await
                .unwrap_or_default();
        let proj_names: HashMap<String, String> = projects
            .iter()
            .map(|p| (p.id.clone(), p.name.clone()))
            .collect();

        let mut raw_items = collect_fast_items(pool, &proj_names).await;

        let passive_items = {
            let mut guard = self.passive.lock().await;
            let stale = force_passive
                || guard
                    .fetched_at
                    .map(|t| t.elapsed() >= PASSIVE_TTL)
                    .unwrap_or(true);
            if stale {
                let fresh = collect_passive_items(&projects).await;
                guard.items = fresh;
                guard.fetched_at = Some(Instant::now());
            }
            guard.items.clone()
        };
        raw_items.extend(passive_items);
        raw_items.extend(self.hermes_alert_items());

        let states = load_states(pool).await.unwrap_or_default();
        let now = Utc::now();

        let mut visible = Vec::new();
        let mut snoozed_count = 0usize;

        for mut item in raw_items {
            if let Some(st) = states.get(&item.key) {
                if st.dismissed_at.is_some() {
                    item.dismissed = true;
                    continue;
                }
                if let Some(ref until) = st.snoozed_until {
                    if let Ok(dt) = DateTime::parse_from_rfc3339(until) {
                        if dt.with_timezone(&Utc) > now {
                            item.snoozed_until = Some(until.clone());
                            snoozed_count += 1;
                            continue;
                        }
                    }
                }
            }
            visible.push(item);
        }

        visible.sort_by(|a, b| {
            severity_rank(&a.severity)
                .cmp(&severity_rank(&b.severity))
                .then_with(|| b.notify.cmp(&a.notify))
                .then_with(|| b.timestamp.cmp(&a.timestamp))
        });

        let active_count = visible.iter().filter(|i| i.notify).count();
        let passive_count = visible.len().saturating_sub(active_count);
        let snap = AttentionSnapshot {
            total_count: visible.len(),
            active_count,
            passive_count,
            snoozed_count,
            items: visible,
            updated_at: now.to_rfc3339(),
        };

        // Detect newly-appeared active alerts for push notifications.
        let new_alerts: Vec<AttentionItem> = {
            let mut seen = self.seen_alerts.write().unwrap();
            let mut init = self.initialized.write().unwrap();
            let current_active_keys: HashSet<String> = snap
                .items
                .iter()
                .filter(|i| i.notify)
                .map(|i| i.key.clone())
                .collect();

            let newly_added = if *init {
                snap.items
                    .iter()
                    .filter(|i| i.notify && !seen.contains(&i.key))
                    .cloned()
                    .collect()
            } else {
                *init = true;
                Vec::new()
            };

            *seen = current_active_keys;
            newly_added
        };

        let changed = {
            let mut guard = self.snapshot.write().unwrap();
            let diff = guard.items != snap.items || guard.snoozed_count != snap.snoozed_count;
            *guard = snap.clone();
            diff
        };

        for item in new_alerts {
            let _ = self.tx.send(AttentionStreamEvent::Alert { item });
        }
        if changed || force_passive {
            let _ = self.tx.send(AttentionStreamEvent::Snapshot {
                snapshot: snap.clone(),
            });
        }

        Ok(snap)
    }

    pub async fn list_with_snoozed(&self, pool: &SqlitePool) -> anyhow::Result<Vec<AttentionItem>> {
        let projects: Vec<ProjectRecord> =
            sqlx::query_as("SELECT * FROM projects WHERE path NOT LIKE 'hc://%' ORDER BY pinned DESC, name ASC")
                .fetch_all(pool)
                .await
                .unwrap_or_default();
        let proj_names: HashMap<String, String> = projects
            .iter()
            .map(|p| (p.id.clone(), p.name.clone()))
            .collect();
        let mut raw = collect_fast_items(pool, &proj_names).await;
        raw.extend(self.hermes_alert_items());
        {
            let guard = self.passive.lock().await;
            raw.extend(guard.items.clone());
        }
        let states = load_states(pool).await.unwrap_or_default();
        let now = Utc::now();
        let mut out = Vec::new();
        for mut item in raw {
            if let Some(st) = states.get(&item.key) {
                if st.dismissed_at.is_some() {
                    continue;
                }
                if let Some(ref until) = st.snoozed_until {
                    if let Ok(dt) = DateTime::parse_from_rfc3339(until) {
                        if dt.with_timezone(&Utc) > now {
                            item.snoozed_until = Some(until.clone());
                        }
                    }
                }
            }
            out.push(item);
        }
        out.sort_by(|a, b| {
            a.snoozed_until
                .is_some()
                .cmp(&b.snoozed_until.is_some())
                .then_with(|| severity_rank(&a.severity).cmp(&severity_rank(&b.severity)))
                .then_with(|| b.timestamp.cmp(&a.timestamp))
        });
        Ok(out)
    }
}

pub fn spawn_attention_loop(state: AppState) {
    tokio::spawn(async move {
        // Initial warm-up shortly after server start.
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut tick: u32 = 0;
        loop {
            // Budget alerts: every ~60s (12 x 5s ticks).
            if tick % 12 == 0 {
                crate::services::hermes::refresh_budget_alerts(&state).await;
            }
            tick = tick.wrapping_add(1);
            if let Err(e) = state.attention.refresh(&state.pool, false).await {
                tracing::debug!("attention refresh failed: {e}");
            }
            tokio::time::sleep(FAST_INTERVAL).await;
        }
    });
}

pub async fn dismiss_item(pool: &SqlitePool, key: &str) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO attention_state (item_key, dismissed_at, snoozed_until, updated_at)
         VALUES (?, ?, NULL, ?)
         ON CONFLICT(item_key) DO UPDATE SET
           dismissed_at = excluded.dismissed_at,
           snoozed_until = NULL,
           updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn snooze_item(pool: &SqlitePool, key: &str, minutes: i64) -> anyhow::Result<String> {
    let now = Utc::now();
    let until = (now + chrono::Duration::minutes(minutes.clamp(5, 60 * 24 * 14))).to_rfc3339();
    let now_s = now.to_rfc3339();
    sqlx::query(
        "INSERT INTO attention_state (item_key, dismissed_at, snoozed_until, updated_at)
         VALUES (?, NULL, ?, ?)
         ON CONFLICT(item_key) DO UPDATE SET
           dismissed_at = NULL,
           snoozed_until = excluded.snoozed_until,
           updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(&until)
    .bind(&now_s)
    .execute(pool)
    .await?;
    Ok(until)
}

pub async fn restore_item(pool: &SqlitePool, key: &str) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM attention_state WHERE item_key = ?")
        .bind(key)
        .execute(pool)
        .await?;
    Ok(())
}

async fn load_states(pool: &SqlitePool) -> anyhow::Result<HashMap<String, AttentionStateRow>> {
    let rows: Vec<AttentionStateRow> =
        sqlx::query_as("SELECT item_key, dismissed_at, snoozed_until FROM attention_state")
            .fetch_all(pool)
            .await?;
    Ok(rows.into_iter().map(|r| (r.item_key.clone(), r)).collect())
}

fn severity_rank(s: &str) -> u8 {
    match s {
        "urgent" => 0,
        "warning" => 1,
        _ => 2,
    }
}

pub(crate) fn clip(s: &str, max: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= max {
        one
    } else {
        format!("{}…", one.chars().take(max).collect::<String>())
    }
}

fn extract_question_preview(pending_json: Option<&str>) -> String {
    let Some(raw) = pending_json else {
        return "Waiting for your reply".to_string();
    };
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        if let Some(q) = v.get("question").and_then(Value::as_str) {
            return clip(q, 140);
        }
        if let Some(qs) = v.get("questions").and_then(Value::as_array) {
            if let Some(first) = qs.first().and_then(|x| x.get("question")).and_then(Value::as_str) {
                return clip(first, 140);
            }
        }
        if let Some(text) = v.get("text").and_then(Value::as_str) {
            return clip(text, 140);
        }
    }
    clip(raw, 140)
}

async fn collect_fast_items(
    pool: &SqlitePool,
    proj_names: &HashMap<String, String>,
) -> Vec<AttentionItem> {
    let mut items = Vec::new();
    let cutoff_24h = (Utc::now() - chrono::Duration::hours(24)).to_rfc3339();

    let runs: Vec<RunRecord> = sqlx::query_as(
        "SELECT * FROM runs
         WHERE mode != 'frontdoor'
           AND (
             status = 'waiting_for_input'
             OR (status IN ('interactive', 'handed_off')
                 AND (activity = 'blocked' OR pending_question_json IS NOT NULL))
             OR (status = 'failed' AND COALESCE(finished_at, created_at) >= ?)
             OR (status = 'running' AND jev_health IS NOT NULL)
           )
         ORDER BY created_at DESC
         LIMIT 50",
    )
    .bind(&cutoff_24h)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let with_proxy = super::run_proxy::handled_runs(pool).await;
    for run in runs {
        if with_proxy.contains(&run.id) {
            continue; // its proxy owner is deciding
        }
        let project_name = run
            .project_id
            .as_ref()
            .and_then(|id| proj_names.get(id))
            .cloned();

        // Terminal runs never enter `waiting_for_input`; the UI badges them "Needs you"
        // when the session reports `blocked` or a question is pending.
        let terminal_needs_you = matches!(run.status.as_str(), "interactive" | "handed_off");
        if run.status == "waiting_for_input" || terminal_needs_you {
            let subtitle = extract_question_preview(run.pending_question_json.as_deref());
            items.push(AttentionItem {
                key: format!("run:waiting:{}", run.id),
                kind: "run_waiting".to_string(),
                severity: "urgent".to_string(),
                notify: true,
                title: run.title.clone(),
                subtitle,
                timestamp: run
                    .started_at
                    .clone()
                    .unwrap_or_else(|| run.created_at.clone()),
                project_id: run.project_id.clone(),
                project_name,
                run_id: Some(run.id.clone()),
                pr_number: run.pr_number,
                pr_url: None,
                task_id: None,
                token: None,
                chat_id: None,
                snoozed_until: None,
                dismissed: false,
            });
        } else if run.status == "failed" {
            let code = run
                .exit_code
                .map(|c| format!("Exited with code {c}"))
                .unwrap_or_else(|| "Run failed".to_string());
            items.push(AttentionItem {
                key: format!("run:failed:{}", run.id),
                kind: "run_failed".to_string(),
                severity: "warning".to_string(),
                notify: true,
                title: run.title.clone(),
                subtitle: code,
                timestamp: run
                    .finished_at
                    .clone()
                    .unwrap_or_else(|| run.created_at.clone()),
                project_id: run.project_id.clone(),
                project_name,
                run_id: Some(run.id.clone()),
                pr_number: run.pr_number,
                pr_url: None,
                task_id: None,
                token: None,
                chat_id: None,
                snoozed_until: None,
                dismissed: false,
            });
        } else if run.status == "running" {
            if let Some(ref raw) = run.jev_health {
                if let Ok(h) = serde_json::from_str::<RunHealth>(raw) {
                    if h.level >= 1 {
                        items.push(AttentionItem {
                            key: format!("run:unhealthy:{}:{}", run.id, h.label),
                            kind: "run_unhealthy".to_string(),
                            severity: if h.level >= 2 { "urgent" } else { "warning" }.to_string(),
                            notify: true,
                            title: run.title.clone(),
                            subtitle: format!(
                                "Run appears {} ({:.0}% confidence)",
                                h.label,
                                h.confidence * 100.0
                            ),
                            timestamp: h.checked_at,
                            project_id: run.project_id.clone(),
                            project_name,
                            run_id: Some(run.id.clone()),
                            pr_number: run.pr_number,
                            pr_url: None,
                            task_id: None,
                            token: None,
                            chat_id: None,
                snoozed_until: None,
                            dismissed: false,
                        });
                    }
                }
            }
        }
    }

    // Active coordinator runs with issues marked `needs_you`.
    let coord_runs = tokio::task::spawn_blocking(coordinator_monitor::list_coordinator_runs)
        .await
        .unwrap_or_default();
    for cr in coord_runs {
        if !cr.is_live {
            continue;
        }
        let refining = cr.refines.into_iter().map(|r| coordinator_monitor::IssueState {
            needs_you_reason: (r.status.as_deref() == Some("failed")).then(|| "Refinement stopped before it finished".to_string()),
            number: r.number,
            tag: r.tag,
            repo: r.repo,
            title: r.title,
            needs_you: r.needs_you,
            last_message: r.last_message,
            waiting_since: r.waiting_since,
            ..Default::default()
        });
        for issue in cr.issues.into_iter().chain(refining) {
            if issue.needs_you {
                // `<repo name>#<n>` on a product run, whose repos can share a number.
                let issue_ref = if issue.tag.is_empty() { issue.number.clone() } else { format!("{}#{}", issue.tag, issue.number) };
                let shown = if issue.tag.is_empty() { format!("#{issue_ref}") } else { issue_ref.clone() };
                let title_text = issue
                    .title
                    .as_deref()
                    .map(|t| format!("{shown} {t}"))
                    .unwrap_or_else(|| format!("Issue {shown}"));
                let subtitle = issue
                    .needs_you_reason
                    .clone()
                    .or(issue.last_message.clone())
                    .map(|s| clip(&s, 140))
                    .unwrap_or_else(|| "Coordinator issue needs your input".to_string());
                let ts = issue
                    .waiting_since
                    .and_then(|s| DateTime::from_timestamp(s, 0))
                    .map(|d| d.to_rfc3339())
                    .unwrap_or_else(|| Utc::now().to_rfc3339());
                items.push(AttentionItem {
                    key: format!("coord:stall:{}:{}:{}", cr.repo_dir, cr.id, issue_ref),
                    kind: "coordinator_stall".to_string(),
                    severity: "urgent".to_string(),
                    notify: true,
                    title: format!("Coordinator · {title_text}"),
                    subtitle,
                    timestamp: ts,
                    project_id: None,
                    project_name: issue.repo.clone().or_else(|| cr.repo.clone()).or_else(|| Some(cr.repo_dir.clone())),
                    run_id: None,
                    pr_number: issue.pr,
                    pr_url: None,
                    task_id: None,
                    token: None,
                    chat_id: None,
                snoozed_until: None,
                    dismissed: false,
                });
            }
        }
    }

    items.extend(collect_mcp_confirmation_items(pool).await);
    items.extend(collect_notification_items(pool, proj_names).await);
    items.extend(crate::services::task_reminders::attention_items(pool).await);
    items.extend(crate::services::slack_sweep::attention_items(pool).await);
    items.extend(crate::services::slack_ops::saved_attention_items(pool).await);
    items.extend(crate::services::health::slack_auth_attention_items().await);

    items
}

/// How long a `notify` notification stays in the inbox unless dismissed first.
pub const NOTIFICATION_TTL_HOURS: i64 = 24;
const NOTIFICATION_SEVERITIES: [&str; 3] = ["urgent", "warning", "info"];

#[derive(Debug, Clone, Default, Deserialize)]
pub struct NewNotification {
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub severity: Option<String>,
    #[serde(default)]
    pub chat_id: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub pr_number: Option<i64>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct NotificationRow {
    id: String,
    title: String,
    body: String,
    severity: String,
    chat_id: Option<String>,
    run_id: Option<String>,
    project_id: Option<String>,
    pr_number: Option<i64>,
    created_at: String,
}

/// Stores a "needs you" notification raised by an agent (front door `notify` tool). It shows in
/// the Needs Attention inbox and fires an active alert (desktop, Android) on the next refresh.
/// A live notification with the same title and body is reused instead of duplicated.
pub async fn create_notification(pool: &SqlitePool, n: NewNotification) -> anyhow::Result<(String, bool)> {
    let title = clip(&n.title, 120);
    if title.is_empty() {
        anyhow::bail!("'title' is required");
    }
    let body = n.body.as_deref().map(|b| clip(b, 300)).unwrap_or_default();
    let severity = n.severity.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("urgent");
    if !NOTIFICATION_SEVERITIES.contains(&severity) {
        anyhow::bail!("severity must be one of urgent, warning, info");
    }
    let opt = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let now = Utc::now();
    let existing: Option<(String,)> = sqlx::query_as(
        "SELECT n.id FROM notifications n
         LEFT JOIN attention_state s ON s.item_key = 'notify:' || n.id
         WHERE n.title = ? AND n.body = ? AND n.expires_at > ? AND s.dismissed_at IS NULL
         LIMIT 1",
    )
    .bind(&title)
    .bind(&body)
    .bind(now.to_rfc3339())
    .fetch_optional(pool)
    .await?;
    if let Some((id,)) = existing {
        return Ok((id, false));
    }
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO notifications (id, title, body, severity, chat_id, run_id, project_id, pr_number, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&title)
    .bind(&body)
    .bind(severity)
    .bind(opt(n.chat_id))
    .bind(opt(n.run_id))
    .bind(opt(n.project_id))
    .bind(n.pr_number)
    .bind(now.to_rfc3339())
    .bind((now + chrono::Duration::hours(NOTIFICATION_TTL_HOURS)).to_rfc3339())
    .execute(pool)
    .await?;
    Ok((id, true))
}

async fn collect_notification_items(pool: &SqlitePool, proj_names: &HashMap<String, String>) -> Vec<AttentionItem> {
    let rows: Vec<NotificationRow> = sqlx::query_as(
        "SELECT id, title, body, severity, chat_id, run_id, project_id, pr_number, created_at
         FROM notifications WHERE expires_at > ? ORDER BY created_at DESC LIMIT 20",
    )
    .bind(Utc::now().to_rfc3339())
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|n| AttentionItem {
            key: format!("notify:{}", n.id),
            kind: "notification".to_string(),
            notify: true,
            subtitle: if n.body.is_empty() { "Front door needs you".to_string() } else { n.body },
            title: n.title,
            severity: n.severity,
            timestamp: n.created_at,
            project_name: n.project_id.as_ref().and_then(|id| proj_names.get(id)).cloned(),
            project_id: n.project_id,
            run_id: n.run_id,
            pr_number: n.pr_number,
            pr_url: None,
            task_id: None,
            token: None,
            chat_id: n.chat_id,
            snoozed_until: None,
            dismissed: false,
        })
        .collect()
}

/// Pending MCP confirmation cards as notifying attention items. The token is
/// carried so clients can approve or deny straight from a notification.
async fn collect_mcp_confirmation_items(pool: &SqlitePool) -> Vec<AttentionItem> {
    let rows = crate::mcp::confirm::list(pool, None, Some("pending"))
        .await
        .unwrap_or_default();
    rows.into_iter().map(mcp_confirmation_item).collect()
}

fn mcp_confirmation_item(c: crate::mcp::confirm::Confirmation) -> AttentionItem {
    let summary = clip(&c.summary, 200);
    AttentionItem {
        key: format!("mcp:confirm:{}", c.token),
        kind: "mcp_confirmation".to_string(),
        severity: "urgent".to_string(),
        notify: true,
        title: "Approval needed".to_string(),
        subtitle: if summary.is_empty() { c.tool.clone() } else { summary },
        timestamp: c.created_at,
        project_id: None,
        project_name: None,
        run_id: None,
        pr_number: None,
        pr_url: None,
        task_id: None,
        token: Some(c.token),
        chat_id: None,
        snoozed_until: None,
        dismissed: false,
    }
}

fn pr_checks_failed(rollup: Option<&Value>) -> bool {
    let Some(Value::Array(arr)) = rollup else {
        return false;
    };
    arr.iter().any(|c| {
        let concl = c
            .get("conclusion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_uppercase();
        let state = c
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_uppercase();
        matches!(
            concl.as_str(),
            "FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE"
        ) || matches!(state.as_str(), "FAILURE" | "ERROR")
    })
}

async fn collect_passive_items(projects: &[ProjectRecord]) -> Vec<AttentionItem> {
    let mut items = Vec::new();

    // 1. Blocked / needs-me tsk tasks.
    if let Ok(tasks) = tsk::list_tasks_filtered("open", None, None).await {
        for t in tasks {
            let status = t
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let needs_me = t
                .get("needs_me")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                || status == "blocked";
            if !needs_me {
                continue;
            }
            let id = t
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if id.is_empty() {
                continue;
            }
            let title = t
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Blocked task")
                .to_string();
            let project = t
                .get("project")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let reason = t
                .get("blocked_reason")
                .or_else(|| t.get("waiting_on"))
                .and_then(Value::as_str)
                .map(|s| clip(s, 120))
                .unwrap_or_else(|| format!("Status: {status}"));
            let ts = t
                .get("updated_at")
                .or_else(|| t.get("created_at"))
                .and_then(Value::as_str)
                .map(|s| s.to_string())
                .unwrap_or_else(|| Utc::now().to_rfc3339());

            items.push(AttentionItem {
                key: format!("tsk:blocked:{id}"),
                kind: "tsk_blocked".to_string(),
                severity: "warning".to_string(),
                notify: false,
                title: format!("{id} · {title}"),
                subtitle: reason,
                timestamp: ts,
                project_id: None,
                project_name: project,
                run_id: None,
                pr_number: None,
                pr_url: None,
                task_id: Some(id),
                token: None,
                chat_id: None,
                snoozed_until: None,
                dismissed: false,
            });
        }
    }

    // 2. Open PRs on pinned projects (or first 5 repos if none pinned) with failing CI or review needed.
    let mut target_projects: Vec<&ProjectRecord> = projects
        .iter()
        .filter(|p| p.pinned > 0 && p.github_repo.as_deref().is_some_and(|r| !r.is_empty()))
        .collect();
    if target_projects.is_empty() {
        target_projects = projects
            .iter()
            .filter(|p| p.github_repo.as_deref().is_some_and(|r| !r.is_empty()))
            .take(5)
            .collect();
    }

    let mut handles = Vec::new();
    for p in target_projects.into_iter().take(8) {
        let proj_id = p.id.clone();
        let proj_name = p.name.clone();
        let repo = p.github_repo.clone().unwrap_or_default();
        handles.push(tokio::spawn(async move {
            let prs = github::list_prs(&repo, "open").await.unwrap_or_default();
            (proj_id, proj_name, prs)
        }));
    }

    for h in handles {
        let Ok((proj_id, proj_name, prs)) = h.await else {
            continue;
        };
        for pr in prs {
            if pr.is_draft {
                continue;
            }
            if pr_checks_failed(pr.status_check_rollup.as_ref()) {
                items.push(AttentionItem {
                    key: format!("pr:failing:{}:{}", proj_id, pr.number),
                    kind: "pr_failing_ci".to_string(),
                    severity: "warning".to_string(),
                    notify: false,
                    title: format!("PR #{} · {}", pr.number, pr.title),
                    subtitle: format!("CI checks failing on {}", pr.head_ref_name),
                    timestamp: pr.updated_at.clone(),
                    project_id: Some(proj_id.clone()),
                    project_name: Some(proj_name.clone()),
                    run_id: None,
                    pr_number: Some(pr.number),
                    pr_url: Some(pr.url.clone()),
                    task_id: None,
                    token: None,
                    chat_id: None,
                snoozed_until: None,
                    dismissed: false,
                });
            } else if matches!(
                pr.review_decision.as_deref(),
                Some("REVIEW_REQUIRED") | Some("CHANGES_REQUESTED")
            ) {
                let sub = if pr.review_decision.as_deref() == Some("CHANGES_REQUESTED") {
                    "Changes requested"
                } else {
                    "Review requested"
                };
                items.push(AttentionItem {
                    key: format!("pr:review:{}:{}", proj_id, pr.number),
                    kind: "pr_needs_review".to_string(),
                    severity: "info".to_string(),
                    notify: false,
                    title: format!("PR #{} · {}", pr.number, pr.title),
                    subtitle: format!("{sub} on {}", pr.head_ref_name),
                    timestamp: pr.updated_at.clone(),
                    project_id: Some(proj_id.clone()),
                    project_name: Some(proj_name.clone()),
                    run_id: None,
                    pr_number: Some(pr.number),
                    pr_url: Some(pr.url.clone()),
                    task_id: None,
                    token: None,
                    chat_id: None,
                snoozed_until: None,
                    dismissed: false,
                });
            }
        }
    }

    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn dismiss_snooze_and_restore_roundtrip() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("att.db")).await.unwrap();

        dismiss_item(&pool, "run:waiting:1").await.unwrap();
        let st = load_states(&pool).await.unwrap();
        assert!(st.get("run:waiting:1").unwrap().dismissed_at.is_some());

        let until = snooze_item(&pool, "run:waiting:1", 60).await.unwrap();
        assert!(!until.is_empty());
        let st = load_states(&pool).await.unwrap();
        assert!(st.get("run:waiting:1").unwrap().dismissed_at.is_none());
        assert!(st.get("run:waiting:1").unwrap().snoozed_until.is_some());

        restore_item(&pool, "run:waiting:1").await.unwrap();
        let st = load_states(&pool).await.unwrap();
        assert!(!st.contains_key("run:waiting:1"));
    }

    async fn insert_terminal_run(pool: &SqlitePool, id: &str, status: &str, activity: Option<&str>, pending: Option<&str>) {
        sqlx::query(
            "INSERT INTO runs (id, repo_path, title, prompt, engine, mode, status, activity, pending_question_json, created_at)
             VALUES (?, '/tmp/r', 'Fix login', 'p', 'claude', 'interactive', ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(status)
        .bind(activity)
        .bind(pending)
        .bind(Utc::now().to_rfc3339())
        .execute(pool)
        .await
        .unwrap();
    }

    /// A terminal run the UI badges "Needs you" (activity `blocked`, or a pending question)
    /// must surface as an urgent, notifying attention item.
    #[tokio::test]
    async fn terminal_run_that_needs_you_is_an_attention_item() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("att.db")).await.unwrap();
        insert_terminal_run(&pool, "blocked-run", "interactive", Some("blocked"), None).await;
        insert_terminal_run(&pool, "asked-run", "handed_off", Some("working"), Some(r#"{"question":"Which db?"}"#)).await;
        insert_terminal_run(&pool, "busy-run", "interactive", Some("working"), None).await;

        let items = collect_fast_items(&pool, &HashMap::new()).await;
        let waiting: Vec<_> = items
            .iter()
            .filter(|i| i.kind == "run_waiting" && i.notify)
            .filter_map(|i| i.run_id.clone())
            .collect();
        assert!(waiting.contains(&"blocked-run".to_string()), "blocked terminal run missing: {waiting:?}");
        assert!(waiting.contains(&"asked-run".to_string()), "pending-question run missing: {waiting:?}");
        assert!(!waiting.contains(&"busy-run".to_string()), "working run must not alert: {waiting:?}");
        let asked = items.iter().find(|i| i.run_id.as_deref() == Some("asked-run")).unwrap();
        assert_eq!(asked.subtitle, "Which db?");
    }

    #[tokio::test]
    async fn pending_mcp_confirmation_is_a_notifying_attention_item() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("att.db")).await.unwrap();
        let now = Utc::now();
        let exp = (now + chrono::Duration::minutes(10)).to_rfc3339();
        for (tok, status) in [("tok-pending", "pending"), ("tok-done", "approved")] {
            sqlx::query(
                "INSERT INTO mcp_confirmations (token, tool, args_json, summary, client, chat_id, status, created_at, expires_at)
                 VALUES (?, 'slack_send', '{}', 'Send Slack message to #ops', 'claude', NULL, ?, ?, ?)",
            )
            .bind(tok)
            .bind(status)
            .bind(now.to_rfc3339())
            .bind(&exp)
            .execute(&pool)
            .await
            .unwrap();
        }
        let items = collect_fast_items(&pool, &HashMap::new()).await;
        let conf: Vec<_> = items.iter().filter(|i| i.kind == "mcp_confirmation").collect();
        assert_eq!(conf.len(), 1, "only the pending confirmation should alert: {conf:?}");
        let it = conf[0];
        assert!(it.notify);
        assert_eq!(it.token.as_deref(), Some("tok-pending"));
        assert_eq!(it.key, "mcp:confirm:tok-pending");
        assert_eq!(it.subtitle, "Send Slack message to #ops");
    }

    #[tokio::test]
    async fn notify_notification_alerts_dedupes_and_respects_dismiss() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("att.db")).await.unwrap();
        let n = || NewNotification {
            title: "PR #42 is ready to merge".into(),
            body: Some("CI green, one approval.".into()),
            chat_id: Some("chat-1".into()),
            ..Default::default()
        };
        let (id, created) = create_notification(&pool, n()).await.unwrap();
        assert!(created);
        let (again, created) = create_notification(&pool, n()).await.unwrap();
        assert_eq!((again.as_str(), created), (id.as_str(), false), "live duplicate must be reused");
        assert!(create_notification(&pool, NewNotification { title: " ".into(), ..Default::default() }).await.is_err());
        assert!(create_notification(&pool, NewNotification { severity: Some("loud".into()), ..n() }).await.is_err());

        let items = collect_fast_items(&pool, &HashMap::new()).await;
        let it = items.iter().find(|i| i.kind == "notification").expect("notification item");
        assert!(it.notify);
        assert_eq!(it.key, format!("notify:{id}"));
        assert_eq!(it.severity, "urgent");
        assert_eq!(it.chat_id.as_deref(), Some("chat-1"));
        assert_eq!(it.subtitle, "CI green, one approval.");

        dismiss_item(&pool, &it.key).await.unwrap();
        let (fresh, created) = create_notification(&pool, n()).await.unwrap();
        assert!(created && fresh != id, "a dismissed notification must not swallow a new one");
    }
}
