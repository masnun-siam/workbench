//! jev run health: a background loop that asks jev whether each running run is making progress,
//! going in circles, or stuck. Advisory only: any jev failure leaves the run untouched.
//! The verdict is stored on `runs.jev_health` as JSON `{level,label,confidence,checked_at}`.

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::jev;

const INTERVAL: Duration = Duration::from_secs(60);
/// Events rendered into the jev state.
const TAIL_EVENTS: i64 = 30;
/// Fewer events than this and there is nothing to judge yet.
const MIN_EVENTS: usize = 6;
/// A run whose last event did not change is re-checked this often (idle time grows).
const RECHECK_IDLE_SECS: i64 = 600;
/// Cache: identical rendered tail + idle bucket reuse the answer.
const CACHE_TTL_SECS: i64 = 3600;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunHealth {
    /// 0 progress, 1 looping, 2 stuck.
    pub level: u8,
    pub label: String,
    pub confidence: f64,
    pub checked_at: String,
}

pub fn label_for(level: u8) -> &'static str {
    match level {
        0 => "progress",
        1 => "looping",
        _ => "stuck",
    }
}

/// Maps a jev score (fractional 0-based level, confidence) to a stored verdict.
pub fn health_from_score(level: f64, confidence: f64, now: &str) -> RunHealth {
    let lvl = level.round().clamp(0.0, 2.0) as u8;
    RunHealth {
        level: lvl,
        label: label_for(lvl).to_string(),
        confidence: confidence.clamp(0.0, 1.0),
        checked_at: now.to_string(),
    }
}

pub fn health_question() -> Value {
    jev::score(
        "These are the most recent events of an AI coding agent run, oldest first. Is the run healthy?",
        &[
            "Making progress: new actions, edits, commands or results that move toward the goal",
            "Repeating itself or going in circles: the same tool calls, edits or errors again and again with no new result",
            "Stuck: blocked on an unresolved error, or waiting with nothing happening",
        ],
    )
}

fn clip(s: &str, n: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= n {
        one
    } else {
        format!("{}…", one.chars().take(n).collect::<String>())
    }
}

fn content_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join(" "),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// One compact line for a run event.
pub fn render_event(event_type: &str, payload_json: &str) -> String {
    let p: Value = serde_json::from_str(payload_json).unwrap_or(Value::Null);
    let s = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("");
    match event_type {
        "assistant" => format!("assistant: {}", clip(s("text"), 200)),
        "user_reply" | "user_prompt" => format!("user: {}", clip(s("text"), 160)),
        "tool_use" => {
            let tools: Vec<String> = p
                .get("tools")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .map(|t| {
                            let name = t.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let input = t.get("input").map(|i| i.to_string()).unwrap_or_default();
                            format!("{name}({})", clip(&input, 110))
                        })
                        .collect()
                })
                .unwrap_or_default();
            format!("tool_use: {}", tools.join("; "))
        }
        "tool_result" => {
            let results: Vec<String> = p
                .get("results")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .map(|r| {
                            let err = r.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                            let c =
                                clip(&content_text(r.get("content").unwrap_or(&Value::Null)), 140);
                            if err {
                                format!("ERROR {c}")
                            } else {
                                format!("ok {c}")
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            format!("tool_result: {}", results.join("; "))
        }
        "thinking" => "thinking".to_string(),
        "question" => format!("question to user: {}", clip(s("question"), 160)),
        other => format!("{other}: {}", clip(payload_json, 140)),
    }
}

/// Renders events (oldest first) as one line each plus how long the run has been quiet.
/// `idle_secs` is bucketed to 5 minutes so the text (and cache key) stays stable.
pub fn render_state(events: &[(String, String)], idle_secs: i64) -> String {
    let mut out: Vec<String> = events.iter().map(|(t, p)| render_event(t, p)).collect();
    let mins = (idle_secs.max(0) / 60 / 5) * 5;
    out.push(format!(
        "[no new event for about {mins} minutes at the time of this check]"
    ));
    out.join("\n")
}

/// Should this run be (re)checked, given what was stored last time?
pub fn needs_check(
    last_event_id: i64,
    stored_event_id: Option<i64>,
    stored: Option<&RunHealth>,
    now: DateTime<Utc>,
) -> bool {
    if stored_event_id != Some(last_event_id) {
        return true;
    }
    match stored.and_then(|h| DateTime::parse_from_rfc3339(&h.checked_at).ok()) {
        Some(t) => (now - t.with_timezone(&Utc)).num_seconds() >= RECHECK_IDLE_SECS,
        None => true,
    }
}

pub fn spawn_run_health_loop(pool: SqlitePool) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            if jev::enabled(&pool).await {
                if let Err(e) = check_all(&pool).await {
                    tracing::debug!("run health pass failed: {e}");
                }
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

async fn check_all(pool: &SqlitePool) -> anyhow::Result<()> {
    let runs: Vec<(String, Option<String>, Option<i64>, Option<String>)> = sqlx::query_as(
        "SELECT id, jev_health, jev_health_event_id, pending_question_json FROM runs
         WHERE status = 'running' AND mode != 'frontdoor'",
    )
    .fetch_all(pool)
    .await?;
    for (id, health_json, stored_event_id, pending) in runs {
        // A run waiting on a human answer is not stuck.
        if pending.is_some() {
            if health_json.is_some() {
                let _ = sqlx::query("UPDATE runs SET jev_health = NULL WHERE id = ?")
                    .bind(&id)
                    .execute(pool)
                    .await;
            }
            continue;
        }
        if let Err(e) = check_run(pool, &id, health_json, stored_event_id).await {
            tracing::debug!("run health {id}: {e}");
        }
    }
    Ok(())
}

async fn check_run(
    pool: &SqlitePool,
    id: &str,
    health_json: Option<String>,
    stored_event_id: Option<i64>,
) -> anyhow::Result<()> {
    let mut rows: Vec<(i64, String, String, String)> = sqlx::query_as(
        "SELECT id, event_type, payload_json, created_at FROM run_events WHERE run_id = ? ORDER BY id DESC LIMIT ?",
    )
    .bind(id)
    .bind(TAIL_EVENTS)
    .fetch_all(pool)
    .await?;
    rows.reverse();
    if rows.len() < MIN_EVENTS {
        return Ok(());
    }
    let (last_id, last_at) = rows.last().map(|r| (r.0, r.3.clone())).unwrap();
    let stored: Option<RunHealth> = health_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());
    let now = Utc::now();
    if !needs_check(last_id, stored_event_id, stored.as_ref(), now) {
        return Ok(());
    }
    let idle = DateTime::parse_from_rfc3339(&last_at)
        .map(|t| (now - t.with_timezone(&Utc)).num_seconds())
        .unwrap_or(0);
    let events: Vec<(String, String)> = rows.into_iter().map(|r| (r.1, r.2)).collect();
    let state = render_state(&events, idle);
    let answers = jev::eval(
        pool,
        "runs.health",
        json!(state),
        json!({"health": health_question()}),
        CACHE_TTL_SECS,
    )
    .await?;
    let Some((level, conf)) = answers.score("health") else {
        return Ok(());
    };
    let health = health_from_score(level, conf, &now.to_rfc3339());
    sqlx::query("UPDATE runs SET jev_health = ?, jev_health_event_id = ? WHERE id = ?")
        .bind(serde_json::to_string(&health)?)
        .bind(last_id)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_maps_to_levels() {
        assert_eq!(health_from_score(0.2, 0.9, "t").label, "progress");
        let h = health_from_score(1.3, 0.7, "t");
        assert_eq!((h.level, h.label.as_str()), (1, "looping"));
        assert_eq!(health_from_score(1.8, 0.7, "t").level, 2);
        assert_eq!(health_from_score(5.0, 2.0, "t").confidence, 1.0);
    }

    #[test]
    fn renders_events_compactly() {
        let l = render_event("assistant", r#"{"text":"hello\n  world"}"#);
        assert_eq!(l, "assistant: hello world");
        let l = render_event(
            "tool_use",
            r#"{"tools":[{"name":"Bash","input":{"command":"ls"}}]}"#,
        );
        assert!(l.starts_with("tool_use: Bash("));
        let l = render_event(
            "tool_result",
            r#"{"results":[{"is_error":true,"content":"boom"}]}"#,
        );
        assert_eq!(l, "tool_result: ERROR boom");
        let st = render_state(&[("thinking".into(), "{}".into())], 725);
        assert!(st.contains("about 10 minutes"));
    }

    #[test]
    fn skips_unchanged_runs_until_recheck() {
        let now = Utc::now();
        let fresh = RunHealth {
            level: 0,
            label: "progress".into(),
            confidence: 0.9,
            checked_at: now.to_rfc3339(),
        };
        assert!(needs_check(5, Some(4), Some(&fresh), now));
        assert!(!needs_check(5, Some(5), Some(&fresh), now));
        let old = RunHealth {
            checked_at: (now - chrono::Duration::seconds(700)).to_rfc3339(),
            ..fresh
        };
        assert!(needs_check(5, Some(5), Some(&old), now));
        assert!(needs_check(5, None, None, now));
    }
}
