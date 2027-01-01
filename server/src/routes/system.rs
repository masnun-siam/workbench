use std::net::{IpAddr, UdpSocket};
use std::time::Duration;

use axum::{extract::State, Json};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::process::Command;

use crate::{
    config::is_local_host,
    db,
    error::{AppError, AppResult},
    models::WorkbenchSettings,
    services::health,
    state::AppState,
};

#[derive(Debug, Clone, Serialize)]
pub struct ConnectionRoute {
    pub kind: String,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectionInfo {
    pub v: u8,
    pub name: String,
    pub port: u16,
    pub local_only: bool,
    pub auth_required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    pub routes: Vec<ConnectionRoute>,
}

pub async fn get_ping(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "workbench",
        "port": state.config.port,
    }))
}

pub async fn get_connection_info(State(state): State<AppState>) -> AppResult<Json<ConnectionInfo>> {
    let port = state.config.port;
    let local_only = is_local_host(&state.config.host);
    let name = detect_host_name().await;

    let (lan_ip, ts_ip, ts_domain) = tokio::join!(
        detect_lan_ip(),
        detect_tailscale_ip(),
        detect_tailscale_domain(port),
    );

    let mut routes = Vec::new();
    if !local_only {
        if let Some(ip) = lan_ip {
            let host = format_url_host(&ip);
            routes.push(ConnectionRoute {
                kind: "lan".to_string(),
                label: "Local Wi-Fi".to_string(),
                url: format!("http://{host}:{port}"),
            });
        }
    }
    if let Some((url, is_https)) = ts_domain {
        if !local_only || is_https {
            routes.push(ConnectionRoute {
                kind: "tailscale_domain".to_string(),
                label: if is_https {
                    "Tailscale HTTPS".to_string()
                } else {
                    "Tailscale Domain".to_string()
                },
                url,
            });
        }
    }
    if !local_only {
        if let Some(ip) = ts_ip {
            let host = format_url_host(&ip);
            routes.push(ConnectionRoute {
                kind: "tailscale_ip".to_string(),
                label: "Tailscale IP".to_string(),
                url: format!("http://{host}:{port}"),
            });
        }
    }

    Ok(Json(ConnectionInfo {
        v: 1,
        name,
        port,
        local_only,
        auth_required: state.config.bearer_token.is_some(),
        token: state.config.bearer_token.clone(),
        routes,
    }))
}

async fn run_cmd_trimmed(program: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(2), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn format_url_host(ip: &str) -> String {
    if ip.contains(':') && !ip.starts_with('[') {
        format!("[{ip}]")
    } else {
        ip.to_string()
    }
}

fn is_usable_lan_ip(ip: &str) -> bool {
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() && !is_tailscale_cgnat(ip),
        Ok(IpAddr::V6(v6)) => !v6.is_loopback() && !v6.is_unspecified(),
        Err(_) => false,
    }
}

async fn detect_host_name() -> String {
    if let Some(name) = run_cmd_trimmed("scutil", &["--get", "ComputerName"]).await {
        return name;
    }
    if let Some(name) = run_cmd_trimmed("hostname", &["-s"]).await {
        return name;
    }
    "Workbench".to_string()
}

fn is_tailscale_cgnat(ip: &str) -> bool {
    if let Ok(IpAddr::V4(v4)) = ip.parse::<IpAddr>() {
        let [a, b, ..] = v4.octets();
        return a == 100 && (64..=127).contains(&b);
    }
    false
}

async fn detect_lan_ip() -> Option<String> {
    for iface in ["en0", "en1", "en2", "en3", "en4", "en5", "en6", "en7", "en8"] {
        if let Some(ip) = run_cmd_trimmed("ipconfig", &["getifaddr", iface]).await {
            if is_usable_lan_ip(&ip) {
                return Some(ip);
            }
        }
    }
    // Cross-platform fallback via local UDP routing table lookup (no packets sent).
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("1.1.1.1:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip().to_string();
                if is_usable_lan_ip(&ip) {
                    return Some(ip);
                }
            }
        }
    }
    None
}

async fn detect_tailscale_ip() -> Option<String> {
    let status_raw = run_cmd_trimmed("tailscale", &["status", "--json"]).await?;
    let status: Value = serde_json::from_str(&status_raw).ok()?;
    if status.get("BackendState").and_then(|v| v.as_str()) != Some("Running") {
        return None;
    }
    let out = run_cmd_trimmed("tailscale", &["ip", "-4"]).await?;
    out.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

async fn detect_tailscale_domain(port: u16) -> Option<(String, bool)> {
    let status_raw = run_cmd_trimmed("tailscale", &["status", "--json"]).await?;
    let status: Value = serde_json::from_str(&status_raw).ok()?;
    if status.get("BackendState").and_then(|v| v.as_str()) != Some("Running") {
        return None;
    }
    let dns_name = status
        .pointer("/Self/DNSName")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().trim_end_matches('.'))
        .filter(|s| !s.is_empty())?
        .to_string();

    let port_suffix = format!(":{port}");

    if let Some(serve_raw) = run_cmd_trimmed("tailscale", &["serve", "status", "--json"]).await {
        if let Ok(serve) = serde_json::from_str::<Value>(&serve_raw) {
            if let Some(web_map) = serve.get("Web").and_then(|v| v.as_object()) {
                for (host_port, cfg) in web_map {
                    let matched_mount = cfg
                        .get("Handlers")
                        .and_then(|h| h.as_object())
                        .and_then(|handlers| {
                            handlers.iter().find_map(|(mount, entry)| {
                                let proxy = entry.get("Proxy").and_then(|p| p.as_str())?.trim_end_matches('/');
                                if proxy.ends_with(&port_suffix) {
                                    Some(mount.as_str())
                                } else {
                                    None
                                }
                            })
                        });

                    if let Some(mount) = matched_mount {
                        let serve_port = host_port
                            .rsplit_once(':')
                            .and_then(|(_, p)| p.parse::<u16>().ok())
                            .unwrap_or(443);
                        let is_http_only = serve
                            .pointer(&format!("/TCP/{serve_port}/HTTP"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false)
                            && !serve
                                .pointer(&format!("/TCP/{serve_port}/HTTPS"))
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                        let scheme = if is_http_only { "http" } else { "https" };
                        let default_port = if is_http_only { 80 } else { 443 };
                        let clean_mount = mount.trim_end_matches('/');
                        let path = if clean_mount.is_empty() || clean_mount == "/" {
                            ""
                        } else {
                            clean_mount
                        };
                        let url = if serve_port == default_port {
                            format!("{scheme}://{dns_name}{path}")
                        } else {
                            format!("{scheme}://{dns_name}:{serve_port}{path}")
                        };
                        return Some((url, !is_http_only));
                    }
                }
            }
        }
    }

    Some((format!("http://{dns_name}:{port}"), false))
}

#[derive(Debug, serde::Deserialize)]
pub struct HealthQuery {
    /// `1`/`true`: run `brew update` and re-ask `brew outdated` (Settings › Re-check).
    #[serde(default)]
    pub refresh: Option<String>,
}

pub async fn get_health(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<HealthQuery>,
) -> AppResult<Json<Value>> {
    let refresh = matches!(q.refresh.as_deref(), Some("1" | "true"));
    let tools = health::check_cli_tools(refresh).await;
    let active_runs = state.runner.active_count().await;
    Ok(Json(json!({
        "ok": true,
        "auth_required": state.config.bearer_token.is_some(),
        "active_runs": active_runs,
        "tools": tools,
        "slackcli": health::slackcli_health().await,
    })))
}

pub async fn get_settings(State(state): State<AppState>) -> AppResult<Json<WorkbenchSettings>> {
    let settings = db::get_settings(&state.pool).await?;
    Ok(Json(settings))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Json(payload): Json<WorkbenchSettings>,
) -> AppResult<Json<WorkbenchSettings>> {
    crate::services::adapters::require(&payload.default_engine)
        .map_err(|e| AppError::BadRequest(e.replacen("Invalid engine", "Invalid default_engine", 1)))?;
    // Disabled agents must name a real engine (base adapter or claude:<profile> shape) and
    // may not include the default engine.
    let mut seen = std::collections::HashSet::new();
    for id in &payload.disabled_agents {
        if !seen.insert(id.clone()) {
            return Err(AppError::BadRequest(format!("disabled_agents contains duplicate '{id}'")));
        }
        if crate::services::adapters::get(id).is_none() {
            return Err(AppError::BadRequest(format!("disabled_agents contains unknown engine '{id}'")));
        }
    }
    if payload.disabled_agents.iter().any(|d| d == &payload.default_engine) {
        return Err(AppError::BadRequest(
            "default_engine cannot be disabled".to_string(),
        ));
    }
    if !crate::models::is_valid_permission_mode(&payload.default_permission_mode) {
        return Err(AppError::BadRequest(format!(
            "Invalid default_permission_mode '{}': must be 'accept-edits', 'auto', 'plan', or 'bypass'",
            payload.default_permission_mode
        )));
    }
    if payload.max_parallel < 1 {
        return Err(AppError::BadRequest(
            "max_parallel must be at least 1".to_string(),
        ));
    }
    if !(5..=10080).contains(&payload.auto_end_idle_minutes) {
        return Err(AppError::BadRequest(
            "auto_end_idle_minutes must be between 5 and 10080".to_string(),
        ));
    }

    if !(1..=1440).contains(&payload.idle_nudge_minutes) {
        return Err(AppError::BadRequest(
            "idle_nudge_minutes must be between 1 and 1440".to_string(),
        ));
    }
    if payload.idle_nudge_enabled && payload.idle_nudge_prompt.trim().is_empty() {
        return Err(AppError::BadRequest("idle_nudge_prompt cannot be empty".to_string()));
    }
    let mut payload = payload;
    // The legacy field is read for migration only (see `WorkbenchSettings::migrate_legacy`);
    // defaults are written to `engine_defaults`.
    if !payload.engine_defaults.contains_key("opencode") {
        payload.migrate_legacy();
    }
    payload.opencode_default_model = String::new();
    payload.engine_defaults = crate::services::engine_models::validate_defaults(&state.pool, &payload.engine_defaults)
        .await
        .map_err(AppError::BadRequest)?;
    if !matches!(
        payload.dictation.provider.as_str(),
        "deepgram" | "openai_compatible" | "local"
    ) {
        return Err(AppError::BadRequest(format!(
            "Invalid dictation.provider '{}': must be 'deepgram', 'openai_compatible' or 'local'",
            payload.dictation.provider
        )));
    }
    if !payload.dictation.local_model.is_empty() && state.local_stt.find(&payload.dictation.local_model).is_none() {
        return Err(AppError::BadRequest(format!(
            "Unknown dictation.local_model '{}'",
            payload.dictation.local_model
        )));
    }
    if matches!(payload.dictation.local_unload_timeout_secs, Some(s) if s < -1) {
        return Err(AppError::BadRequest(
            "dictation.local_unload_timeout_secs must be -1 (never), 0 (immediately) or a number of seconds"
                .to_string(),
        ));
    }
    if !matches!(payload.dictation.mode.as_str(), "streaming" | "batch") {
        return Err(AppError::BadRequest(format!(
            "Invalid dictation.mode '{}': must be 'streaming' or 'batch'",
            payload.dictation.mode
        )));
    }
    if payload.dictation.model.trim().is_empty() {
        return Err(AppError::BadRequest(
            "dictation.model cannot be empty".to_string(),
        ));
    }

    let prev = db::get_settings(&state.pool).await.ok();
    db::save_settings(&state.pool, &payload).await?;
    if prev
        .as_ref()
        .is_some_and(|p| p.mail_hermes != payload.mail_hermes || p.vault_rag_hermes != payload.vault_rag_hermes)
    {
        crate::services::hermes::reload_for_mcp_change(&state);
    }
    if crate::services::slack::set_slack_workspace(&payload.slack_workspace) {
        state.slack.on_workspace_changed(&state.pool).await;
        crate::services::health::reset_slackcli_cache().await;
    }
    state.local_stt.unload_unselected(&payload.dictation.local_model);
    state.vault_rag.wake();
    state.runner.queue_notify.notify_one();
    Ok(Json(payload))
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct AgentsUsageQuery {
    /// `?refresh=1` polls the providers now instead of returning the cached snapshot.
    #[serde(default)]
    pub refresh: Option<String>,
}

/// Claude / Antigravity / OpenCode Go subscription usage (5h + 7d, plus monthly for Go), cached and polled every 60s.
pub async fn agents_usage(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<AgentsUsageQuery>,
) -> Json<crate::services::agent_usage::UsageSnapshot> {
    let force = matches!(q.refresh.as_deref(), Some("1" | "true"));
    let mut snap = crate::services::agent_usage::get(force).await;
    if let Ok(settings) = db::get_settings(&state.pool).await {
        snap.agents.retain(|a| settings.agent_enabled(&a.agent));
    }
    Json(snap)
}

/// jev call counts, cache hits, errors and cost over the last 24 hours.
pub async fn jev_usage(State(state): State<AppState>) -> AppResult<Json<Value>> {
    Ok(Json(crate::services::jev::usage(&state.pool).await?))
}
