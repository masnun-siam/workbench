//! Subscription rate-limit usage of the agents Workbench launches (Claude Code, Antigravity,
//! OpenCode Go), for the 5-hour and 7-day windows (OpenCode Go also has a monthly window).
//! Polled every 60s and cached; served by `GET /api/agents/usage` and folded into the
//! `workbench_info` MCP tool.
//!
//! Sources:
//! - Claude: the Claude Code OAuth login from the macOS Keychain (`Claude Code-credentials`,
//!   falling back to `~/.claude/.credentials.json`) → `GET api.anthropic.com/api/oauth/usage`
//!   (undocumented). We never refresh the token ourselves: Claude Code rotates it, and refreshing
//!   here could log its sessions out — we just re-read it every poll. Offline fallback: the
//!   statusline `rate_limits` snapshot in `~/.cache/herdr-usage/accounts/*.json`.
//! - Antigravity: `agy usage --json` (the CLI handles its own auth).
//! - OpenCode Go: `opencode api GET /api/experimental/usage/limits` (the CLI handles its auth).

use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};

const POLL_SECS: u64 = 60;
const AGY_TIMEOUT: Duration = Duration::from_secs(30);
const OPENCODE_TIMEOUT: Duration = Duration::from_secs(20);
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);
const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Window {
    /// "5h" | "7d" | "30d"
    pub window: String,
    /// Percent used, 0–100.
    pub used_percent: f64,
    pub resets_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Group {
    pub name: String,
    pub windows: Vec<Window>,
    /// Extra per-model weekly limits (Claude only), shown only when used.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub scoped: Vec<ScopedLimit>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ScopedLimit {
    pub label: String,
    pub used_percent: f64,
    pub resets_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentUsage {
    /// "claude" | "agy" | "opencode"
    pub agent: String,
    pub label: String,
    pub groups: Vec<Group>,
    /// When `groups` was last read successfully.
    pub fetched_at: Option<DateTime<Utc>>,
    /// "live" | "statusline" (Claude offline fallback)
    pub source: Option<String>,
    /// Set when the latest read failed; `groups` then holds the last good data (stale) if any.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UsageSnapshot {
    pub agents: Vec<AgentUsage>,
    pub checked_at: DateTime<Utc>,
    /// Severity thresholds (percent used), from Claude's meter.
    pub warning_at: f64,
    pub critical_at: f64,
}

fn cache() -> &'static RwLock<Option<UsageSnapshot>> {
    static C: OnceLock<RwLock<Option<UsageSnapshot>>> = OnceLock::new();
    C.get_or_init(|| RwLock::new(None))
}

/// Serialises refreshes so the loop and a manual refresh don't double-poll.
fn refresh_lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(()))
}

pub fn spawn_usage_loop() {
    tokio::spawn(async {
        loop {
            refresh().await;
            tokio::time::sleep(Duration::from_secs(POLL_SECS)).await;
        }
    });
}

/// Cached snapshot; polls now when nothing is cached yet or `force` is set.
pub async fn get(force: bool) -> UsageSnapshot {
    if !force {
        if let Some(s) = cache().read().await.clone() {
            return s;
        }
    }
    refresh().await
}

pub async fn refresh() -> UsageSnapshot {
    let _guard = refresh_lock().lock().await;
    let prev = cache().read().await.clone();
    let (claude, agy, opencode) = tokio::join!(read_claude(), read_agy(), read_opencode_go());
    let prev_of = |agent: &str| prev.as_ref().and_then(|p| p.agents.iter().find(|a| a.agent == agent).cloned());
    let agents = vec![
        merge("claude", "Claude", claude, prev_of("claude")),
        merge("agy", "Antigravity", agy, prev_of("agy")),
        merge("opencode", "OpenCode Go", opencode, prev_of("opencode")),
    ];
    let snap = UsageSnapshot { agents, checked_at: Utc::now(), warning_at: 75.0, critical_at: 90.0 };
    *cache().write().await = Some(snap.clone());
    snap
}

/// A fresh read wins; on failure keep the last good groups (marked by `error` + old `fetched_at`).
fn merge(agent: &str, label: &str, res: Result<(Vec<Group>, &'static str), String>, prev: Option<AgentUsage>) -> AgentUsage {
    match res {
        Ok((groups, source)) => AgentUsage {
            agent: agent.into(),
            label: label.into(),
            groups,
            fetched_at: Some(Utc::now()),
            source: Some(source.into()),
            error: None,
        },
        Err(e) => {
            let (groups, fetched_at, source) =
                prev.map(|p| (p.groups, p.fetched_at, p.source)).unwrap_or_default();
            AgentUsage { agent: agent.into(), label: label.into(), groups, fetched_at, source, error: Some(e) }
        }
    }
}

// ---------------------------------------------------------------- Claude

async fn read_claude() -> Result<(Vec<Group>, &'static str), String> {
    let live = match claude_token().await {
        Ok(token) => fetch_claude(&token).await,
        Err(e) => Err(e),
    };
    match live {
        Ok(g) => Ok((g, "live")),
        Err(e) => match claude_statusline_fallback().await {
            Some(g) => Ok((g, "statusline")),
            None => Err(e),
        },
    }
}

async fn claude_token() -> Result<String, String> {
    if cfg!(target_os = "macos") {
        let out = tokio::process::Command::new("security")
            .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
            .stdin(std::process::Stdio::null())
            .output()
            .await;
        if let Ok(out) = out {
            if out.status.success() {
                if let Some(t) = token_from_credentials(&String::from_utf8_lossy(&out.stdout)) {
                    return Ok(t);
                }
            }
        }
    }
    let path = dirs::home_dir().unwrap_or_default().join(".claude/.credentials.json");
    match tokio::fs::read_to_string(&path).await {
        Ok(s) => token_from_credentials(&s).ok_or_else(|| "Claude login has no OAuth token".into()),
        Err(_) => Err("Claude Code is not logged in (no Keychain or credentials file login)".into()),
    }
}

fn token_from_credentials(raw: &str) -> Option<String> {
    let v: Value = serde_json::from_str(raw.trim()).ok()?;
    v.pointer("/claudeAiOauth/accessToken")?.as_str().filter(|s| !s.is_empty()).map(String::from)
}

async fn fetch_claude(token: &str) -> Result<Vec<Group>, String> {
    let resp = reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?
        .get(USAGE_URL)
        .bearer_auth(token)
        .header("anthropic-beta", "oauth-2025-04-20")
        .header("user-agent", "workbench")
        .send()
        .await
        .map_err(|e| format!("Claude usage request failed: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 401 {
        return Err("Claude login expired; open Claude Code once to renew it".into());
    }
    if !status.is_success() {
        return Err(format!("Claude usage endpoint returned HTTP {}", status.as_u16()));
    }
    let v: Value = resp.json().await.map_err(|e| format!("Claude usage: bad JSON ({e})"))?;
    parse_claude(&v)
}

fn parse_ts(v: Option<&Value>) -> Option<DateTime<Utc>> {
    match v? {
        Value::String(s) => DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc)),
        Value::Number(n) => n.as_i64().and_then(|s| Utc.timestamp_opt(s, 0).single()),
        _ => None,
    }
}

fn parse_claude(v: &Value) -> Result<Vec<Group>, String> {
    let window = |key: &str, label: &str| -> Option<Window> {
        let w = v.get(key)?;
        let used = w.get("utilization_precise").or_else(|| w.get("utilization"))?.as_f64()?;
        Some(Window { window: label.into(), used_percent: used, resets_at: parse_ts(w.get("resets_at")) })
    };
    let windows: Vec<Window> = [window("five_hour", "5h"), window("seven_day", "7d")].into_iter().flatten().collect();
    if windows.is_empty() {
        return Err("Claude usage response had no five_hour/seven_day data (endpoint changed?)".into());
    }
    let mut scoped = Vec::new();
    for l in v.get("limits").and_then(Value::as_array).into_iter().flatten() {
        if l.get("kind").and_then(Value::as_str) != Some("weekly_scoped") {
            continue;
        }
        let used = l.get("percent_precise").or_else(|| l.get("percent")).and_then(Value::as_f64).unwrap_or(0.0);
        if used <= 0.0 {
            continue;
        }
        let label = l
            .pointer("/scope/model/display_name")
            .and_then(Value::as_str)
            .unwrap_or("Model")
            .to_string();
        scoped.push(ScopedLimit { label, used_percent: used, resets_at: parse_ts(l.get("resets_at")) });
    }
    Ok(vec![Group { name: "Claude".into(), windows, scoped }])
}

/// Newest statusline `rate_limits` snapshot written by the user's statusline script.
async fn claude_statusline_fallback() -> Option<Vec<Group>> {
    let dir: PathBuf = dirs::home_dir()?.join(".cache/herdr-usage/accounts");
    let mut rd = tokio::fs::read_dir(&dir).await.ok()?;
    let mut best: Option<(i64, Value)> = None;
    while let Ok(Some(e)) = rd.next_entry().await {
        if e.path().extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(s) = tokio::fs::read_to_string(e.path()).await else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&s) else { continue };
        let at = v.get("at").and_then(Value::as_i64).unwrap_or(0);
        if v.get("rate_limits").is_some() && best.as_ref().map_or(true, |(b, _)| at > *b) {
            best = Some((at, v));
        }
    }
    parse_statusline(&best?.1)
}

fn parse_statusline(v: &Value) -> Option<Vec<Group>> {
    let rl = v.get("rate_limits")?;
    let window = |key: &str, label: &str| -> Option<Window> {
        let w = rl.get(key)?;
        Some(Window {
            window: label.into(),
            used_percent: w.get("used_percentage")?.as_f64()?,
            resets_at: parse_ts(w.get("resets_at")),
        })
    };
    let windows: Vec<Window> = [window("five_hour", "5h"), window("seven_day", "7d")].into_iter().flatten().collect();
    (!windows.is_empty()).then(|| vec![Group { name: "Claude".into(), windows, scoped: vec![] }])
}

// ---------------------------------------------------------------- Antigravity

async fn read_agy() -> Result<(Vec<Group>, &'static str), String> {
    let tmp = std::env::temp_dir();
    let child = tokio::process::Command::new("agy")
        .args(["usage", "--json"])
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .current_dir(&tmp)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = match tokio::time::timeout(AGY_TIMEOUT, child).await {
        Err(_) => return Err("`agy usage` timed out".into()),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err("Antigravity CLI (`agy`) is not installed".into())
        }
        Ok(Err(e)) => return Err(format!("could not run `agy usage`: {e}")),
        Ok(Ok(o)) => o,
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let v: Value = match serde_json::from_str(stdout.trim()) {
        Ok(v) => v,
        Err(_) => {
            let err = String::from_utf8_lossy(&out.stderr);
            let msg = err.lines().chain(stdout.lines()).find(|l| !l.trim().is_empty()).unwrap_or("no output");
            return Err(format!("`agy usage` failed: {}", msg.chars().take(200).collect::<String>()));
        }
    };
    parse_agy(&v).map(|g| (g, "live"))
}

fn parse_agy(v: &Value) -> Result<Vec<Group>, String> {
    if let Some(s) = v.get("status").and_then(Value::as_str) {
        if s != "SUCCESS" {
            let msg = v.pointer("/error/message").or_else(|| v.get("message")).and_then(Value::as_str).unwrap_or(s);
            return Err(format!("`agy usage` returned {msg}"));
        }
    }
    let groups = v
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .ok_or("`agy usage` output had no quota groups (CLI changed or not signed in?)")?;
    let mut out = Vec::new();
    for g in groups {
        let name = g.get("name").and_then(Value::as_str).unwrap_or("Models").to_string();
        let mut windows = Vec::new();
        for b in g.get("buckets").and_then(Value::as_array).into_iter().flatten() {
            let label = match b.get("window").and_then(Value::as_str) {
                Some("5h") => "5h",
                Some("weekly") | Some("7d") => "7d",
                _ => continue,
            };
            let remaining = b.get("remaining_fraction").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
            windows.push(Window {
                window: label.into(),
                used_percent: ((1.0 - remaining) * 1000.0).round() / 10.0,
                resets_at: parse_ts(b.get("reset_time")),
            });
        }
        windows.sort_by_key(|w| if w.window == "5h" { 0 } else { 1 });
        if !windows.is_empty() {
            out.push(Group { name, windows, scoped: vec![] });
        }
    }
    if out.is_empty() {
        return Err("`agy usage` reported no 5h/weekly quotas".into());
    }
    Ok(out)
}

// ---------------------------------------------------------------- OpenCode Go

async fn read_opencode_go() -> Result<(Vec<Group>, &'static str), String> {
    let tmp = std::env::temp_dir();
    let child = tokio::process::Command::new("opencode")
        .args(["--standalone", "api", "GET", "/api/experimental/usage/limits"])
        .current_dir(&tmp)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = match tokio::time::timeout(OPENCODE_TIMEOUT, child).await {
        Err(_) => return Err("`opencode api` timed out".into()),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err("opencode CLI is not installed".into())
        }
        Ok(Err(e)) => return Err(format!("could not run `opencode api`: {e}")),
        Ok(Ok(o)) => o,
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Option<Value> = serde_json::from_str(stdout.trim()).ok();
    if let Some(v) = parsed.as_ref() {
        if let Some(err) = v.get("error") {
            let msg = err.get("message").and_then(Value::as_str).unwrap_or("OpenCode Go usage request failed");
            return Err(msg.chars().take(200).collect());
        }
    }
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = err.lines().chain(stdout.lines()).find(|l| !l.trim().is_empty()).unwrap_or("unknown error");
        return Err(format!("`opencode api` failed: {}", msg.chars().take(200).collect::<String>()));
    }
    let v = parsed.ok_or("`opencode api` returned no JSON")?;
    parse_opencode_go(&v).map(|g| (g, "live"))
}

fn parse_epoch_ms(v: Option<&Value>) -> Option<DateTime<Utc>> {
    match v? {
        Value::Number(n) => {
            let n = n.as_i64()?;
            if n.abs() >= 100_000_000_000 {
                Utc.timestamp_millis_opt(n).single()
            } else {
                Utc.timestamp_opt(n, 0).single()
            }
        }
        Value::String(s) => DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc)),
        _ => None,
    }
}

fn parse_opencode_go(v: &Value) -> Result<Vec<Group>, String> {
    let go = v.pointer("/data/go").or_else(|| v.get("go")).filter(|g| !g.is_null());
    let go = go.ok_or("OpenCode Go is not enabled on this account")?;
    let mut windows = Vec::new();
    for (key, label) in [("rolling", "5h"), ("weekly", "7d"), ("monthly", "30d")] {
        let Some(w) = go.get(key).filter(|w| !w.is_null()) else { continue };
        let Some(percent) = w.get("percent").and_then(Value::as_f64) else { continue };
        let limited = w.get("limited").and_then(Value::as_bool).unwrap_or(false);
        windows.push(Window {
            window: label.into(),
            used_percent: if limited { percent.max(100.0) } else { percent },
            resets_at: parse_epoch_ms(w.get("resetsAt").or_else(|| w.get("resets_at"))),
        });
    }
    if windows.is_empty() {
        return Err("OpenCode Go usage response had no rolling/weekly/monthly limits".into());
    }
    Ok(vec![Group { name: "OpenCode Go".into(), windows, scoped: vec![] }])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_claude_endpoint() {
        let v = json!({
            "five_hour": {"utilization": 4.0, "utilization_precise": 3.9, "resets_at": "2026-12-13T15:30:00.084579+00:00"},
            "seven_day": {"utilization": 9.0, "resets_at": "2026-12-18T19:00:00+00:00"},
            "seven_day_opus": null,
            "limits": [
                {"kind": "session", "percent": 4},
                {"kind": "weekly_scoped", "percent": 0, "scope": {"model": {"display_name": "Fable"}}},
                {"kind": "weekly_scoped", "percent": 12, "percent_precise": 12.5, "scope": {"model": {"display_name": "Opus"}}, "resets_at": "2026-12-18T19:00:00+00:00"}
            ]
        });
        let g = parse_claude(&v).unwrap();
        assert_eq!(g[0].windows.len(), 2);
        assert_eq!(g[0].windows[0].window, "5h");
        assert_eq!(g[0].windows[0].used_percent, 3.9);
        assert!(g[0].windows[1].resets_at.is_some());
        assert_eq!(g[0].scoped.len(), 1, "zero-usage scoped limits are hidden");
        assert_eq!(g[0].scoped[0].label, "Opus");
        assert!(parse_claude(&json!({"foo": 1})).is_err());
    }

    #[test]
    fn parses_statusline_snapshot() {
        let v = json!({"at": 1, "rate_limits": {"five_hour": {"used_percentage": 5, "resets_at": 1797175800}, "seven_day": {"used_percentage": 9, "resets_at": 1797620400}}});
        let g = parse_statusline(&v).unwrap();
        assert_eq!(g[0].windows[1].used_percent, 9.0);
        assert_eq!(g[0].windows[0].resets_at.unwrap().timestamp(), 1797175800);
    }

    #[test]
    fn parses_agy_usage() {
        let v = json!({"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
            {"name":"Gemini Models","buckets":[
                {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.2396,"reset_time":"2026-12-16T07:32:29Z"},
                {"id":"gemini-5h","window":"5h","remaining_fraction":0.9332,"reset_time":"2026-12-13T17:05:48Z"}]},
            {"name":"Claude and GPT models","buckets":[
                {"id":"3p-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2026-12-16T11:27:38Z"},
                {"id":"3p-5h","window":"5h","remaining_fraction":1}]}]}}});
        let g = parse_agy(&v).unwrap();
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].windows[0].window, "5h", "5h sorted first");
        assert_eq!(g[0].windows[0].used_percent, 6.7);
        assert_eq!(g[0].windows[1].used_percent, 76.0);
        assert_eq!(g[1].windows[0].used_percent, 0.0);
        assert!(g[1].windows[0].resets_at.is_none());
        assert!(parse_agy(&json!({"status":"ERROR","message":"not signed in"})).is_err());
    }

    #[test]
    fn parses_opencode_go_limits() {
        let v = json!({"location":{"directory":"/tmp"},"data":{"workspace":{"id":"wrk_1"},"go":{
            "rolling":{"percent":0,"limited":false,"resetsAt":1797857936000_i64},
            "weekly":{"percent":5,"limited":false,"resetsAt":1798416000000_i64},
            "monthly":{"percent":2,"limited":false,"resetsAt":1800362478000_i64}
        },"budgets":[]}});
        let g = parse_opencode_go(&v).unwrap();
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].windows.len(), 3);
        assert_eq!(g[0].windows[0].window, "5h");
        assert_eq!(g[0].windows[1].window, "7d");
        assert_eq!(g[0].windows[2].window, "30d");
        assert_eq!(g[0].windows[1].used_percent, 5.0);
        assert_eq!(g[0].windows[0].resets_at.unwrap().timestamp(), 1797857936);
        assert!(parse_opencode_go(&json!({"data":{"go":null}})).is_err());
        assert!(parse_opencode_go(&json!({"data":{"go":{}}})).is_err());
    }

    #[test]
    fn opencode_go_limited_counts_as_full() {
        let v = json!({"data":{"go":{"rolling":{"percent":99,"limited":true,"resetsAt":1797857936000_i64}}}});
        let g = parse_opencode_go(&v).unwrap();
        assert_eq!(g[0].windows.len(), 1);
        assert_eq!(g[0].windows[0].used_percent, 100.0);
    }

    #[test]
    fn failed_read_keeps_last_good_groups() {
        let prev = merge("agy", "Antigravity", Ok((vec![Group { name: "G".into(), windows: vec![], scoped: vec![] }], "live")), None);
        let m = merge("agy", "Antigravity", Err("boom".into()), Some(prev.clone()));
        assert_eq!(m.groups, prev.groups);
        assert_eq!(m.fetched_at, prev.fetched_at);
        assert_eq!(m.error.as_deref(), Some("boom"));
    }

    /// Live check against this machine's logins: `cargo test live_usage -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live_usage() {
        let snap = refresh().await;
        for a in &snap.agents {
            println!("{} source={:?} error={:?}", a.label, a.source, a.error);
            for g in &a.groups {
                for w in &g.windows {
                    println!("  {} {}: {:.1}% resets {:?}", g.name, w.window, w.used_percent, w.resets_at);
                }
                for sc in &g.scoped {
                    println!("  {} scoped {}: {:.1}%", g.name, sc.label, sc.used_percent);
                }
            }
        }
    }

    #[test]
    fn reads_token_without_exposing_rest() {
        assert_eq!(token_from_credentials(r#"{"claudeAiOauth":{"accessToken":"abc"}}"#).as_deref(), Some("abc"));
        assert!(token_from_credentials(r#"{"mcpOAuth":{}}"#).is_none());
    }
}
