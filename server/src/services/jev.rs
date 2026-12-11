//! jev: calibrated yes/no (`noul`), `choice` and `score` decisions from the `jev` CLI.
//!
//! Every feature goes through [`eval`]: one request (state + several questions) per call,
//! answers cached in SQLite by a hash of purpose + questions + state, every call logged in
//! `jev_calls`. jev cannot count, do arithmetic or compare dates: keep those in Rust.
//! Callers must treat an `Err` (jev missing, disabled, timeout, API error) as "no opinion"
//! and fall back to their existing heuristic.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    process::Stdio,
    sync::OnceLock,
    time::{Duration, Instant},
};

use chrono::Utc;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore};

/// Largest text state sent; longer text keeps its tail (the newest part of a log/transcript).
pub const MAX_STATE_CHARS: usize = 12_000;
const TIMEOUT: Duration = Duration::from_secs(20);
/// At most this many jev processes at once, so polling loops cannot flood the API.
const MAX_CONCURRENT: usize = 4;

fn permits() -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(MAX_CONCURRENT))
}

/// Answers of one request, keyed by question id.
#[derive(Debug, Clone, Default)]
pub struct Answers(pub Value);

impl Answers {
    /// Probability of yes for a `noul` question.
    pub fn noul(&self, id: &str) -> Option<f64> {
        self.0.get(id)?.get("noul")?.as_f64()
    }
    /// Picked option and its confidence for a `choice` question.
    pub fn choice(&self, id: &str) -> Option<(String, f64)> {
        let a = self.0.get(id)?;
        let c = a.get("choice")?.as_str()?.to_string();
        let conf = a.get("confidence").and_then(Value::as_f64).unwrap_or(0.0);
        Some((c, conf))
    }
    /// Expected level (0-based, fractional) and confidence for a `score` question.
    pub fn score(&self, id: &str) -> Option<(f64, f64)> {
        let a = self.0.get(id)?;
        let s = a.get("score")?.as_f64()?;
        let conf = a.get("confidence").and_then(Value::as_f64).unwrap_or(0.0);
        Some((s, conf))
    }
    /// Raw `probabilities` map of a choice or score question.
    pub fn probabilities(&self, id: &str) -> Option<Value> {
        self.0.get(id)?.get("probabilities").cloned()
    }
}

/// Question builders.
pub fn noul(instructions: &str, yes: Option<&str>, no: Option<&str>) -> Value {
    let mut q = json!({"type": "noul", "instructions": instructions});
    if yes.is_some() || no.is_some() {
        q["criteria"] = json!({"true": yes, "false": no});
    }
    q
}

/// `options`: (name, description). Include an escape option such as `none` / `other`.
pub fn choice(instructions: &str, options: &[(&str, Option<&str>)]) -> Value {
    let mut criteria = serde_json::Map::new();
    for (name, desc) in options {
        criteria.insert((*name).to_string(), desc.map(|d| json!(d)).unwrap_or(Value::Null));
    }
    json!({"type": "choice", "instructions": instructions, "criteria": criteria})
}

/// `levels`: descriptions from level 0 upwards (2 to 10).
pub fn score(instructions: &str, levels: &[&str]) -> Value {
    json!({"type": "score", "instructions": instructions, "criteria": levels})
}

/// Keeps the last `MAX_STATE_CHARS` characters of a text.
pub fn tail_text(s: &str) -> String {
    let n = s.chars().count();
    if n <= MAX_STATE_CHARS {
        return s.to_string();
    }
    let skip = n - MAX_STATE_CHARS;
    format!("…{}", s.chars().skip(skip).collect::<String>())
}

/// Is the `jev` binary on PATH (checked once per process)?
pub async fn available() -> bool {
    static AVAIL: OnceLock<bool> = OnceLock::new();
    if let Some(v) = AVAIL.get() {
        return *v;
    }
    let ok = Command::new("which")
        .arg("jev")
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false);
    *AVAIL.get_or_init(|| ok)
}

/// Is jev usable right now: installed and enabled in settings?
pub async fn enabled(pool: &SqlitePool) -> bool {
    let on = crate::db::get_settings(pool).await.map(|s| s.jev_enabled).unwrap_or(false);
    on && available().await
}

fn cache_key(purpose: &str, questions: &Value, state: &Value) -> String {
    let mut h = DefaultHasher::new();
    purpose.hash(&mut h);
    questions.to_string().hash(&mut h);
    state.to_string().hash(&mut h);
    format!("{:016x}", h.finish())
}

fn clamp_state(state: Value) -> Value {
    match state {
        Value::String(s) => Value::String(tail_text(&s)),
        other => {
            let s = other.to_string();
            if s.chars().count() > MAX_STATE_CHARS * 2 {
                Value::String(tail_text(&s))
            } else {
                other
            }
        }
    }
}

/// Evaluates `questions` (a map of id → question) against `state`.
/// `purpose` is a short slug for the call log (e.g. `coordinator.needs_you`).
/// `ttl_secs` is how long a cached answer for identical input is reused (0 = no cache).
pub async fn eval(
    pool: &SqlitePool,
    purpose: &str,
    state: Value,
    questions: Value,
    ttl_secs: i64,
) -> anyhow::Result<Answers> {
    if !enabled(pool).await {
        anyhow::bail!("jev is disabled or not installed");
    }
    let state = clamp_state(state);
    if state.is_null() || state.as_str().map(|s| s.trim().is_empty()).unwrap_or(false) {
        anyhow::bail!("empty state");
    }
    let key = cache_key(purpose, &questions, &state);

    if ttl_secs > 0 {
        let since = (Utc::now() - chrono::Duration::seconds(ttl_secs)).to_rfc3339();
        let hit: Option<(String,)> = sqlx::query_as(
            "SELECT answers_json FROM jev_cache WHERE key = ? AND created_at >= ?",
        )
        .bind(&key)
        .bind(&since)
        .fetch_optional(pool)
        .await?;
        if let Some((raw,)) = hit {
            if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                log_call(pool, purpose, true, "ok", None, &Value::Null, 0).await;
                return Ok(Answers(v));
            }
        }
    }

    let _permit = permits().acquire().await?;
    let started = Instant::now();
    let body = json!({"state": state, "questions": questions});
    let result = run_jev(&body).await;
    let elapsed = started.elapsed().as_millis() as i64;

    match result {
        Ok(out) => {
            let answers = out.get("answers").cloned().unwrap_or(Value::Null);
            if !answers.is_object() {
                let msg = "jev returned no answers".to_string();
                log_call(pool, purpose, false, "error", Some(&msg), &out, elapsed).await;
                anyhow::bail!(msg);
            }
            log_call(pool, purpose, false, "ok", None, &out, elapsed).await;
            if ttl_secs > 0 {
                let _ = sqlx::query(
                    "INSERT INTO jev_cache (key, purpose, answers_json, created_at) VALUES (?, ?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET answers_json = excluded.answers_json, created_at = excluded.created_at",
                )
                .bind(&key)
                .bind(purpose)
                .bind(answers.to_string())
                .bind(Utc::now().to_rfc3339())
                .execute(pool)
                .await;
            }
            Ok(Answers(answers))
        }
        Err(e) => {
            let msg = e.to_string();
            log_call(pool, purpose, false, "error", Some(&msg), &Value::Null, elapsed).await;
            Err(e)
        }
    }
}

async fn run_jev(body: &Value) -> anyhow::Result<Value> {
    let mut child = Command::new("jev")
        .args(["eval", "-f", "-", "--input-format", "json", "-o", "json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(body.to_string().as_bytes()).await?;
    }
    let out = tokio::time::timeout(TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| anyhow::anyhow!("jev timed out after {}s", TIMEOUT.as_secs()))??;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let msg = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("jev failed")
            .trim()
            .to_string();
        anyhow::bail!("jev exit {}: {}", out.status.code().unwrap_or(-1), msg);
    }
    Ok(serde_json::from_str(stdout.trim())?)
}

async fn log_call(
    pool: &SqlitePool,
    purpose: &str,
    cached: bool,
    status: &str,
    error: Option<&str>,
    out: &Value,
    latency_ms: i64,
) {
    let usage = out.get("usage");
    let it = usage.and_then(|u| u.get("input_tokens")).and_then(Value::as_i64).unwrap_or(0);
    let ot = usage.and_then(|u| u.get("output_tokens")).and_then(Value::as_i64).unwrap_or(0);
    let cost = out.get("cost_usd").and_then(Value::as_f64);
    let _ = sqlx::query(
        "INSERT INTO jev_calls (id, purpose, cached, status, error, input_tokens, output_tokens, cost_usd, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(purpose)
    .bind(cached as i64)
    .bind(status)
    .bind(error)
    .bind(it)
    .bind(ot)
    .bind(cost)
    .bind(latency_ms)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await;
}

/// Usage over the last 24 hours, for Settings.
pub async fn usage(pool: &SqlitePool) -> anyhow::Result<Value> {
    let since = (Utc::now() - chrono::Duration::hours(24)).to_rfc3339();
    let rows: Vec<(String, i64, i64, i64, i64, i64, Option<f64>, i64)> = sqlx::query_as(
        "SELECT purpose, COUNT(*), SUM(cached), SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END),
                SUM(input_tokens), SUM(output_tokens), SUM(cost_usd), CAST(AVG(CASE WHEN cached = 0 THEN latency_ms END) AS INTEGER)
         FROM jev_calls WHERE created_at >= ? GROUP BY purpose ORDER BY COUNT(*) DESC",
    )
    .bind(&since)
    .fetch_all(pool)
    .await?;
    let last_error: Option<(String, String)> = sqlx::query_as(
        "SELECT error, created_at FROM jev_calls WHERE status = 'error' AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&since)
    .fetch_optional(pool)
    .await?;
    let by_purpose: Vec<Value> = rows
        .iter()
        .map(|(p, n, c, e, it, ot, cost, lat)| {
            json!({"purpose": p, "calls": n, "cached": c, "errors": e, "input_tokens": it,
                   "output_tokens": ot, "cost_usd": cost, "avg_latency_ms": lat})
        })
        .collect();
    let sum = |f: fn(&(String, i64, i64, i64, i64, i64, Option<f64>, i64)) -> i64| -> i64 {
        rows.iter().map(f).sum()
    };
    let cost: f64 = rows.iter().filter_map(|r| r.6).sum();
    Ok(json!({
        "enabled": enabled(pool).await,
        "available": available().await,
        "calls_24h": sum(|r| r.1),
        "cached_24h": sum(|r| r.2),
        "errors_24h": sum(|r| r.3),
        "tokens_24h": sum(|r| r.4) + sum(|r| r.5),
        "cost_usd_24h": cost,
        "last_error": last_error.map(|(e, at)| json!({"error": e, "at": at})),
        "by_purpose": by_purpose,
    }))
}

/// Drops cache rows older than a week (called opportunistically).
pub async fn prune(pool: &SqlitePool) {
    let cutoff = (Utc::now() - chrono::Duration::days(7)).to_rfc3339();
    let _ = sqlx::query("DELETE FROM jev_cache WHERE created_at < ?").bind(&cutoff).execute(pool).await;
    let _ = sqlx::query("DELETE FROM jev_calls WHERE created_at < ?").bind(&cutoff).execute(pool).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_accessors() {
        let a = Answers(json!({
            "n": {"type": "noul", "noul": 0.8},
            "c": {"type": "choice", "choice": "x", "confidence": 0.9, "probabilities": {"x": 0.95}},
            "s": {"type": "score", "score": 1.5, "confidence": 0.4}
        }));
        assert_eq!(a.noul("n"), Some(0.8));
        assert_eq!(a.choice("c"), Some(("x".to_string(), 0.9)));
        assert_eq!(a.score("s"), Some((1.5, 0.4)));
        assert!(a.noul("missing").is_none());
    }

    #[test]
    fn tail_text_keeps_end() {
        let s = "a".repeat(MAX_STATE_CHARS) + "END";
        let t = tail_text(&s);
        assert!(t.ends_with("END"));
        assert_eq!(t.chars().count(), MAX_STATE_CHARS + 1);
    }

    #[test]
    fn cache_key_is_stable() {
        let q = json!({"a": noul("x?", None, None)});
        assert_eq!(cache_key("p", &q, &json!("s")), cache_key("p", &q, &json!("s")));
        assert_ne!(cache_key("p", &q, &json!("s")), cache_key("p", &q, &json!("t")));
    }
}
