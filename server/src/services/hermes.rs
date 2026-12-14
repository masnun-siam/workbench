//! Hermes Agent integration: isolated `HERMES_HOME`, free-model catalog sync & cross-provider
//! interleaving, supervised local `api_server`, and SSE event translation.

use std::{
    collections::{HashMap, HashSet},
    net::TcpListener,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, RwLock,
    },
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::{
    process::{Child, Command},
    sync::{Mutex, Semaphore},
};
use uuid::Uuid;

use crate::{
    config::mask_api_key,
    error::{AppError, AppResult},
    state::AppState,
};

pub const MIN_CONTEXT_LENGTH: u64 = 64_000;
pub const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
pub const OPENROUTER_FREE_ROUTER: &str = "openrouter/free";

pub const PROVIDER_DEFS: &[(&str, &str)] = &[
    ("openrouter", "OpenRouter"),
    ("google", "Google AI Studio (Gemini)"),
    ("nvidia", "NVIDIA NIM"),
    ("groq", "Groq"),
    ("cerebras", "Cerebras"),
];

/// Toolsets disabled in Hermes front-door so local/code actions go through `run_start`
/// and outward actions remain audited + confirmation-gated in Workbench.
pub const DISABLED_TOOLSETS: &[&str] = &[
    "terminal",
    "file",
    "browser",
    "code_execution",
    "cronjob",
    "delegate",
    "clarify",
];

/// Toolsets explicitly enabled for the `api_server` platform.
pub const API_SERVER_TOOLSETS: &[&str] = &["memory", "skills", "web", "mcp", "session_search"];

pub const ROLLING_WINDOW: usize = 20;
pub const COOLDOWN_FIRST_SECS: i64 = 5 * 60;
pub const COOLDOWN_ESCALATED_SECS: i64 = 15 * 60;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "lowercase")]
pub enum ModelTier {
    Fast,
    #[default]
    Balanced,
    Strong,
}

impl ModelTier {
    pub fn as_str(self) -> &'static str {
        match self {
            ModelTier::Fast => "fast",
            ModelTier::Balanced => "balanced",
            ModelTier::Strong => "strong",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "fast" => Some(ModelTier::Fast),
            "balanced" => Some(ModelTier::Balanced),
            "strong" => Some(ModelTier::Strong),
            _ => None,
        }
    }

    pub fn ttft_timeout_secs(self) -> u64 {
        match self {
            ModelTier::Fast => 10,
            ModelTier::Balanced => 15,
            ModelTier::Strong => 25,
        }
    }

    pub fn fallback_order(self) -> [ModelTier; 3] {
        match self {
            ModelTier::Fast => [ModelTier::Fast, ModelTier::Balanced, ModelTier::Strong],
            ModelTier::Balanced => [ModelTier::Balanced, ModelTier::Fast, ModelTier::Strong],
            ModelTier::Strong => [ModelTier::Strong, ModelTier::Balanced, ModelTier::Fast],
        }
    }
}

/// Maps a `(tier, needs_reasoning)` decision to Hermes's `agent.reasoning_effort`.
pub fn reasoning_effort_for(tier: ModelTier, needs_reasoning: bool) -> &'static str {
    if !needs_reasoning {
        return "none";
    }
    match tier {
        ModelTier::Fast => "none",
        ModelTier::Balanced => "low",
        ModelTier::Strong => "medium",
    }
}

/// Classifies a `(provider, model)` pair into `fast | balanced | strong`.
pub fn classify_tier(provider: &str, model: &str) -> ModelTier {
    let lower = model.to_ascii_lowercase();
    if lower == OPENROUTER_FREE_ROUTER {
        return ModelTier::Balanced;
    }
    match provider {
        "cerebras" | "groq" => {
            if lower.contains("120b") || lower.contains("70b") || lower.contains("235b") {
                ModelTier::Balanced
            } else {
                ModelTier::Fast
            }
        }
        "google" => {
            if lower.contains("flash-lite") || lower.contains("lite") {
                ModelTier::Fast
            } else if lower.contains("pro") {
                ModelTier::Strong
            } else {
                ModelTier::Balanced
            }
        }
        "nvidia" => {
            if lower.contains("235b") || lower.contains("ultra") || lower.contains("405b") {
                ModelTier::Strong
            } else {
                ModelTier::Balanced
            }
        }
        _ => {
            // OpenRouter `:free` and other providers
            if lower.contains("ultra")
                || lower.contains("550b")
                || lower.contains("405b")
                || lower.contains("235b")
                || lower.contains("deepseek")
                || lower.contains("-r1")
                || lower.contains("glm-5")
                || lower.contains("qwen3-coder")
                || lower.contains("120b")
                || lower.contains("super")
            {
                ModelTier::Strong
            } else if (lower.contains("lightning")
                || lower.contains("nano")
                || lower.contains("mini")
                || lower.contains("flash-lite")
                || lower.contains("8b")
                || lower.contains("7b")
                || lower.contains("9b")
                || lower.contains("14b")
                || lower.contains("27b")
                || lower.contains("30b"))
                && !lower.contains("reasoning")
            {
                ModelTier::Fast
            } else {
                ModelTier::Balanced
            }
        }
    }
}

/// Provider speed prior in milliseconds (lower = faster) used before a model has >= 3 real samples.
pub fn provider_speed_prior_ms(provider: &str) -> f64 {
    match provider {
        "cerebras" => 350.0,
        "groq" => 500.0,
        "google" => 900.0,
        "nvidia" => 1800.0,
        "openrouter" => 3200.0,
        _ => 2500.0,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelStatsSummary {
    pub sample_count: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avg_ttft_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avg_tps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub success_rate: Option<f64>,
    pub stall_count: i64,
    pub error_count: i64,
    pub consecutive_failures: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_until: Option<String>,
    pub in_cooldown: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChainEntry {
    /// Workbench provider id (`openrouter`, `google`, `nvidia`, `groq`, `cerebras`).
    pub provider: String,
    /// Hermes `config.yaml` provider id (`openrouter`, `gemini`, `nvidia`, `custom`).
    pub hermes_provider: String,
    pub model: String,
    #[serde(default)]
    pub tier: ModelTier,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<ModelStatsSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderKeyStatus {
    pub provider: String,
    pub label: String,
    pub configured: bool,
    pub source: String,
    pub masked: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HermesStatus {
    pub installed: bool,
    pub bin_path: Option<String>,
    pub configured_bin_override: Option<String>,
    pub version: Option<String>,
    pub running: bool,
    pub port: u16,
    pub last_sync_at: Option<String>,
    pub last_sync_error: Option<String>,
    pub primary: Option<ChainEntry>,
    pub fallbacks: Vec<ChainEntry>,
    pub providers: Vec<ProviderKeyStatus>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HermesMemory {
    pub memory_md: String,
    pub user_md: String,
    pub soul_md: String,
    pub memory_path: String,
    pub user_path: String,
    pub soul_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HermesSkillEntry {
    pub name: String,
    pub category: String,
    pub description: String,
    pub path: String,
}

#[derive(Debug, Default, Clone)]
struct SyncSnapshot {
    last_sync_at: Option<String>,
    last_sync_error: Option<String>,
    chain: Vec<ChainEntry>,
    version: Option<String>,
}

pub struct HermesManager {
    pub port: u16,
    pub api_key: String,
    child: Mutex<Option<Child>>,
    start_lock: Mutex<()>,
    snapshot: RwLock<SyncSnapshot>,
    active_turns: AtomicUsize,
    reload_pending: AtomicBool,
}

impl HermesManager {
    pub fn new() -> Arc<Self> {
        let port = pick_loopback_port(18642);
        let api_key = format!("wb_hermes_{}", Uuid::new_v4().simple());
        Arc::new(Self {
            port,
            api_key,
            child: Mutex::new(None),
            start_lock: Mutex::new(()),
            snapshot: RwLock::new(SyncSnapshot::default()),
            active_turns: AtomicUsize::new(0),
            reload_pending: AtomicBool::new(false),
        })
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn begin_turn(&self) {
        self.active_turns.fetch_add(1, Ordering::SeqCst);
    }

    pub fn end_turn(&self) -> bool {
        let prev = self.active_turns.fetch_sub(1, Ordering::SeqCst);
        prev <= 1 && self.reload_pending.swap(false, Ordering::SeqCst)
    }

    pub fn active_turn_count(&self) -> usize {
        self.active_turns.load(Ordering::SeqCst)
    }

    pub async fn is_child_alive(&self) -> bool {
        let mut guard = self.child.lock().await;
        if let Some(ref mut c) = *guard {
            match c.try_wait() {
                Ok(None) => return true,
                _ => {
                    *guard = None;
                }
            }
        }
        false
    }

    pub async fn stop(&self) {
        let mut guard = self.child.lock().await;
        if let Some(mut c) = guard.take() {
            let _ = c.kill().await;
            let _ = c.wait().await;
        }
    }
}

fn pick_loopback_port(preferred: u16) -> u16 {
    if TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return preferred;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(preferred)
}

pub fn hermes_home(state: &AppState) -> PathBuf {
    state
        .config
        .db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
        .join("hermes")
}

pub fn provider_statuses(state: &AppState) -> Vec<ProviderKeyStatus> {
    PROVIDER_DEFS
        .iter()
        .map(|(id, label)| {
            let (key, source) = state.config.resolve_frontdoor_api_key(id);
            let masked = key.as_deref().map(mask_api_key).unwrap_or_default();
            ProviderKeyStatus {
                provider: (*id).to_string(),
                label: (*label).to_string(),
                configured: key.is_some(),
                source: source.to_string(),
                masked,
            }
        })
        .collect()
}

pub fn has_any_provider_key(state: &AppState) -> bool {
    PROVIDER_DEFS
        .iter()
        .any(|(id, _)| state.config.resolve_frontdoor_api_key(id).0.is_some())
}

// ---------------------------------------------------------------------------
// Free-model discovery, filtering, ranking & cross-provider interleaving
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct OpenRouterModelsResp {
    #[serde(default)]
    data: Vec<OpenRouterModel>,
}

#[derive(Debug, Deserialize)]
struct OpenRouterModel {
    id: String,
    #[serde(default)]
    context_length: Option<u64>,
    #[serde(default)]
    supported_parameters: Vec<String>,
}

fn openrouter_model_rank(id: &str) -> u32 {
    let lower = id.to_ascii_lowercase();
    if lower.contains("nemotron") {
        100
    } else if lower.contains("qwen3") || lower.contains("qwen-3") || lower.contains("qwen2.5") {
        95
    } else if lower.contains("deepseek") {
        90
    } else if lower.contains("llama-3.3") || lower.contains("llama-4") {
        85
    } else if lower.contains("gemini") {
        82
    } else if lower.contains("mistral") || lower.contains("devstral") {
        78
    } else if lower.contains("nous") || lower.contains("hermes") {
        76
    } else if lower.contains("arcee") || lower.contains("glm") || lower.contains("kimi") {
        72
    } else {
        50
    }
}

/// Models known to be retired/unavailable (HTTP 404) that should always be skipped.
fn is_skipped_model(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    lower.contains("gemini-2.0-flash")
}

/// Strictly filters OpenRouter models to `:free`, tool-capable, `>= 64k` context, ranked best-first.
pub fn filter_openrouter_free_models(raw_json: &str, max_models: usize) -> anyhow::Result<Vec<ChainEntry>> {
    let parsed: OpenRouterModelsResp = serde_json::from_str(raw_json)?;
    let mut candidates: Vec<(u32, u64, String)> = parsed
        .data
        .into_iter()
        .filter(|m| m.id.ends_with(":free"))
        .filter(|m| !is_skipped_model(&m.id))
        .filter(|m| m.context_length.unwrap_or(0) >= MIN_CONTEXT_LENGTH)
        .filter(|m| {
            m.supported_parameters
                .iter()
                .any(|p| p == "tools" || p == "tool_choice")
        })
        .map(|m| (openrouter_model_rank(&m.id), m.context_length.unwrap_or(0), m.id))
        .collect();

    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| a.2.cmp(&b.2)));
    candidates.truncate(max_models);

    Ok(candidates
        .into_iter()
        .map(|(_, ctx, id)| {
            let tier = classify_tier("openrouter", &id);
            ChainEntry {
                provider: "openrouter".into(),
                hermes_provider: "openrouter".into(),
                model: id,
                tier,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: Some(ctx),
                stats: None,
            }
        })
        .collect())
}

/// Curated fallback list for OpenRouter if live catalog fetch fails.
fn curated_openrouter_free() -> Vec<ChainEntry> {
    [
        ("nvidia/nemotron-3-super-120b-a12b:free", 262_144),
        ("qwen/qwen3-coder:free", 262_144),
        ("meta-llama/llama-3.3-70b-instruct:free", 131_072),
    ]
    .into_iter()
    .map(|(m, ctx)| ChainEntry {
        provider: "openrouter".into(),
        hermes_provider: "openrouter".into(),
        model: m.into(),
        tier: classify_tier("openrouter", m),
        base_url: Some("https://openrouter.ai/api/v1".into()),
        context_length: Some(ctx),
        stats: None,
    })
    .collect()
}

/// Curated tool-capable free-tier models for non-OpenRouter providers.
pub fn curated_provider_models(provider: &str) -> Vec<ChainEntry> {
    match provider {
        "google" => [
            ("gemini-3.8-flash", 1_048_576),
            ("gemini-3.5-flash-lite", 1_048_576),
            ("gemini-flash-latest", 1_048_576),
        ]
        .into_iter()
        .map(|(m, ctx)| ChainEntry {
            provider: "google".into(),
            hermes_provider: "gemini".into(),
            model: m.into(),
            tier: classify_tier("google", m),
            base_url: None,
            context_length: Some(ctx),
            stats: None,
        })
        .collect(),
        "nvidia" => [
            ("nvidia/llama-3.3-nemotron-super-49b-v1.5", 131_072),
            ("qwen/qwen3-235b-a22b", 131_072),
            ("meta/llama-3.3-70b-instruct", 131_072),
        ]
        .into_iter()
        .map(|(m, ctx)| ChainEntry {
            provider: "nvidia".into(),
            hermes_provider: "nvidia".into(),
            model: m.into(),
            tier: classify_tier("nvidia", m),
            base_url: None,
            context_length: Some(ctx),
            stats: None,
        })
        .collect(),
        "groq" => [
            ("qwen/qwen3.8-27b", 131_072),
            ("openai/gpt-oss-120b", 131_072),
        ]
        .into_iter()
        .map(|(m, ctx)| ChainEntry {
            provider: "groq".into(),
            hermes_provider: "custom".into(),
            model: m.into(),
            tier: classify_tier("groq", m),
            base_url: Some("https://api.groq.com/openai/v1".into()),
            context_length: Some(ctx),
            stats: None,
        })
        .collect(),
        "cerebras" => [
            ("qwen-3.8-27b", 131_072),
            ("gpt-oss-120b", 131_072),
        ]
        .into_iter()
        .map(|(m, ctx)| ChainEntry {
            provider: "cerebras".into(),
            hermes_provider: "custom".into(),
            model: m.into(),
            tier: classify_tier("cerebras", m),
            base_url: Some("https://api.cerebras.ai/v1".into()),
            context_length: Some(ctx),
            stats: None,
        })
        .collect(),
        _ => Vec::new(),
    }
}

/// Interleaves per-provider ranked lists round-robin so a rate limit on Provider A
/// immediately fails over to Provider B, appending `openrouter/free` as the catch-all tail.
pub fn interleave_chains(
    buckets: Vec<Vec<ChainEntry>>,
    include_openrouter_router_tail: bool,
) -> Vec<ChainEntry> {
    let mut out = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let max_len = buckets.iter().map(Vec::len).max().unwrap_or(0);
    for idx in 0..max_len {
        for bucket in &buckets {
            if let Some(entry) = bucket.get(idx) {
                if is_skipped_model(&entry.model) {
                    continue;
                }
                let key = (entry.hermes_provider.clone(), entry.model.clone());
                if seen.insert(key) {
                    out.push(entry.clone());
                }
            }
        }
    }
    if include_openrouter_router_tail {
        let key = ("openrouter".to_string(), OPENROUTER_FREE_ROUTER.to_string());
        if seen.insert(key) {
            out.push(ChainEntry {
                provider: "openrouter".into(),
                hermes_provider: "openrouter".into(),
                model: OPENROUTER_FREE_ROUTER.into(),
                tier: ModelTier::Balanced,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: None,
                stats: None,
            });
        }
    }
    out
}

async fn fetch_openrouter_free_models() -> anyhow::Result<Vec<ChainEntry>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let resp = client.get(OPENROUTER_MODELS_URL).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("OpenRouter models API returned HTTP {}", resp.status());
    }
    let body = resp.text().await?;
    filter_openrouter_free_models(&body, 8)
}

// ---------------------------------------------------------------------------
// Isolated HERMES_HOME config.yaml + .env generation
// ---------------------------------------------------------------------------

pub fn render_config_yaml(
    chain: &[ChainEntry],
    workbench_mcp_url: &str,
    workbench_bearer: Option<&str>,
    api_keys: &HashMap<String, String>,
    reasoning_effort: Option<&str>,
) -> String {
    let mut root = serde_yaml::Mapping::new();

    if let Some(primary) = chain.first() {
        let mut model_map = serde_yaml::Mapping::new();
        model_map.insert("provider".into(), primary.hermes_provider.clone().into());
        model_map.insert("default".into(), primary.model.clone().into());
        if let Some(ref url) = primary.base_url {
            model_map.insert("base_url".into(), url.clone().into());
        }
        if primary.hermes_provider == "custom" {
            if let Some(k) = api_keys.get(&primary.provider) {
                model_map.insert("api_key".into(), k.clone().into());
            }
        }
        root.insert("model".into(), serde_yaml::Value::Mapping(model_map));
    }

    if chain.len() > 1 {
        let mut fallbacks = serde_yaml::Sequence::new();
        for entry in &chain[1..] {
            let mut fb = serde_yaml::Mapping::new();
            fb.insert("provider".into(), entry.hermes_provider.clone().into());
            fb.insert("model".into(), entry.model.clone().into());
            if let Some(ref url) = entry.base_url {
                fb.insert("base_url".into(), url.clone().into());
            }
            if entry.hermes_provider == "custom" {
                if let Some(k) = api_keys.get(&entry.provider) {
                    fb.insert("api_key".into(), k.clone().into());
                }
            }
            fallbacks.push(serde_yaml::Value::Mapping(fb));
        }
        root.insert(
            "fallback_providers".into(),
            serde_yaml::Value::Sequence(fallbacks),
        );
    }

    // Toolset boundaries: disable shell/file/browser, enable memory/skills/web/mcp for api_server.
    let mut agent_map = serde_yaml::Mapping::new();
    let disabled: serde_yaml::Sequence = DISABLED_TOOLSETS
        .iter()
        .map(|s| serde_yaml::Value::String((*s).to_string()))
        .collect();
    agent_map.insert(
        "disabled_toolsets".into(),
        serde_yaml::Value::Sequence(disabled),
    );
    if let Some(effort) = reasoning_effort.filter(|s| !s.trim().is_empty()) {
        agent_map.insert("reasoning_effort".into(), effort.into());
    }
    root.insert("agent".into(), serde_yaml::Value::Mapping(agent_map));

    let mut platform_toolsets = serde_yaml::Mapping::new();
    let enabled: serde_yaml::Sequence = API_SERVER_TOOLSETS
        .iter()
        .map(|s| serde_yaml::Value::String((*s).to_string()))
        .collect();
    platform_toolsets.insert("api_server".into(), serde_yaml::Value::Sequence(enabled));
    root.insert(
        "platform_toolsets".into(),
        serde_yaml::Value::Mapping(platform_toolsets),
    );

    // Context compression: keep multi-turn free-model chats lean and coherent.
    let mut compression = serde_yaml::Mapping::new();
    compression.insert("enabled".into(), serde_yaml::Value::Bool(true));
    compression.insert(
        "threshold".into(),
        serde_yaml::Value::Number(serde_yaml::Number::from(0.50)),
    );
    compression.insert(
        "target_ratio".into(),
        serde_yaml::Value::Number(serde_yaml::Number::from(0.20)),
    );
    compression.insert("protect_last_n".into(), serde_yaml::Value::Number(20.into()));
    root.insert(
        "compression".into(),
        serde_yaml::Value::Mapping(compression),
    );

    // Workbench MCP server (streamable HTTP)
    let mut headers = serde_yaml::Mapping::new();
    headers.insert("X-Workbench-Client".into(), "frontdoor:hermes".into());
    if let Some(tok) = workbench_bearer {
        headers.insert("Authorization".into(), format!("Bearer {tok}").into());
    }
    let mut wb_mcp = serde_yaml::Mapping::new();
    wb_mcp.insert("url".into(), workbench_mcp_url.into());
    wb_mcp.insert("headers".into(), serde_yaml::Value::Mapping(headers));
    wb_mcp.insert("timeout".into(), serde_yaml::Value::Number(180.into()));
    wb_mcp.insert("connect_timeout".into(), serde_yaml::Value::Number(30.into()));

    let mut mcp_servers = serde_yaml::Mapping::new();
    mcp_servers.insert("workbench".into(), serde_yaml::Value::Mapping(wb_mcp));
    root.insert(
        "mcp_servers".into(),
        serde_yaml::Value::Mapping(mcp_servers),
    );

    serde_yaml::to_string(&serde_yaml::Value::Mapping(root)).unwrap_or_default()
}

fn write_secret_file(path: &Path, content: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn collect_api_keys(state: &AppState) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (id, _) in PROVIDER_DEFS {
        if let (Some(k), _) = state.config.resolve_frontdoor_api_key(id) {
            map.insert((*id).to_string(), k);
        }
    }
    map
}

fn write_secret_file_atomic(path: &Path, content: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", Uuid::new_v4().simple()));
    std::fs::write(&tmp, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn workbench_mcp_url(state: &AppState) -> String {
    let host = match state.config.host.as_str() {
        "0.0.0.0" | "::" | "[::]" | "" => "127.0.0.1",
        h => h,
    };
    format!("http://{host}:{}/mcp", state.config.port)
}

fn write_hermes_config_yaml(
    state: &AppState,
    chain: &[ChainEntry],
    reasoning_effort: Option<&str>,
) -> anyhow::Result<()> {
    let dir = hermes_home(state);
    std::fs::create_dir_all(&dir)?;
    let keys = collect_api_keys(state);
    let mcp_url = workbench_mcp_url(state);
    let yaml = render_config_yaml(
        chain,
        &mcp_url,
        state.config.bearer_token.as_deref(),
        &keys,
        reasoning_effort,
    );
    write_secret_file_atomic(&dir.join("config.yaml"), &yaml)?;
    Ok(())
}

fn write_hermes_files(
    state: &AppState,
    chain: &[ChainEntry],
    reasoning_effort: Option<&str>,
) -> anyhow::Result<()> {
    let dir = hermes_home(state);
    std::fs::create_dir_all(&dir)?;

    let keys = collect_api_keys(state);
    let mut env_lines = vec![
        "API_SERVER_ENABLED=true".to_string(),
        "API_SERVER_HOST=127.0.0.1".to_string(),
        format!("API_SERVER_PORT={}", state.hermes.port),
        format!("API_SERVER_KEY={}", state.hermes.api_key),
    ];
    if let Some(k) = keys.get("openrouter") {
        env_lines.push(format!("OPENROUTER_API_KEY={k}"));
    }
    if let Some(k) = keys.get("google") {
        env_lines.push(format!("GEMINI_API_KEY={k}"));
        env_lines.push(format!("GOOGLE_API_KEY={k}"));
    }
    if let Some(k) = keys.get("nvidia") {
        env_lines.push(format!("NVIDIA_API_KEY={k}"));
    }
    if let Some(k) = keys.get("groq") {
        env_lines.push(format!("GROQ_API_KEY={k}"));
    }
    if let Some(k) = keys.get("cerebras") {
        env_lines.push(format!("CEREBRAS_API_KEY={k}"));
    }
    write_secret_file(&dir.join(".env"), &(env_lines.join("\n") + "\n"))?;

    write_hermes_config_yaml(state, chain, reasoning_effort)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Passive telemetry, cooldowns, speed-aware tier ordering & benchmarking
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TelemetrySample {
    ok: bool,
    #[serde(default)]
    stalled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ttft_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tps: Option<f64>,
}

fn is_in_cooldown(cooldown_until: Option<&str>, now: DateTime<Utc>) -> bool {
    cooldown_until
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc) > now)
        .unwrap_or(false)
}

fn compute_ema(values: &[f64]) -> Option<f64> {
    let mut iter = values.iter().copied().filter(|v| v.is_finite() && *v > 0.0);
    let first = iter.next()?;
    let alpha = 0.35;
    let ema = iter.fold(first, |acc, x| alpha * x + (1.0 - alpha) * acc);
    Some(ema)
}

/// Loads all persisted model telemetry rows keyed by `(provider, model)`.
pub async fn load_model_stats(pool: &SqlitePool) -> HashMap<(String, String), ModelStatsSummary> {
    type Row = (
        String,
        String,
        i64,
        Option<f64>,
        Option<f64>,
        i64,
        i64,
        i64,
        i64,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT provider, model, sample_count, ema_ttft_ms, ema_tps, success_count, error_count, \
         stall_count, consecutive_failures, cooldown_until, last_used_at \
         FROM hermes_model_stats",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let now = Utc::now();
    rows.into_iter()
        .map(
            |(
                provider,
                model,
                sample_count,
                ema_ttft_ms,
                ema_tps,
                success_count,
                error_count,
                stall_count,
                consecutive_failures,
                cooldown_until,
                last_used_at,
            )| {
                let total = success_count + error_count + stall_count;
                let success_rate = (total > 0).then(|| success_count as f64 / total as f64);
                let in_cooldown = is_in_cooldown(cooldown_until.as_deref(), now);
                let summary = ModelStatsSummary {
                    sample_count,
                    avg_ttft_ms: ema_ttft_ms,
                    avg_tps: ema_tps,
                    success_rate,
                    stall_count,
                    error_count,
                    consecutive_failures,
                    cooldown_until,
                    in_cooldown,
                    last_used_at,
                };
                ((provider, model), summary)
            },
        )
        .collect()
}

/// Records one real turn or benchmark probe outcome into the rolling 20-sample window.
pub async fn record_model_outcome(
    pool: &SqlitePool,
    provider: &str,
    model: &str,
    ok: bool,
    stalled: bool,
    ttft_ms: Option<f64>,
    tps: Option<f64>,
) {
    let existing: Option<(String, i64)> = sqlx::query_as(
        "SELECT samples_json, consecutive_failures FROM hermes_model_stats WHERE provider = ? AND model = ?",
    )
    .bind(provider)
    .bind(model)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let mut samples: Vec<TelemetrySample> = existing
        .as_ref()
        .and_then(|(raw, _)| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    let prev_consec = existing.map(|(_, c)| c).unwrap_or(0);

    samples.push(TelemetrySample {
        ok,
        stalled,
        ttft_ms: ttft_ms.filter(|v| v.is_finite() && *v > 0.0),
        tps: tps.filter(|v| v.is_finite() && *v > 0.0),
    });
    if samples.len() > ROLLING_WINDOW {
        let drop_n = samples.len() - ROLLING_WINDOW;
        samples.drain(..drop_n);
    }

    let sample_count = samples.len() as i64;
    let success_count = samples.iter().filter(|s| s.ok).count() as i64;
    let stall_count = samples.iter().filter(|s| !s.ok && s.stalled).count() as i64;
    let error_count = samples.iter().filter(|s| !s.ok && !s.stalled).count() as i64;
    let ttfts: Vec<f64> = samples.iter().filter(|s| s.ok).filter_map(|s| s.ttft_ms).collect();
    let tps_vals: Vec<f64> = samples.iter().filter(|s| s.ok).filter_map(|s| s.tps).collect();
    let ema_ttft_ms = compute_ema(&ttfts);
    let ema_tps = compute_ema(&tps_vals);

    let now = Utc::now();
    let (consecutive_failures, cooldown_until) = if ok {
        (0_i64, None)
    } else {
        let next_consec = prev_consec + 1;
        let secs = if next_consec <= 1 {
            COOLDOWN_FIRST_SECS
        } else {
            COOLDOWN_ESCALATED_SECS
        };
        let until = (now + chrono::Duration::seconds(secs)).to_rfc3339();
        (next_consec, Some(until))
    };

    let samples_json = serde_json::to_string(&samples).unwrap_or_else(|_| "[]".into());
    let now_str = now.to_rfc3339();

    let _ = sqlx::query(
        "INSERT INTO hermes_model_stats \
         (provider, model, samples_json, sample_count, ema_ttft_ms, ema_tps, success_count, error_count, \
          stall_count, consecutive_failures, cooldown_until, last_used_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(provider, model) DO UPDATE SET \
           samples_json = excluded.samples_json, \
           sample_count = excluded.sample_count, \
           ema_ttft_ms = excluded.ema_ttft_ms, \
           ema_tps = excluded.ema_tps, \
           success_count = excluded.success_count, \
           error_count = excluded.error_count, \
           stall_count = excluded.stall_count, \
           consecutive_failures = excluded.consecutive_failures, \
           cooldown_until = excluded.cooldown_until, \
           last_used_at = excluded.last_used_at",
    )
    .bind(provider)
    .bind(model)
    .bind(samples_json)
    .bind(sample_count)
    .bind(ema_ttft_ms)
    .bind(ema_tps)
    .bind(success_count)
    .bind(error_count)
    .bind(stall_count)
    .bind(consecutive_failures)
    .bind(cooldown_until)
    .bind(now_str)
    .execute(pool)
    .await;
}

/// Computes a speed/health score for a model (lower = preferred).
pub fn model_speed_score(entry: &ChainEntry, stats: Option<&ModelStatsSummary>) -> f64 {
    let prior = provider_speed_prior_ms(&entry.provider);
    let Some(s) = stats else {
        return prior;
    };
    let effective_ttft = match s.avg_ttft_ms {
        Some(obs) if s.sample_count >= 3 => obs,
        Some(obs) if s.sample_count > 0 => {
            let w = (s.sample_count as f64) / 3.0;
            w * obs + (1.0 - w) * prior
        }
        _ => prior,
    };
    let tps_bonus = s
        .avg_tps
        .map(|t| t.clamp(0.0, 400.0) * 1.5)
        .unwrap_or(0.0);
    let reliability_penalty = s
        .success_rate
        .map(|r| (1.0 - r.clamp(0.0, 1.0)) * 6000.0)
        .unwrap_or(0.0);
    (effective_ttft - tps_bonus + reliability_penalty).max(10.0)
}

fn rank_and_interleave_group(
    entries: Vec<ChainEntry>,
    stats: &HashMap<(String, String), ModelStatsSummary>,
) -> Vec<ChainEntry> {
    let mut by_provider: HashMap<String, Vec<(f64, ChainEntry)>> = HashMap::new();
    for entry in entries {
        let key = (entry.provider.clone(), entry.model.clone());
        let score = model_speed_score(&entry, stats.get(&key));
        by_provider
            .entry(entry.provider.clone())
            .or_default()
            .push((score, entry));
    }
    let mut buckets: Vec<(f64, Vec<ChainEntry>)> = by_provider
        .into_values()
        .map(|mut list| {
            list.sort_by(|a, b| {
                a.0.partial_cmp(&b.0)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.1.model.cmp(&b.1.model))
            });
            let best = list.first().map(|(s, _)| *s).unwrap_or(f64::MAX);
            (best, list.into_iter().map(|(_, e)| e).collect())
        })
        .collect();
    buckets.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let ordered_buckets: Vec<Vec<ChainEntry>> = buckets.into_iter().map(|(_, v)| v).collect();
    interleave_chains(ordered_buckets, false)
}

/// Builds a speed-ranked, provider-interleaved chain for a specific `target_tier`.
/// Healthy models in `target_tier` come first, followed by adjacent tiers, then cooling models,
/// and finally the `openrouter/free` catch-all tail.
pub fn build_turn_chain(
    pool_chain: &[ChainEntry],
    target_tier: ModelTier,
    stats: &HashMap<(String, String), ModelStatsSummary>,
    exclude: &HashSet<(String, String)>,
) -> Vec<ChainEntry> {
    let mut tail: Option<ChainEntry> = None;
    let mut healthy_by_tier: HashMap<ModelTier, Vec<ChainEntry>> = HashMap::new();
    let mut cooling_by_tier: HashMap<ModelTier, Vec<ChainEntry>> = HashMap::new();

    for entry in pool_chain {
        if entry.model == OPENROUTER_FREE_ROUTER {
            tail = Some(entry.clone());
            continue;
        }
        let key = (entry.provider.clone(), entry.model.clone());
        if exclude.contains(&key) {
            continue;
        }
        let in_cd = stats.get(&key).map(|s| s.in_cooldown).unwrap_or(false);
        if in_cd {
            cooling_by_tier.entry(entry.tier).or_default().push(entry.clone());
        } else {
            healthy_by_tier.entry(entry.tier).or_default().push(entry.clone());
        }
    }

    let mut out = Vec::new();
    for tier in target_tier.fallback_order() {
        if let Some(group) = healthy_by_tier.remove(&tier) {
            out.extend(rank_and_interleave_group(group, stats));
        }
    }
    for tier in target_tier.fallback_order() {
        if let Some(group) = cooling_by_tier.remove(&tier) {
            out.extend(rank_and_interleave_group(group, stats));
        }
    }
    if let Some(t) = tail {
        if !exclude.contains(&(t.provider.clone(), t.model.clone())) {
            out.push(t);
        }
    }
    out
}

/// Atomically rewrites `<HERMES_HOME>/config.yaml` for the current turn under `hermes_turn_lock`
/// with the speed-ranked chain for `target_tier` and the turn's `reasoning_effort`.
/// Hermes's mtime-cached config loader picks it up on the next `POST /v1/runs` with zero restart.
pub async fn prepare_turn_config(
    state: &AppState,
    target_tier: ModelTier,
    reasoning_effort: &str,
    exclude: &HashSet<(String, String)>,
) -> AppResult<Vec<ChainEntry>> {
    let pool_chain = state.hermes.snapshot.read().unwrap().chain.clone();
    if pool_chain.is_empty() {
        return Ok(Vec::new());
    }
    let stats = load_model_stats(&state.pool).await;
    let ordered = build_turn_chain(&pool_chain, target_tier, &stats, exclude);
    if !ordered.is_empty() {
        write_hermes_config_yaml(state, &ordered, Some(reasoning_effort))
            .map_err(AppError::Internal)?;
    }
    Ok(ordered)
}

/// Clears all persisted Hermes model telemetry and cooldowns.
pub async fn reset_model_stats(state: &AppState) -> AppResult<HermesStatus> {
    sqlx::query("DELETE FROM hermes_model_stats")
        .execute(&state.pool)
        .await?;
    Ok(status(state).await)
}

async fn probe_single_model(
    client: &reqwest::Client,
    entry: &ChainEntry,
    api_key: &str,
) -> (bool, bool, Option<f64>, Option<f64>) {
    let started = Instant::now();
    if entry.provider == "google" {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
            entry.model, api_key
        );
        let body = json!({
            "contents": [{ "parts": [{ "text": "Reply with OK." }] }],
            "generationConfig": { "maxOutputTokens": 16, "temperature": 0 }
        });
        match client.post(&url).json(&body).send().await {
            Ok(resp) if resp.status().is_success() => {
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                let v: Value = resp.json().await.unwrap_or_default();
                let out_tok = v
                    .pointer("/usageMetadata/candidatesTokenCount")
                    .and_then(Value::as_f64)
                    .unwrap_or(2.0);
                let tps = (elapsed_ms > 0.0).then(|| out_tok / (elapsed_ms / 1000.0));
                (true, false, Some(elapsed_ms), tps)
            }
            Ok(_) => (false, false, None, None),
            Err(e) => (false, e.is_timeout(), None, None),
        }
    } else {
        let base = match entry.provider.as_str() {
            "nvidia" => "https://integrate.api.nvidia.com/v1",
            _ => entry
                .base_url
                .as_deref()
                .unwrap_or("https://openrouter.ai/api/v1"),
        };
        let url = format!("{}/chat/completions", base.trim_end_matches('/'));
        let body = json!({
            "model": entry.model,
            "messages": [{ "role": "user", "content": "Reply with OK." }],
            "max_tokens": 16,
            "temperature": 0,
            "stream": false
        });
        match client
            .post(&url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                let v: Value = resp.json().await.unwrap_or_default();
                let out_tok = v
                    .pointer("/usage/completion_tokens")
                    .and_then(Value::as_f64)
                    .unwrap_or(2.0);
                let tps = (elapsed_ms > 0.0).then(|| out_tok / (elapsed_ms / 1000.0));
                (true, false, Some(elapsed_ms), tps)
            }
            Ok(_) => (false, false, None, None),
            Err(e) => (false, e.is_timeout(), None, None),
        }
    }
}

/// Runs a lightweight parallel direct-HTTP benchmark across synced models (max 4 concurrent,
/// 10s timeout, `max_tokens: 16`) without touching Hermes sessions or memory.
pub async fn benchmark_models(state: &AppState) -> AppResult<HermesStatus> {
    let chain = state.hermes.snapshot.read().unwrap().chain.clone();
    if chain.is_empty() {
        return Ok(status(state).await);
    }
    let keys = collect_api_keys(state);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();

    for entry in chain {
        if entry.model == OPENROUTER_FREE_ROUTER {
            continue;
        }
        let Some(key) = keys.get(&entry.provider).cloned() else {
            continue;
        };
        let client = client.clone();
        let pool = state.pool.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let Ok(_permit) = sem.acquire().await else {
                return;
            };
            let (ok, stalled, ttft_ms, tps) = probe_single_model(&client, &entry, &key).await;
            record_model_outcome(&pool, &entry.provider, &entry.model, ok, stalled, ttft_ms, tps)
                .await;
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    Ok(status(state).await)
}

// ---------------------------------------------------------------------------
// Sync + supervisor lifecycle
// ---------------------------------------------------------------------------

async fn probe_version(bin: &Path) -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(bin)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next().map(str::trim).filter(|s| !s.is_empty());
    if let Some(l) = line {
        return Some(l.to_string());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    err.lines().next().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Refreshes the free-model chain, writes isolated `HERMES_HOME` config, and reloads Hermes when idle.
pub async fn sync_models(state: &AppState) -> AppResult<HermesStatus> {
    let keys = collect_api_keys(state);
    let mut buckets: Vec<Vec<ChainEntry>> = Vec::new();
    let mut sync_err: Option<String> = None;

    // Order provider buckets speed-first (Cerebras -> Groq -> Google -> NVIDIA -> OpenRouter).
    for prov in ["cerebras", "groq", "google", "nvidia"] {
        if keys.contains_key(prov) {
            buckets.push(curated_provider_models(prov));
        }
    }
    if keys.contains_key("openrouter") {
        match fetch_openrouter_free_models().await {
            Ok(list) if !list.is_empty() => buckets.push(list),
            Ok(_) => {
                sync_err = Some("OpenRouter catalog returned 0 matching :free tool-capable >=64k models; using curated fallback".into());
                buckets.push(curated_openrouter_free());
            }
            Err(e) => {
                sync_err = Some(format!("OpenRouter catalog sync failed ({e}); using curated fallback"));
                buckets.push(curated_openrouter_free());
            }
        }
    }

    let chain = interleave_chains(buckets, keys.contains_key("openrouter"));
    let version = if let Some(bin) = state.config.resolve_hermes_bin() {
        probe_version(&bin).await
    } else {
        None
    };

    if !chain.is_empty() {
        let stats = load_model_stats(&state.pool).await;
        let ordered = build_turn_chain(&chain, ModelTier::Balanced, &stats, &HashSet::new());
        write_hermes_files(state, &ordered, Some("none")).map_err(AppError::Internal)?;
    }

    {
        let mut snap = state.hermes.snapshot.write().unwrap();
        snap.last_sync_at = Some(Utc::now().to_rfc3339());
        snap.last_sync_error = sync_err;
        snap.chain = chain.clone();
        if version.is_some() {
            snap.version = version;
        }
    }

    // Reload Hermes cleanly if idle; otherwise defer until the active turn ends.
    if state.hermes.active_turn_count() == 0 {
        state.hermes.stop().await;
        if !chain.is_empty() && state.config.resolve_hermes_bin().is_some() {
            let _ = ensure_running(state).await;
        }
    } else {
        state.hermes.reload_pending.store(true, Ordering::SeqCst);
    }

    Ok(status(state).await)
}

async fn health_ok(base_url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    client
        .get(format!("{base_url}/health"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// Ensures the supervised Hermes `api_server` is up and healthy.
pub async fn ensure_running(state: &AppState) -> AppResult<()> {
    let base = state.hermes.base_url();
    if state.hermes.is_child_alive().await && health_ok(&base).await {
        return Ok(());
    }

    let _guard = state.hermes.start_lock.lock().await;
    if state.hermes.is_child_alive().await && health_ok(&base).await {
        return Ok(());
    }

    let Some(bin) = state.config.resolve_hermes_bin() else {
        return Err(AppError::BadRequest(
            "Hermes is not installed (binary not found on PATH). Install Hermes or switch to Claude.".into(),
        ));
    };
    if !has_any_provider_key(state) {
        return Err(AppError::BadRequest(
            "No free-model provider API key is configured. Add an OpenRouter (or Gemini/NVIDIA/Groq/Cerebras) key in Settings → Front-door (Hermes).".into(),
        ));
    }

    // Make sure config.yaml + .env exist before spawning.
    let chain_empty = state.hermes.snapshot.read().unwrap().chain.is_empty();
    if chain_empty {
        let keys = collect_api_keys(state);
        let mut buckets = Vec::new();
        for prov in ["cerebras", "groq", "google", "nvidia"] {
            if keys.contains_key(prov) {
                buckets.push(curated_provider_models(prov));
            }
        }
        if keys.contains_key("openrouter") {
            match fetch_openrouter_free_models().await {
                Ok(l) if !l.is_empty() => buckets.push(l),
                _ => buckets.push(curated_openrouter_free()),
            }
        }
        let chain = interleave_chains(buckets, keys.contains_key("openrouter"));
        let stats = load_model_stats(&state.pool).await;
        let ordered = build_turn_chain(&chain, ModelTier::Balanced, &stats, &HashSet::new());
        write_hermes_files(state, &ordered, Some("none")).map_err(AppError::Internal)?;
        let mut snap = state.hermes.snapshot.write().unwrap();
        snap.chain = chain;
        snap.last_sync_at = Some(Utc::now().to_rfc3339());
    } else {
        let chain = state.hermes.snapshot.read().unwrap().chain.clone();
        let stats = load_model_stats(&state.pool).await;
        let ordered = build_turn_chain(&chain, ModelTier::Balanced, &stats, &HashSet::new());
        write_hermes_files(state, &ordered, Some("none")).map_err(AppError::Internal)?;
    }

    state.hermes.stop().await;

    let home = hermes_home(state);
    let log_path = home.join("api_server.log");
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .ok();
    let stdout_cfg = log_file
        .as_ref()
        .and_then(|f| f.try_clone().ok())
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null);
    let stderr_cfg = log_file.map(Stdio::from).unwrap_or_else(Stdio::null);

    let child = Command::new(&bin)
        .args(["gateway", "run", "--replace"])
        .env("HERMES_HOME", &home)
        .env("API_SERVER_ENABLED", "true")
        .env("API_SERVER_HOST", "127.0.0.1")
        .env("API_SERVER_PORT", state.hermes.port.to_string())
        .env("API_SERVER_KEY", &state.hermes.api_key)
        .stdin(Stdio::null())
        .stdout(stdout_cfg)
        .stderr(stderr_cfg)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("failed to start hermes api_server: {e}")))?;

    *state.hermes.child.lock().await = Some(child);

    // Wait up to 20s for /health
    for _ in 0..40 {
        if health_ok(&base).await {
            tracing::info!(port = state.hermes.port, "Hermes api_server ready");
            return Ok(());
        }
        if !state.hermes.is_child_alive().await {
            let tail = std::fs::read_to_string(&log_path)
                .ok()
                .map(|s| s.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            return Err(AppError::Internal(anyhow::anyhow!(
                "Hermes api_server exited before becoming healthy. Log tail:\n{tail}"
            )));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    Err(AppError::Internal(anyhow::anyhow!(
        "Timed out waiting for Hermes api_server on port {}",
        state.hermes.port
    )))
}

/// Background task: sync free models on startup (if configured) and every 6 hours.
pub fn spawn_sync_loop(state: AppState) {
    tokio::spawn(async move {
        loop {
            if state.config.resolve_hermes_bin().is_some() && has_any_provider_key(&state) {
                if let Err(e) = sync_models(&state).await {
                    tracing::warn!(error = %e, "Hermes periodic free-model sync failed");
                }
            }
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
        }
    });
}

pub async fn status(state: &AppState) -> HermesStatus {
    let bin = state.config.resolve_hermes_bin();
    let installed = bin.is_some();
    let running = state.hermes.is_child_alive().await && health_ok(&state.hermes.base_url()).await;
    let configured_bin_override = state.config.read_file_config().hermes_bin;

    let mut snap = state.hermes.snapshot.read().unwrap().clone();
    if snap.version.is_none() {
        if let Some(ref b) = bin {
            if let Some(v) = probe_version(b).await {
                state.hermes.snapshot.write().unwrap().version = Some(v.clone());
                snap.version = Some(v);
            }
        }
    }

    let stats = load_model_stats(&state.pool).await;
    let ranked: Vec<ChainEntry> = build_turn_chain(&snap.chain, ModelTier::Balanced, &stats, &HashSet::new())
        .into_iter()
        .map(|mut entry| {
            entry.stats = stats.get(&(entry.provider.clone(), entry.model.clone())).cloned();
            entry
        })
        .collect();

    let primary = ranked.first().cloned();
    let fallbacks = if ranked.len() > 1 {
        ranked[1..].to_vec()
    } else {
        Vec::new()
    };

    HermesStatus {
        installed,
        bin_path: bin.map(|p| p.to_string_lossy().to_string()),
        configured_bin_override,
        version: snap.version,
        running,
        port: state.hermes.port,
        last_sync_at: snap.last_sync_at,
        last_sync_error: snap.last_sync_error,
        primary,
        fallbacks,
        providers: provider_statuses(state),
    }
}

// ---------------------------------------------------------------------------
// Persistent memory view / clear
// ---------------------------------------------------------------------------

fn resolve_memory_paths(home: &Path) -> (PathBuf, PathBuf) {
    let mem_dir = home.join("memories");
    let m1 = mem_dir.join("MEMORY.md");
    let u1 = mem_dir.join("USER.md");
    let m2 = home.join("MEMORY.md");
    let u2 = home.join("USER.md");
    let mem = if m1.exists() || !m2.exists() { m1 } else { m2 };
    let usr = if u1.exists() || !u2.exists() { u1 } else { u2 };
    (mem, usr)
}

pub fn read_memory(state: &AppState) -> HermesMemory {
    let home = hermes_home(state);
    let (mem_path, user_path) = resolve_memory_paths(&home);
    let soul_path = home.join("SOUL.md");
    HermesMemory {
        memory_md: std::fs::read_to_string(&mem_path).unwrap_or_default(),
        user_md: std::fs::read_to_string(&user_path).unwrap_or_default(),
        soul_md: std::fs::read_to_string(&soul_path).unwrap_or_default(),
        memory_path: mem_path.to_string_lossy().to_string(),
        user_path: user_path.to_string_lossy().to_string(),
        soul_path: soul_path.to_string_lossy().to_string(),
    }
}

pub fn write_memory(
    state: &AppState,
    memory_md: Option<&str>,
    user_md: Option<&str>,
    soul_md: Option<&str>,
) -> AppResult<HermesMemory> {
    let home = hermes_home(state);
    let (mem_path, user_path) = resolve_memory_paths(&home);
    let soul_path = home.join("SOUL.md");
    if let Some(m) = memory_md {
        write_secret_file(&mem_path, m).map_err(AppError::Internal)?;
    }
    if let Some(u) = user_md {
        write_secret_file(&user_path, u).map_err(AppError::Internal)?;
    }
    if let Some(s) = soul_md {
        write_secret_file(&soul_path, s).map_err(AppError::Internal)?;
    }
    Ok(read_memory(state))
}

pub fn list_skills(state: &AppState) -> Vec<HermesSkillEntry> {
    let skills_root = hermes_home(state).join("skills");
    let mut out = Vec::new();
    collect_skills_recursive(&skills_root, &skills_root, &mut out);
    out.sort_by(|a, b| a.category.cmp(&b.category).then_with(|| a.name.cmp(&b.name)));
    out
}

fn collect_skills_recursive(root: &Path, dir: &Path, out: &mut Vec<HermesSkillEntry>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let skill_file = path.join("SKILL.md");
            if skill_file.is_file() {
                if let Some(item) = parse_skill_md(root, &skill_file) {
                    out.push(item);
                }
            } else {
                collect_skills_recursive(root, &path, out);
            }
        }
    }
}

fn parse_skill_md(root: &Path, file: &Path) -> Option<HermesSkillEntry> {
    let raw = std::fs::read_to_string(file).ok()?;
    let rel = file.strip_prefix(root).ok()?;
    let comps: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    let fallback_name = comps
        .iter()
        .rev()
        .nth(1)
        .cloned()
        .unwrap_or_else(|| "skill".to_string());
    let category = if comps.len() >= 3 {
        comps[0].clone()
    } else {
        "general".to_string()
    };

    let mut name = fallback_name;
    let mut description = String::new();
    if let Some(rest) = raw.strip_prefix("---") {
        if let Some((fm, _)) = rest.split_once("\n---") {
            for line in fm.lines() {
                let line = line.trim();
                if let Some(v) = line.strip_prefix("name:") {
                    let v = v.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        name = v.to_string();
                    }
                } else if let Some(v) = line.strip_prefix("description:") {
                    let v = v.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        description = v.to_string();
                    }
                }
            }
        }
    }
    Some(HermesSkillEntry {
        name,
        category,
        description,
        path: file.to_string_lossy().to_string(),
    })
}

pub fn clear_memory(state: &AppState) -> AppResult<HermesMemory> {
    let home = hermes_home(state);
    for p in [
        home.join("memories/MEMORY.md"),
        home.join("memories/USER.md"),
        home.join("MEMORY.md"),
        home.join("USER.md"),
    ] {
        if p.exists() {
            let _ = std::fs::remove_file(&p);
        }
    }
    Ok(read_memory(state))
}

// ---------------------------------------------------------------------------
// SSE event translation for Hermes `/v1/runs/{id}/events`
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
pub enum TranslatedEvent {
    Delta(String),
    ToolStarted { tool: String, preview: Option<String> },
    ToolCompleted { tool: String, is_error: bool, duration: Option<f64> },
    Completed { output: String, model: Option<String>, output_tokens: Option<u64> },
    Failed(String),
    Cancelled,
    Ignore,
}

pub fn parse_hermes_sse_data(data: &str) -> TranslatedEvent {
    let trimmed = data.trim();
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return TranslatedEvent::Ignore;
    }
    let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
        return TranslatedEvent::Ignore;
    };
    let ev = v.get("event").and_then(Value::as_str).unwrap_or("");
    match ev {
        "message.delta" => match v.get("delta").and_then(Value::as_str) {
            Some(d) if !d.is_empty() => TranslatedEvent::Delta(d.to_string()),
            _ => TranslatedEvent::Ignore,
        },
        "tool.started" => TranslatedEvent::ToolStarted {
            tool: v.get("tool").and_then(Value::as_str).unwrap_or("tool").to_string(),
            preview: v.get("preview").and_then(Value::as_str).map(str::to_string),
        },
        "tool.completed" => TranslatedEvent::ToolCompleted {
            tool: v.get("tool").and_then(Value::as_str).unwrap_or("tool").to_string(),
            is_error: v.get("error").and_then(Value::as_bool).unwrap_or(false),
            duration: v.get("duration").and_then(Value::as_f64),
        },
        "run.completed" => TranslatedEvent::Completed {
            output: v.get("output").and_then(Value::as_str).unwrap_or("").to_string(),
            model: v.get("model").and_then(Value::as_str).map(str::to_string),
            output_tokens: v
                .pointer("/usage/output_tokens")
                .and_then(Value::as_u64),
        },
        "run.failed" => TranslatedEvent::Failed(
            v.get("error")
                .and_then(Value::as_str)
                .unwrap_or("Hermes agent run failed")
                .to_string(),
        ),
        "run.cancelled" => TranslatedEvent::Cancelled,
        _ => TranslatedEvent::Ignore,
    }
}

/// Fetches the model reported by Hermes for a completed run, falling back to `dispatched_primary`
/// (the primary model written to `config.yaml` for this turn) or the snapshot head.
pub async fn fetch_run_model(
    state: &AppState,
    hermes_run_id: &str,
    dispatched_primary: Option<&ChainEntry>,
) -> (Option<String>, Option<String>) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .ok();
    if let Some(c) = client {
        let url = format!("{}/v1/runs/{hermes_run_id}", state.hermes.base_url());
        if let Ok(resp) = c
            .get(&url)
            .bearer_auth(&state.hermes.api_key)
            .send()
            .await
        {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(m) = v.get("model").and_then(Value::as_str).filter(|s| !s.is_empty() && *s != "hermes-agent") {
                    let prov = state
                        .hermes
                        .snapshot
                        .read()
                        .unwrap()
                        .chain
                        .iter()
                        .find(|e| e.model == m)
                        .map(|e| e.provider.clone());
                    return (Some(m.to_string()), prov);
                }
            }
        }
    }
    if let Some(p) = dispatched_primary {
        return (Some(p.model.clone()), Some(p.provider.clone()));
    }
    let primary = state.hermes.snapshot.read().unwrap().chain.first().cloned();
    match primary {
        Some(p) => (Some(p.model), Some(p.provider)),
        None => (None, None),
    }
}

pub fn build_run_payload(
    prompt: &str,
    instructions: &str,
    session_id: &str,
    history: &[Value],
) -> Value {
    json!({
        "input": prompt,
        "instructions": instructions,
        "session_id": session_id,
        "conversation_history": history,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_openrouter_rejects_paid_short_context_and_no_tools() {
        let sample = json!({
            "data": [
                { "id": "openai/gpt-4o", "context_length": 128000, "supported_parameters": ["tools"] },
                { "id": "small/model:free", "context_length": 32000, "supported_parameters": ["tools"] },
                { "id": "notools/model:free", "context_length": 131072, "supported_parameters": ["temperature"] },
                { "id": "qwen/qwen3-coder:free", "context_length": 262144, "supported_parameters": ["tools", "temperature"] },
                { "id": "nvidia/nemotron-ultra:free", "context_length": 131072, "supported_parameters": ["tool_choice"] }
            ]
        })
        .to_string();

        let res = filter_openrouter_free_models(&sample, 8).unwrap();
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].model, "nvidia/nemotron-ultra:free");
        assert_eq!(res[1].model, "qwen/qwen3-coder:free");
    }

    fn entry(provider: &str, hermes_provider: &str, model: &str) -> ChainEntry {
        ChainEntry {
            provider: provider.into(),
            hermes_provider: hermes_provider.into(),
            model: model.into(),
            tier: classify_tier(provider, model),
            base_url: None,
            context_length: Some(131072),
            stats: None,
        }
    }

    #[test]
    fn interleave_spreads_across_providers_and_appends_free_router_tail() {
        let or = vec![
            entry("openrouter", "openrouter", "a:free"),
            entry("openrouter", "openrouter", "b:free"),
        ];
        let g = vec![entry("google", "gemini", "gemini-2.5-flash")];
        let nv = vec![entry("nvidia", "nvidia", "nemotron")];

        let chain = interleave_chains(vec![or, g, nv], true);
        let models: Vec<&str> = chain.iter().map(|e| e.model.as_str()).collect();
        assert_eq!(models, vec!["a:free", "gemini-2.5-flash", "nemotron", "b:free", "openrouter/free"]);
    }

    #[test]
    fn render_config_yaml_sets_boundaries_and_mcp_headers() {
        let chain = vec![
            ChainEntry {
                provider: "openrouter".into(),
                hermes_provider: "openrouter".into(),
                model: "nvidia/nemotron:free".into(),
                tier: ModelTier::Strong,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: Some(131072),
                stats: None,
            },
            ChainEntry {
                provider: "groq".into(),
                hermes_provider: "custom".into(),
                model: "llama-3.3-70b-versatile".into(),
                tier: ModelTier::Balanced,
                base_url: Some("https://api.groq.com/openai/v1".into()),
                context_length: Some(131072),
                stats: None,
            },
        ];
        let mut keys = HashMap::new();
        keys.insert("groq".into(), "gsk_test".into());
        let yaml = render_config_yaml(&chain, "http://127.0.0.1:4173/mcp", Some("wb_tok"), &keys, Some("none"));
        assert!(yaml.contains("provider: openrouter"));
        assert!(yaml.contains("default: nvidia/nemotron:free"));
        assert!(yaml.contains("fallback_providers:"));
        assert!(yaml.contains("api_key: gsk_test"));
        assert!(yaml.contains("disabled_toolsets:"));
        assert!(yaml.contains("reasoning_effort: none"));
        assert!(yaml.contains("- terminal"));
        assert!(yaml.contains("- file"));
        assert!(yaml.contains("- session_search"));
        assert!(yaml.contains("compression:"));
        assert!(yaml.contains("protect_last_n: 20"));
        assert!(yaml.contains("X-Workbench-Client: frontdoor:hermes"));
        assert!(yaml.contains("Authorization: Bearer wb_tok"));
    }

    #[test]
    fn translates_hermes_sse_events() {
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"message.delta","delta":"hello "}"#),
            TranslatedEvent::Delta("hello ".into())
        );
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"tool.started","tool":"prs_list","preview":"{}"}"#),
            TranslatedEvent::ToolStarted { tool: "prs_list".into(), preview: Some("{}".into()) }
        );
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"tool.completed","tool":"prs_list","duration":0.2,"error":false}"#),
            TranslatedEvent::ToolCompleted { tool: "prs_list".into(), is_error: false, duration: Some(0.2) }
        );
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"run.completed","output":"done","usage":{"output_tokens":42}}"#),
            TranslatedEvent::Completed { output: "done".into(), model: None, output_tokens: Some(42) }
        );
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"run.failed","error":"boom"}"#),
            TranslatedEvent::Failed("boom".into())
        );
        assert_eq!(
            parse_hermes_sse_data(r#"{"event":"run.cancelled"}"#),
            TranslatedEvent::Cancelled
        );
    }

    #[test]
    fn skips_retired_gemini_2_0_flash() {
        let google = curated_provider_models("google");
        assert!(google.iter().all(|e| !e.model.contains("gemini-2.0-flash")));
        assert!(google.iter().any(|e| e.model == "gemini-3.8-flash"));

        let groq = curated_provider_models("groq");
        assert!(groq.iter().any(|e| e.model == "qwen/qwen3.8-27b"));
        assert!(groq.iter().any(|e| e.model == "openai/gpt-oss-120b"));

        let cerebras = curated_provider_models("cerebras");
        assert!(cerebras.iter().any(|e| e.model == "qwen-3.8-27b"));
        assert!(cerebras.iter().any(|e| e.model == "gpt-oss-120b"));

        let sample = json!({
            "data": [
                { "id": "google/gemini-2.0-flash-exp:free", "context_length": 1048576, "supported_parameters": ["tools"] },
                { "id": "qwen/qwen3-coder:free", "context_length": 262144, "supported_parameters": ["tools"] }
            ]
        })
        .to_string();
        let filtered = filter_openrouter_free_models(&sample, 8).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].model, "qwen/qwen3-coder:free");

        let chain = interleave_chains(
            vec![vec![
                entry("google", "gemini", "gemini-2.0-flash"),
                entry("google", "gemini", "gemini-3.8-flash"),
            ]],
            false,
        );
        assert_eq!(chain.len(), 1);
        assert_eq!(chain[0].model, "gemini-3.8-flash");
    }

    #[test]
    fn classifies_tiers_and_reasoning_effort() {
        assert_eq!(classify_tier("cerebras", "qwen-3.8-27b"), ModelTier::Fast);
        assert_eq!(classify_tier("cerebras", "gpt-oss-120b"), ModelTier::Balanced);
        assert_eq!(classify_tier("groq", "qwen/qwen3.8-27b"), ModelTier::Fast);
        assert_eq!(classify_tier("groq", "openai/gpt-oss-120b"), ModelTier::Balanced);
        assert_eq!(classify_tier("google", "gemini-3.5-flash-lite"), ModelTier::Fast);
        assert_eq!(classify_tier("google", "gemini-3.8-flash"), ModelTier::Balanced);
        assert_eq!(classify_tier("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free"), ModelTier::Strong);
        assert_eq!(classify_tier("openrouter", "nvidia/nemotron-3.5-lightning:free"), ModelTier::Fast);

        assert_eq!(reasoning_effort_for(ModelTier::Fast, true), "none");
        assert_eq!(reasoning_effort_for(ModelTier::Balanced, false), "none");
        assert_eq!(reasoning_effort_for(ModelTier::Balanced, true), "low");
        assert_eq!(reasoning_effort_for(ModelTier::Strong, false), "none");
        assert_eq!(reasoning_effort_for(ModelTier::Strong, true), "medium");
    }

    #[test]
    fn turn_chain_respects_tier_speed_priors_and_cooldowns() {
        let pool = vec![
            entry("openrouter", "openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free"),
            entry("google", "gemini", "gemini-3.8-flash"),
            entry("groq", "custom", "openai/gpt-oss-120b"),
            entry("cerebras", "custom", "gpt-oss-120b"),
            entry("cerebras", "custom", "qwen-3.8-27b"),
            entry("openrouter", "openrouter", OPENROUTER_FREE_ROUTER),
        ];

        // With no stats, Balanced picks Cerebras gpt-oss-120b first (fastest prior) and keeps openrouter/free last.
        let balanced = build_turn_chain(&pool, ModelTier::Balanced, &HashMap::new(), &HashSet::new());
        assert_eq!(balanced[0].provider, "cerebras");
        assert_eq!(balanced[0].model, "gpt-oss-120b");
        assert_eq!(balanced.last().unwrap().model, OPENROUTER_FREE_ROUTER);

        // Fast picks Cerebras qwen-3.8-27b first.
        let fast = build_turn_chain(&pool, ModelTier::Fast, &HashMap::new(), &HashSet::new());
        assert_eq!(fast[0].model, "qwen-3.8-27b");

        // Strong picks OpenRouter nemotron-3-ultra first, then falls back to Balanced Cerebras.
        let strong = build_turn_chain(&pool, ModelTier::Strong, &HashMap::new(), &HashSet::new());
        assert_eq!(strong[0].model, "nvidia/nemotron-3-ultra-550b-a55b:free");
        assert_eq!(strong[1].provider, "cerebras");

        // Cooldown demotes Cerebras gpt-oss-120b behind Groq gpt-oss-120b.
        let mut stats = HashMap::new();
        stats.insert(
            ("cerebras".into(), "gpt-oss-120b".into()),
            ModelStatsSummary {
                sample_count: 1,
                avg_ttft_ms: None,
                avg_tps: None,
                success_rate: Some(0.0),
                stall_count: 1,
                error_count: 0,
                consecutive_failures: 1,
                cooldown_until: Some((Utc::now() + chrono::Duration::minutes(5)).to_rfc3339()),
                in_cooldown: true,
                last_used_at: None,
            },
        );
        let cooled = build_turn_chain(&pool, ModelTier::Balanced, &stats, &HashSet::new());
        assert_eq!(cooled[0].provider, "groq");
        assert_eq!(cooled[0].model, "openai/gpt-oss-120b");
    }
}
