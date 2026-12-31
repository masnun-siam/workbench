//! Pre-launch healthcheck for coding agents (`GET /api/agents/health`).
//!
//! Probes every registered adapter (binary in `PATH` + API/endpoint reachability) in parallel
//! with a short timeout so the UI can detect an unreachable agent before starting a run and
//! offer healthy alternatives.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use chrono::Utc;
use futures::future::join_all;
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;

use crate::{
    config::AppConfig,
    db,
    services::{
        adapters::{self, AgentAdapter},
        agent_endpoints::{self, ResolvedEndpoint},
    },
};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize)]
pub struct EndpointHealth {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub healthy: bool,
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentHealthItem {
    pub id: String,
    pub label: String,
    pub healthy: bool,
    pub binary_ok: bool,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Per-endpoint reachability (opencode only: the engine that runs on Workbench's agent endpoints).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub endpoints: Vec<EndpointHealth>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TargetHealth {
    pub engine: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub healthy: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentHealthReport {
    pub agents: Vec<AgentHealthItem>,
    pub checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<TargetHealth>,
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    ok: bool,
    latency_ms: u64,
    reason: Option<String>,
}

/// Checks if `binary` exists as an executable file in `PATH`.
pub fn binary_in_path(binary: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else { return false };
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(binary);
        if is_executable(&candidate) {
            return true;
        }
    }
    false
}

#[cfg(unix)]
fn is_executable(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).map(|m| m.is_file() && (m.permissions().mode() & 0o111 != 0)).unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &std::path::Path) -> bool {
    path.is_file()
}

fn claude_probe_url() -> String {
    std::env::var("ANTHROPIC_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| "https://api.anthropic.com".to_string())
}

fn agy_probe_url() -> String {
    "https://cloudcode-pa.googleapis.com".to_string()
}

fn qwen_probe_url() -> String {
    for var in ["OPENAI_BASE_URL", "DASHSCOPE_BASE_URL"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim().trim_end_matches('/');
            if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                return trimmed.to_string();
            }
        }
    }
    if let Some(url) = qwen_settings_base_url() {
        return url;
    }
    "https://dashscope-intl.aliyuncs.com".to_string()
}

fn qwen_settings_base_url() -> Option<String> {
    let base = std::env::var_os("QWEN_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(dirs::home_dir()?.join(".qwen")))?;
    let raw = std::fs::read_to_string(base.join("settings.json")).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    for ptr in ["/security/auth/baseUrl", "/openaiBaseUrl", "/baseUrl"] {
        if let Some(u) = val.pointer(ptr).and_then(Value::as_str) {
            let trimmed = u.trim().trim_end_matches('/');
            if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn probe_url_for(adapter: &dyn AgentAdapter) -> Option<String> {
    match adapter.id() {
        "claude" => Some(claude_probe_url()),
        "agy" => Some(agy_probe_url()),
        "qwen" => Some(qwen_probe_url()),
        _ => None,
    }
}

fn describe_reqwest_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return format!("Timed out after {}s", PROBE_TIMEOUT.as_secs());
    }
    if err.is_connect() {
        let msg = err.to_string();
        if msg.to_lowercase().contains("connection refused") {
            return "Connection refused".to_string();
        }
        if msg.to_lowercase().contains("dns") || msg.to_lowercase().contains("resolve") {
            return "DNS lookup failed".to_string();
        }
        return "Could not connect".to_string();
    }
    err.to_string()
}

/// Probes an HTTP URL for reachability.
///
/// - When `check_auth` is `true` (OpenAI-compatible `opencode` endpoints), we send `GET` with
///   the optional Bearer token and treat 401/403 as unhealthy (invalid/missing key) and 5xx as
///   unhealthy. 2xx, 404 and 405 are treated as reachable.
/// - When `check_auth` is `false` (cloud agent APIs probed without user credentials), we send
///   `HEAD` and treat any non-5xx HTTP response as reachable. A server that does not implement
///   `HEAD` (405/501, e.g. a local Python gateway) is asked again with `GET`.
async fn probe_http(
    client: &reqwest::Client,
    url: &str,
    api_key: Option<&str>,
    check_auth: bool,
) -> ProbeOutcome {
    let start = Instant::now();
    let send = |method: reqwest::Method| {
        let mut req = client.request(method, url).header("user-agent", "workbench-healthcheck");
        if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
            req = req.bearer_auth(key.trim());
        }
        req.send()
    };
    let mut result = send(if check_auth { reqwest::Method::GET } else { reqwest::Method::HEAD }).await;
    if !check_auth && result.as_ref().is_ok_and(|r| matches!(r.status().as_u16(), 405 | 501)) {
        result = send(reqwest::Method::GET).await;
    }
    match result {
        Ok(resp) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            let status = resp.status();
            let code = status.as_u16();
            if status.is_server_error() {
                ProbeOutcome {
                    ok: false,
                    latency_ms,
                    reason: Some(format!("HTTP {code} {}", status.canonical_reason().unwrap_or("Server Error"))),
                }
            } else if check_auth && (code == 401 || code == 403) {
                ProbeOutcome {
                    ok: false,
                    latency_ms,
                    reason: Some(format!("HTTP {code} (check API key)")),
                }
            } else {
                ProbeOutcome { ok: true, latency_ms, reason: None }
            }
        }
        Err(err) => ProbeOutcome {
            ok: false,
            latency_ms: start.elapsed().as_millis() as u64,
            reason: Some(describe_reqwest_error(&err)),
        },
    }
}

async fn probe_endpoint(client: &reqwest::Client, ep: &ResolvedEndpoint) -> EndpointHealth {
    let url = format!("{}/models", ep.base_url.trim_end_matches('/'));
    let outcome = probe_http(client, &url, ep.api_key.as_deref(), true).await;
    EndpointHealth {
        id: ep.id.clone(),
        name: ep.name.clone(),
        base_url: ep.base_url.clone(),
        models: ep.models.clone(),
        healthy: outcome.ok,
        latency_ms: Some(outcome.latency_ms),
        reason: outcome.reason,
    }
}

/// A cc-profile account: Claude's own result, except that a custom endpoint is probed instead of
/// Anthropic's API and `cc-profile` has to be installed.
async fn probe_profile(client: &reqwest::Client, id: String, agents: &[AgentHealthItem]) -> Option<AgentHealthItem> {
    let mut item = agents.iter().find(|a| a.id == "claude")?.clone();
    item.label = adapters::label(&id);
    if !binary_in_path("cc-profile") {
        item.healthy = false;
        item.binary_ok = false;
        item.reason = Some("`cc-profile` not found in PATH".to_string());
    } else if let (true, Some(url)) = (item.binary_ok, adapters::profiles::endpoint_url(&id)) {
        let p = probe_http(client, &url, None, false).await;
        item.healthy = p.ok;
        item.reachable = p.ok;
        item.latency_ms = Some(p.latency_ms);
        item.reason = p.reason;
    }
    item.id = id;
    Some(item)
}

async fn probe_adapter(
    client: &reqwest::Client,
    adapter: &'static dyn AgentAdapter,
    endpoints: &[ResolvedEndpoint],
) -> AgentHealthItem {
    let binary_ok = binary_in_path(adapter.binary());
    if !binary_ok {
        return AgentHealthItem {
            id: adapter.id().to_string(),
            label: adapter.label().to_string(),
            healthy: false,
            binary_ok: false,
            reachable: false,
            latency_ms: None,
            reason: Some(format!("`{}` CLI not found in PATH", adapter.binary())),
            endpoints: Vec::new(),
        };
    }

    // Only opencode runs on Workbench's agent endpoints; other engines pick provider model ids.
    if adapter.id() == "opencode" {
        let ep_results = join_all(endpoints.iter().map(|ep| probe_endpoint(client, ep))).await;
        if ep_results.is_empty() {
            return AgentHealthItem {
                id: adapter.id().to_string(),
                label: adapter.label().to_string(),
                healthy: true,
                binary_ok: true,
                reachable: true,
                latency_ms: None,
                reason: None,
                endpoints: Vec::new(),
            };
        }
        let any_healthy = ep_results.iter().any(|e| e.healthy);
        let min_latency = ep_results.iter().filter(|e| e.healthy).filter_map(|e| e.latency_ms).min();
        let reason = if any_healthy {
            None
        } else {
            let first = &ep_results[0];
            Some(format!(
                "Endpoint '{}' unreachable: {}",
                first.name,
                first.reason.as_deref().unwrap_or("unreachable")
            ))
        };
        return AgentHealthItem {
            id: adapter.id().to_string(),
            label: adapter.label().to_string(),
            healthy: any_healthy,
            binary_ok: true,
            reachable: any_healthy,
            latency_ms: min_latency,
            reason,
            endpoints: ep_results,
        };
    }

    if let Some(url) = probe_url_for(adapter) {
        let outcome = probe_http(client, &url, None, false).await;
        return AgentHealthItem {
            id: adapter.id().to_string(),
            label: adapter.label().to_string(),
            healthy: outcome.ok,
            binary_ok: true,
            reachable: outcome.ok,
            latency_ms: Some(outcome.latency_ms),
            reason: outcome.reason.map(|r| format!("{url}: {r}")),
            endpoints: Vec::new(),
        };
    }

    AgentHealthItem {
        id: adapter.id().to_string(),
        label: adapter.label().to_string(),
        healthy: true,
        binary_ok: true,
        reachable: true,
        latency_ms: None,
        reason: None,
        endpoints: Vec::new(),
    }
}

/// Evaluates whether the requested `(engine, model)` target is healthy given the probed agents.
pub fn evaluate_target(
    agents: &[AgentHealthItem],
    engine: &str,
    model: Option<&str>,
    opencode_default_model: &str,
) -> TargetHealth {
    let model_trimmed = model.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let Some(agent) = agents.iter().find(|a| a.id == engine) else {
        return TargetHealth {
            engine: engine.to_string(),
            model: model_trimmed,
            healthy: false,
            reason: Some(format!("Unknown agent '{engine}'")),
        };
    };
    if !agent.binary_ok {
        return TargetHealth {
            engine: engine.to_string(),
            model: model_trimmed,
            healthy: false,
            reason: agent.reason.clone(),
        };
    }
    if !agent.endpoints.is_empty() {
        let effective_model = model_trimmed
            .as_deref()
            .or_else(|| (!opencode_default_model.trim().is_empty()).then_some(opencode_default_model.trim()));
        if let Some(m) = effective_model {
            if let Some((ep_id, _)) = agent_endpoints::split_model(m) {
                if let Some(ep) = agent.endpoints.iter().find(|e| e.id == ep_id) {
                    return TargetHealth {
                        engine: engine.to_string(),
                        model: Some(m.to_string()),
                        healthy: ep.healthy,
                        reason: if ep.healthy {
                            None
                        } else {
                            Some(format!(
                                "Endpoint '{}' ({}) is unreachable: {}",
                                ep.name,
                                ep.base_url,
                                ep.reason.as_deref().unwrap_or("unreachable")
                            ))
                        },
                    };
                }
            }
        }
    }
    TargetHealth {
        engine: engine.to_string(),
        model: model_trimmed,
        healthy: agent.healthy,
        reason: agent.reason.clone(),
    }
}

/// Probes every registered agent (and all configured OpenAI-compatible endpoints) in parallel.
pub async fn check_all(
    pool: &SqlitePool,
    config: &AppConfig,
    target_engine: Option<&str>,
    target_model: Option<&str>,
) -> anyhow::Result<AgentHealthReport> {
    let keys = config.agent_endpoint_api_keys();
    let endpoints = agent_endpoints::resolved(pool, &keys).await?;
    let default_model = db::get_settings(pool)
        .await
        .ok()
        .and_then(|s| s.default_model("opencode").map(str::to_string))
        .unwrap_or_default();

    let client = reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .connect_timeout(PROBE_TIMEOUT)
        .build()?;

    let disabled = db::get_settings(pool).await.map(|s| s.disabled_agents).unwrap_or_default();
    let adapters: Vec<_> = adapters::all().into_iter().filter(|a| !disabled.iter().any(|d| d == a.id())).collect();
    let mut agents = join_all(adapters.iter().map(|a| probe_adapter(&client, *a, &endpoints))).await;
    let profiles = join_all(
        adapters::profiles::list()
            .into_iter()
            .map(|p| format!("claude:{p}"))
            .filter(|id| !disabled.iter().any(|d| d == id))
            .map(|id| probe_profile(&client, id, &agents)),
    )
    .await;
    agents.extend(profiles.into_iter().flatten());

    let target = target_engine
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|eng| evaluate_target(&agents, eng, target_model, &default_model));

    Ok(AgentHealthReport {
        agents,
        checked_at: Utc::now().to_rfc3339(),
        target,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::StatusCode, routing::get, Router};
    use tokio::net::TcpListener;

    async fn spawn_mock(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn probe_http_retries_with_get_when_head_is_unsupported() {
        let no_head = || get(|| async { StatusCode::OK }).head(|| async { StatusCode::NOT_IMPLEMENTED });
        let down = || get(|| async { StatusCode::SERVICE_UNAVAILABLE }).head(|| async { StatusCode::NOT_IMPLEMENTED });
        let base = spawn_mock(Router::new().route("/up", no_head()).route("/down", down())).await;
        let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().unwrap();

        assert!(probe_http(&client, &format!("{base}/up"), None, false).await.ok);
        let down = probe_http(&client, &format!("{base}/down"), None, false).await;
        assert!(!down.ok);
        assert!(down.reason.unwrap().contains("503"));
    }

    #[tokio::test]
    async fn probe_http_handles_statuses_and_connection_refused() {
        let base = spawn_mock(
            Router::new()
                .route("/ok/models", get(|| async { StatusCode::OK }))
                .route("/notfound/models", get(|| async { StatusCode::NOT_FOUND }))
                .route("/unauth/models", get(|| async { StatusCode::UNAUTHORIZED }))
                .route("/down/models", get(|| async { StatusCode::SERVICE_UNAVAILABLE })),
        )
        .await;
        let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().unwrap();

        assert!(probe_http(&client, &format!("{base}/ok/models"), None, true).await.ok);
        assert!(probe_http(&client, &format!("{base}/notfound/models"), None, true).await.ok);

        let unauth_ep = probe_http(&client, &format!("{base}/unauth/models"), None, true).await;
        assert!(!unauth_ep.ok);
        assert!(unauth_ep.reason.unwrap().contains("401"));

        // Cloud API probe (check_auth = false) treats 401 as reachable.
        assert!(probe_http(&client, &format!("{base}/unauth/models"), None, false).await.ok);

        let down = probe_http(&client, &format!("{base}/down/models"), None, true).await;
        assert!(!down.ok);
        assert!(down.reason.unwrap().contains("503"));

        // Closed port -> connection refused.
        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed.local_addr().unwrap();
        drop(closed);
        let refused = probe_http(&client, &format!("http://{closed_addr}/models"), None, true).await;
        assert!(!refused.ok);
        assert!(refused.reason.is_some());
    }

    #[test]
    fn evaluate_target_checks_specific_and_default_opencode_endpoints() {
        let agents = vec![
            AgentHealthItem {
                id: "claude".into(),
                label: "Claude Code".into(),
                healthy: true,
                binary_ok: true,
                reachable: true,
                latency_ms: Some(40),
                reason: None,
                endpoints: vec![],
            },
            AgentHealthItem {
                id: "opencode".into(),
                label: "opencode".into(),
                healthy: true,
                binary_ok: true,
                reachable: true,
                latency_ms: Some(15),
                reason: None,
                endpoints: vec![
                    EndpointHealth {
                        id: "local".into(),
                        name: "Local Ollama".into(),
                        base_url: "http://127.0.0.1:11434/v1".into(),
                        models: vec!["gemma4".into()],
                        healthy: false,
                        latency_ms: Some(2),
                        reason: Some("Connection refused".into()),
                    },
                    EndpointHealth {
                        id: "or".into(),
                        name: "OpenRouter".into(),
                        base_url: "https://openrouter.ai/api/v1".into(),
                        models: vec!["qwen".into()],
                        healthy: true,
                        latency_ms: Some(15),
                        reason: None,
                    },
                ],
            },
        ];

        // Explicit unhealthy endpoint
        let t1 = evaluate_target(&agents, "opencode", Some("local/gemma4"), "or/qwen");
        assert!(!t1.healthy);
        assert!(t1.reason.unwrap().contains("Local Ollama"));

        // Explicit healthy endpoint
        let t2 = evaluate_target(&agents, "opencode", Some("or/qwen"), "local/gemma4");
        assert!(t2.healthy);

        // No explicit model -> falls back to default model's endpoint
        let t3 = evaluate_target(&agents, "opencode", None, "local/gemma4");
        assert!(!t3.healthy);
        assert_eq!(t3.model.as_deref(), Some("local/gemma4"));

        // Non-model agent
        let t4 = evaluate_target(&agents, "claude", None, "");
        assert!(t4.healthy);

        // Unknown agent
        let t5 = evaluate_target(&agents, "ghost", None, "");
        assert!(!t5.healthy);
    }
}
