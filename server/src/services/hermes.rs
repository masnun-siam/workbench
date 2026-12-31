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
pub const TOKENHARBOR_BASE_URL: &str = "https://tokenharbor.ai/v1";
pub const TOKENHARBOR_MODELS_URL: &str = "https://tokenharbor.ai/v1/models";
pub const TOKENHARBOR_FREE_TIER_URL: &str = "https://tokenharbor.ai/api/cli/free-tier";
/// How long a fetched Token Harbor allowance snapshot is trusted.
pub const TOKENHARBOR_ALLOWANCE_TTL_SECS: u64 = 60;
/// Provider-group cooldown when a quota error gives neither `Retry-After` nor a known reset time.
pub const TOKENHARBOR_DEFAULT_COOLDOWN_SECS: i64 = 15 * 60;

/// Price ceiling (USD per 1M tokens) for every paid OpenRouter / Pass-covered Token Harbor model.
pub const MAX_INPUT_USD_PER_1M: f64 = 1.0;
pub const MAX_OUTPUT_USD_PER_1M: f64 = 4.0;
/// Output-token cap applied to every turn whose chain can reach a paid or Token Harbor model.
pub const PAID_MAX_OUTPUT_TOKENS: u64 = 4096;

pub const PROVIDER_DEFS: &[(&str, &str)] = &[
    ("openrouter", "OpenRouter"),
    ("google", "Google AI Studio (Gemini)"),
    ("nvidia", "NVIDIA NIM"),
    ("groq", "Groq"),
    ("cerebras", "Cerebras"),
    ("tokenharbor", "Token Harbor"),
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
        "tokenharbor" => classify_tokenharbor_tier(&lower),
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

/// Tier for Token Harbor bare slugs (`claude-haiku-5.5`, `deepseek-v4-pro`, `qwen3.7-flash`, `x:free`).
fn classify_tokenharbor_tier(lower: &str) -> ModelTier {
    let name = lower.trim_end_matches(":free");
    let is_mini = name.contains("-mini") || name.starts_with("mini") || name.ends_with("mini");
    if name.contains("lite")
        || name.contains("nano")
        || name.contains("lightning")
        || is_mini
        || name.contains("-8b")
        || name.contains("-7b")
        || name.contains("-9b")
    {
        ModelTier::Fast
    } else if name.contains("-pro")
        || name.contains("-max")
        || name.contains("sonnet")
        || name.contains("opus")
        || name.contains("ultra")
        || name.contains("405b")
        || name.contains("235b")
        || name.contains("-r1")
    {
        ModelTier::Strong
    } else {
        ModelTier::Balanced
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
    #[serde(default)]
    pub is_paid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_in_per_m: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_out_per_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<ModelStatsSummary>,
    /// True for Token Harbor Pass-covered models (billed against the plan allowance, never the wallet).
    #[serde(default)]
    pub covered: bool,
}

pub const DEFAULT_MONTHLY_BUDGET_USD: f64 = 5.0;
pub const DEFAULT_DAILY_BUDGET_USD: f64 = 0.50;

/// Default paid OpenRouter lineup for `balanced` turns (ordered best-first):
/// `(model_id, context_length, input_usd_per_1m, output_usd_per_1m)`.
pub const DEFAULT_PAID_BALANCED: &[(&str, u64, f64, f64)] = &[
    ("anthropic/claude-haiku-5.5", 1_000_000, 0.10, 0.50),
    ("deepseek/deepseek-v4.1-flash", 1_048_576, 0.05, 0.48),
    ("qwen/qwen3.8-flash", 1_000_000, 0.15, 0.47),
];

/// Default paid OpenRouter lineup for `strong` turns (ordered best-first):
/// `(model_id, context_length, input_usd_per_1m, output_usd_per_1m)`.
pub const DEFAULT_PAID_STRONG: &[(&str, u64, f64, f64)] = &[
    ("openai/gpt-5-mini", 400_000, 0.25, 2.00),
    ("deepseek/deepseek-v4-pro", 1_048_576, 0.813, 1.553),
];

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
    /// Workbench tools the running process loaded over MCP; null when idle or not connected.
    pub mcp_tools: Option<usize>,
    /// Why Hermes has no Workbench tools, from the last turn that needed them.
    pub mcp_error: Option<String>,
    pub port: u16,
    pub last_sync_at: Option<String>,
    pub last_sync_error: Option<String>,
    pub primary: Option<ChainEntry>,
    pub fallbacks: Vec<ChainEntry>,
    pub providers: Vec<ProviderKeyStatus>,
    pub paid_enabled: bool,
    pub monthly_spend_usd: f64,
    pub monthly_budget_usd: f64,
    pub daily_spend_usd: f64,
    pub daily_budget_usd: f64,
    pub tokenharbor: TokenHarborStatus,
    pub tokenharbor_enabled: bool,
    pub allow_gemini_pro: bool,
    pub custom: CustomEndpointStatus,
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
    /// Cached Token Harbor allowance + per-group (free / Pass) cooldown state.
    pub th: RwLock<TokenHarborRuntime>,
    active_turns: AtomicUsize,
    reload_pending: AtomicBool,
    /// Workbench tools the running Hermes process loaded over MCP; `None` until it lists them.
    mcp_tools: RwLock<Option<usize>>,
    /// Why the running Hermes process has no Workbench tools (set by [`ensure_tools`]).
    mcp_error: RwLock<Option<String>>,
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
            th: RwLock::new(TokenHarborRuntime::default()),
            active_turns: AtomicUsize::new(0),
            reload_pending: AtomicBool::new(false),
            mcp_tools: RwLock::new(None),
            mcp_error: RwLock::new(None),
        })
    }

    /// Called by the MCP server when Hermes lists its tools: the proof that it is connected.
    pub fn note_mcp_listing(&self, count: usize) {
        *self.mcp_tools.write().unwrap() = Some(count);
        *self.mcp_error.write().unwrap() = None;
    }

    /// Workbench tools loaded by the running Hermes process, if it connected to `/mcp`.
    pub fn mcp_tools(&self) -> Option<usize> {
        *self.mcp_tools.read().unwrap()
    }

    pub fn mcp_error(&self) -> Option<String> {
        self.mcp_error.read().unwrap().clone()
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
        || custom_entry(state).is_some()
}

/// Normalises a custom endpoint base URL: trims, drops trailing slashes, appends `/v1` when
/// the path does not already end in `/v1`. Returns `None` for non-http(s) input.
pub fn normalize_custom_base_url(raw: &str) -> Option<String> {
    let u = raw.trim().trim_end_matches('/').to_string();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return None;
    }
    Some(if u.ends_with("/v1") { u } else { format!("{u}/v1") })
}

/// The single chain entry of an enabled, complete custom endpoint; `None` when disabled or
/// incomplete (no base URL / no model). Keyless local endpoints are fine.
pub fn custom_entry(state: &AppState) -> Option<ChainEntry> {
    let cfg = state.config.frontdoor_custom_config();
    if cfg.enabled != Some(true) {
        return None;
    }
    let base_url = normalize_custom_base_url(cfg.base_url.as_deref().unwrap_or(""))?;
    let model = cfg.model.as_deref().map(str::trim).filter(|s| !s.is_empty())?.to_string();
    Some(ChainEntry {
        provider: "custom".into(),
        hermes_provider: "custom".into(),
        model,
        tier: ModelTier::Balanced,
        is_paid: false,
        price_in_per_m: None,
        price_out_per_m: None,
        base_url: Some(base_url),
        context_length: None,
        stats: None,
        covered: false,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct CustomEndpointStatus {
    pub enabled: bool,
    pub active: bool,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub key_configured: bool,
    /// Set when enabled but incomplete (missing base URL or model): the free chain still runs.
    pub warning: Option<String>,
}

pub fn custom_status(state: &AppState) -> CustomEndpointStatus {
    let cfg = state.config.frontdoor_custom_config();
    let enabled = cfg.enabled == Some(true);
    let base_url = cfg.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let model = cfg.model.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let warning = if enabled && (base_url.is_none() || model.is_none()) {
        Some("Custom endpoint is enabled but incomplete (base URL and model are required); using the free-model chain".to_string())
    } else {
        None
    };
    CustomEndpointStatus {
        active: custom_entry(state).is_some(),
        enabled,
        base_url,
        model,
        key_configured: state.config.resolve_frontdoor_api_key("custom").0.is_some(),
        warning,
    }
}

/// Fetches model ids from a custom endpoint's `GET {base_url}/models` (server-side, key never
/// leaves the daemon). Uses the saved config when `base_url` is not given.
pub async fn fetch_custom_models(state: &AppState, base_url: Option<&str>) -> AppResult<Vec<String>> {
    let raw = base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| state.config.frontdoor_custom_config().base_url.clone());
    let Some(raw) = raw else {
        return Err(AppError::BadRequest("No custom endpoint base URL configured".into()));
    };
    let base = normalize_custom_base_url(&raw)
        .ok_or_else(|| AppError::BadRequest("base_url must start with http:// or https://".to_string()))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;
    let mut req = client.get(format!("{base}/models"));
    if let (Some(key), _) = state.config.resolve_frontdoor_api_key("custom") {
        req = req.bearer_auth(key);
    }
    let resp = req.send().await.map_err(|e| AppError::BadRequest(format!("Could not reach {base}/models: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::BadRequest(format!("{base}/models returned HTTP {}", resp.status())));
    }
    let v: Value = resp.json().await.map_err(|e| AppError::BadRequest(format!("Invalid JSON from {base}/models: {e}")))?;
    let mut ids: Vec<String> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)).collect())
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    Ok(ids)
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
struct OpenRouterPricing {
    #[serde(default)]
    prompt: Option<String>,
    #[serde(default)]
    completion: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenRouterModel {
    id: String,
    #[serde(default)]
    context_length: Option<u64>,
    #[serde(default)]
    supported_parameters: Vec<String>,
    #[serde(default)]
    pricing: Option<OpenRouterPricing>,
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
                is_paid: false,
                price_in_per_m: None,
                price_out_per_m: None,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: Some(ctx),
                stats: None,
                covered: false,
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
        is_paid: false,
        price_in_per_m: None,
        price_out_per_m: None,
        base_url: Some("https://openrouter.ai/api/v1".into()),
        context_length: Some(ctx),
        stats: None,
        covered: false,
    })
    .collect()
}

/// Builds the paid OpenRouter `balanced` and `strong` `ChainEntry` items using `config.toml`
/// overrides (if non-empty) or the curated budget defaults, enriched with live pricing when known.
pub fn paid_openrouter_models(
    cfg: &crate::config::FrontdoorPaidConfig,
    live_prices: &HashMap<String, (f64, f64)>,
) -> Vec<ChainEntry> {
    if cfg.enabled == Some(false) {
        return Vec::new();
    }
    let default_price_for = |id: &str| -> (Option<u64>, Option<f64>, Option<f64>) {
        if let Some((pin, pout)) = live_prices.get(id) {
            return (None, Some(*pin), Some(*pout));
        }
        for &(m, ctx, pin, pout) in DEFAULT_PAID_BALANCED.iter().chain(DEFAULT_PAID_STRONG.iter()) {
            if m == id {
                return (Some(ctx), Some(pin), Some(pout));
            }
        }
        (None, None, None)
    };

    let mut out = Vec::new();
    let balanced: Vec<String> = if cfg.balanced_models.is_empty() {
        DEFAULT_PAID_BALANCED.iter().map(|(m, _, _, _)| (*m).to_string()).collect()
    } else {
        cfg.balanced_models.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    };
    for id in balanced {
        let (ctx, pin, pout) = default_price_for(&id);
        out.push(ChainEntry {
            provider: "openrouter".into(),
            hermes_provider: "openrouter".into(),
            model: id,
            tier: ModelTier::Balanced,
            is_paid: true,
            price_in_per_m: pin,
            price_out_per_m: pout,
            base_url: Some("https://openrouter.ai/api/v1".into()),
            context_length: ctx,
            stats: None,
            covered: false,
        });
    }

    let strong: Vec<String> = if cfg.strong_models.is_empty() {
        DEFAULT_PAID_STRONG.iter().map(|(m, _, _, _)| (*m).to_string()).collect()
    } else {
        cfg.strong_models.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    };
    for id in strong {
        let (ctx, pin, pout) = default_price_for(&id);
        out.push(ChainEntry {
            provider: "openrouter".into(),
            hermes_provider: "openrouter".into(),
            model: id,
            tier: ModelTier::Strong,
            is_paid: true,
            price_in_per_m: pin,
            price_out_per_m: pout,
            base_url: Some("https://openrouter.ai/api/v1".into()),
            context_length: ctx,
            stats: None,
            covered: false,
        });
    }
    // Hard price ceiling (incl. pinned overrides). Unknown price on a billed OpenRouter model is
    // excluded too, because its spend could not be capped accurately.
    out.retain(|e| price_within_ceiling(e.price_in_per_m, e.price_out_per_m, false));
    out
}

/// True when the price is within the `$1.00 in / $4.00 out` per-1M ceiling.
/// `allow_unknown` decides what to do when no price is known.
pub fn price_within_ceiling(pin: Option<f64>, pout: Option<f64>, allow_unknown: bool) -> bool {
    if pin.is_none() && pout.is_none() {
        return allow_unknown;
    }
    pin.map_or(true, |p| p <= MAX_INPUT_USD_PER_1M) && pout.map_or(true, |p| p <= MAX_OUTPUT_USD_PER_1M)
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
            is_paid: false,
            price_in_per_m: None,
            price_out_per_m: None,
            base_url: None,
            context_length: Some(ctx),
            stats: None,
            covered: false,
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
            is_paid: false,
            price_in_per_m: None,
            price_out_per_m: None,
            base_url: None,
            context_length: Some(ctx),
            stats: None,
            covered: false,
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
            is_paid: false,
            price_in_per_m: None,
            price_out_per_m: None,
            base_url: Some("https://api.groq.com/openai/v1".into()),
            context_length: Some(ctx),
            stats: None,
            covered: false,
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
            is_paid: false,
            price_in_per_m: None,
            price_out_per_m: None,
            base_url: Some("https://api.cerebras.ai/v1".into()),
            context_length: Some(ctx),
            stats: None,
            covered: false,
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
                let key = (entry.provider.clone(), entry.model.clone());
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
                is_paid: false,
                price_in_per_m: None,
                price_out_per_m: None,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: None,
                stats: None,
                covered: false,
            });
        }
    }
    out
}

async fn fetch_openrouter_catalog() -> anyhow::Result<(Vec<ChainEntry>, HashMap<String, (f64, f64)>)> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let resp = client.get(OPENROUTER_MODELS_URL).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("OpenRouter models API returned HTTP {}", resp.status());
    }
    let body = resp.text().await?;
    let mut prices: HashMap<String, (f64, f64)> = HashMap::new();
    if let Ok(parsed) = serde_json::from_str::<OpenRouterModelsResp>(&body) {
        for m in parsed.data {
            if let Some(p) = m.pricing {
                let pin = p.prompt.as_deref().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0) * 1e6;
                let pout = p.completion.as_deref().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0) * 1e6;
                if pin > 0.0 || pout > 0.0 {
                    prices.insert(m.id, (pin, pout));
                }
            }
        }
    }
    let free = filter_openrouter_free_models(&body, 8)?;
    Ok((free, prices))
}

// ---------------------------------------------------------------------------
// Token Harbor: catalog (free `:free` allowance + Pass-covered), allowance cache, group cooldowns
// ---------------------------------------------------------------------------

/// Which Token Harbor allowance an entry draws from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThGroup {
    /// `:free` models (free-tier allowance, rolling window).
    Free,
    /// Pass-covered models (plan allowance; never the wallet).
    Pass,
}

pub fn th_group_for_model(model: &str) -> ThGroup {
    if model.to_ascii_lowercase().ends_with(":free") {
        ThGroup::Free
    } else {
        ThGroup::Pass
    }
}

/// Cached allowance snapshot plus per-group cooldowns for Token Harbor.
#[derive(Debug, Clone, Default)]
pub struct TokenHarborRuntime {
    pub plan_name: Option<String>,
    pub plan_used_pct: Option<f64>,
    pub plan_exhausted: bool,
    pub free_used_pct: Option<f64>,
    pub free_exhausted: bool,
    pub reset_at: Option<DateTime<Utc>>,
    pub fetched_at: Option<Instant>,
    pub free_cooldown_until: Option<DateTime<Utc>>,
    pub pass_cooldown_until: Option<DateTime<Utc>>,
    /// Set by a 403 "free models disabled"; cleared on the next catalog sync.
    pub free_disabled: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TokenHarborStatus {
    pub configured: bool,
    pub plan_name: Option<String>,
    pub plan_used_pct: Option<f64>,
    pub plan_exhausted: bool,
    pub free_used_pct: Option<f64>,
    pub free_exhausted: bool,
    pub free_disabled: bool,
    pub reset_at: Option<String>,
    pub free_cooldown_until: Option<String>,
    pub pass_cooldown_until: Option<String>,
}

fn future(until: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    until.filter(|u| *u > now)
}

/// `(allow_free, allow_pass)` for the current moment.
pub fn th_gates(rt: &TokenHarborRuntime, now: DateTime<Utc>) -> (bool, bool) {
    // An exhausted allowance stays blocked until `reset_at` (or until a refresh says otherwise).
    let still_blocked = |exhausted: bool| exhausted && rt.reset_at.map_or(true, |r| r > now);
    let free = !rt.free_disabled
        && !still_blocked(rt.free_exhausted)
        && future(rt.free_cooldown_until, now).is_none();
    let pass = !still_blocked(rt.plan_exhausted) && future(rt.pass_cooldown_until, now).is_none();
    (free, pass)
}

pub fn th_status(rt: &TokenHarborRuntime, configured: bool, now: DateTime<Utc>) -> TokenHarborStatus {
    TokenHarborStatus {
        configured,
        plan_name: rt.plan_name.clone(),
        plan_used_pct: rt.plan_used_pct,
        plan_exhausted: rt.plan_exhausted,
        free_used_pct: rt.free_used_pct,
        free_exhausted: rt.free_exhausted,
        free_disabled: rt.free_disabled,
        reset_at: rt.reset_at.map(|d| d.to_rfc3339()),
        free_cooldown_until: future(rt.free_cooldown_until, now).map(|d| d.to_rfc3339()),
        pass_cooldown_until: future(rt.pass_cooldown_until, now).map(|d| d.to_rfc3339()),
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FreeTierInfo {
    pub plan_name: Option<String>,
    pub plan_used_pct: Option<f64>,
    pub plan_exhausted: bool,
    pub used_pct: Option<f64>,
    pub exhausted: bool,
    pub reset_at: Option<String>,
    pub models: Vec<String>,
}

fn json_num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
}

/// Parses `/api/cli/free-tier`, tolerating missing fields.
pub fn parse_free_tier(v: &Value) -> FreeTierInfo {
    let models = v
        .get("models")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| match m {
                    Value::String(s) => Some(s.clone()),
                    Value::Object(_) => m.get("id").and_then(Value::as_str).map(str::to_string),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    FreeTierInfo {
        plan_name: v
            .get("plan_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        plan_used_pct: v.get("plan_used_pct").and_then(json_num),
        plan_exhausted: v.get("plan_exhausted").and_then(Value::as_bool).unwrap_or(false),
        used_pct: v.get("used_pct").and_then(json_num),
        exhausted: v.get("exhausted").and_then(Value::as_bool).unwrap_or(false),
        reset_at: v.get("reset_at").and_then(Value::as_str).map(str::to_string),
        models,
    }
}

pub fn apply_free_tier(rt: &mut TokenHarborRuntime, info: &FreeTierInfo) {
    rt.plan_name = info.plan_name.clone();
    rt.plan_used_pct = info.plan_used_pct;
    rt.plan_exhausted = info.plan_exhausted || info.plan_used_pct.map_or(false, |p| p >= 100.0);
    rt.free_used_pct = info.used_pct;
    rt.free_exhausted = info.exhausted || info.used_pct.map_or(false, |p| p >= 100.0);
    rt.reset_at = info
        .reset_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&Utc));
    rt.fetched_at = Some(Instant::now());
}

/// Token Harbor price per 1M tokens `(input, output)` from a `/v1/models` entry. Accepts
/// OpenRouter-style per-token strings (`pricing.prompt`) or per-1M numbers; values < 0.001 are
/// treated as per-token and scaled.
pub fn parse_tokenharbor_price(m: &Value) -> (Option<f64>, Option<f64>) {
    let scale = |v: f64| if v < 0.001 { v * 1e6 } else { v };
    let find = |keys: &[&str]| -> Option<f64> {
        let sources = [m.get("pricing"), Some(m)];
        for src in sources.into_iter().flatten() {
            for k in keys {
                if let Some(v) = src.get(*k).and_then(json_num) {
                    if v >= 0.0 {
                        return Some(scale(v));
                    }
                }
            }
        }
        None
    };
    (
        find(&["prompt", "input", "input_price", "input_per_million", "input_per_1m"]),
        find(&["completion", "output", "output_price", "output_per_million", "output_per_1m"]),
    )
}

#[derive(Debug, Default, Clone)]
pub struct TokenHarborEntries {
    /// `:free` allowance entries (`covered=false`, cost 0).
    pub free: Vec<ChainEntry>,
    /// Pass-covered entries (`covered=true`), pinned/cheapest-first per tier.
    pub pass: Vec<ChainEntry>,
}

fn th_entry(id: &str, ctx: Option<u64>, price: (Option<f64>, Option<f64>), covered: bool, tier: ModelTier) -> ChainEntry {
    ChainEntry {
        provider: "tokenharbor".into(),
        hermes_provider: "custom".into(),
        model: id.to_string(),
        tier,
        is_paid: false,
        price_in_per_m: price.0,
        price_out_per_m: price.1,
        base_url: Some(TOKENHARBOR_BASE_URL.into()),
        context_length: ctx,
        stats: None,
        covered,
    }
}

/// Builds Token Harbor chain entries from `/v1/models`.
/// - Free group: `free_hint` ids if present (from `/api/cli/free-tier`), else every `:free` id.
/// - Pass group: ONLY models whose `covered_by_plans` contains `plan_name` (case-insensitive) and
///   that pass the price ceiling when a price is known. Never includes non-covered models.
pub fn build_tokenharbor_entries(
    plan_name: Option<&str>,
    free_hint: &[String],
    models_json: &str,
    cfg: &crate::config::TokenHarborConfig,
) -> TokenHarborEntries {
    let Ok(v) = serde_json::from_str::<Value>(models_json) else {
        return TokenHarborEntries::default();
    };
    let list: Vec<Value> = v
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| v.as_array().cloned())
        .unwrap_or_default();

    struct M {
        id: String,
        ctx: Option<u64>,
        price: (Option<f64>, Option<f64>),
        plans: Vec<String>,
    }
    let models: Vec<M> = list
        .iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(Value::as_str)?.trim().to_string();
            if id.is_empty() {
                return None;
            }
            let ctx = m
                .get("context_length")
                .or_else(|| m.get("context_window"))
                .and_then(Value::as_u64);
            let plans = m
                .get("covered_by_plans")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            Some(M { id, ctx, price: parse_tokenharbor_price(m), plans })
        })
        .collect();
    let ctx_ok = |ctx: Option<u64>| ctx.map_or(true, |c| c >= MIN_CONTEXT_LENGTH);

    let mut out = TokenHarborEntries::default();

    // Free allowance group.
    // `/api/cli/free-tier` lists bare ids (`deepseek-v4-flash`); in `/v1/models` the bare id is the
    // Pass-covered model and the free allowance is the `<id>:free` variant. Map each hint to its
    // `:free` variant and drop hints without one, so "free first" never bills the Pass.
    let mut free_ids: Vec<(String, Option<u64>)> = Vec::new();
    for id in free_hint {
        let id = id.trim();
        let free_id = if th_group_for_model(id) == ThGroup::Free { id.to_string() } else { format!("{id}:free") };
        if let Some(m) = models.iter().find(|m| m.id.eq_ignore_ascii_case(&free_id)) {
            free_ids.push((m.id.clone(), m.ctx));
        }
    }
    if free_ids.is_empty() {
        for m in models.iter().filter(|m| th_group_for_model(&m.id) == ThGroup::Free) {
            free_ids.push((m.id.clone(), m.ctx));
        }
    }
    let mut seen: HashSet<String> = HashSet::new();
    for (id, ctx) in free_ids {
        if !ctx_ok(ctx) || !seen.insert(id.clone()) {
            continue;
        }
        let tier = classify_tier("tokenharbor", &id);
        out.free.push(th_entry(&id, ctx, (None, None), false, tier));
    }
    out.free.truncate(8);

    // Pass-covered group.
    let Some(plan) = plan_name.map(str::trim).filter(|p| !p.is_empty()) else {
        return out;
    };
    let covered: Vec<&M> = models
        .iter()
        .filter(|m| th_group_for_model(&m.id) == ThGroup::Pass)
        .filter(|m| m.plans.iter().any(|p| p.eq_ignore_ascii_case(plan)))
        .filter(|m| price_within_ceiling(m.price.0, m.price.1, true))
        .filter(|m| ctx_ok(m.ctx))
        .collect();
    let find = |id: &str| covered.iter().find(|m| m.id.eq_ignore_ascii_case(id)).copied();
    let cost = |m: &M| -> f64 {
        match m.price {
            (None, None) => f64::MAX,
            (a, b) => a.unwrap_or(0.0) + b.unwrap_or(0.0),
        }
    };

    let mut used: HashSet<String> = HashSet::new();
    let mut by_tier: HashMap<ModelTier, Vec<ChainEntry>> = HashMap::new();
    for (tier, pinned) in [
        (ModelTier::Balanced, &cfg.balanced_models),
        (ModelTier::Strong, &cfg.strong_models),
    ] {
        for id in pinned.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if let Some(m) = find(id) {
                if used.insert(m.id.clone()) {
                    by_tier.entry(tier).or_default().push(th_entry(&m.id, m.ctx, m.price, true, tier));
                }
            }
        }
    }
    // Auto-classify the rest, cheapest first (unknown price last).
    let mut rest: Vec<&M> = covered.iter().copied().filter(|m| !used.contains(&m.id)).collect();
    rest.sort_by(|a, b| {
        cost(a)
            .partial_cmp(&cost(b))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(&b.id))
    });
    let pinned_tiers: [(ModelTier, bool); 2] = [
        (ModelTier::Balanced, !cfg.balanced_models.is_empty()),
        (ModelTier::Strong, !cfg.strong_models.is_empty()),
    ];
    for m in rest {
        let tier = classify_tier("tokenharbor", &m.id);
        // A tier with a pinned list uses ONLY the pinned list.
        if pinned_tiers.iter().any(|(t, pinned)| *t == tier && *pinned) {
            continue;
        }
        by_tier.entry(tier).or_default().push(th_entry(&m.id, m.ctx, m.price, true, tier));
    }
    for tier in [ModelTier::Balanced, ModelTier::Strong, ModelTier::Fast] {
        if let Some(list) = by_tier.remove(&tier) {
            out.pass.extend(list);
        }
    }
    out
}

async fn fetch_tokenharbor_catalog(
    api_key: &str,
    cfg: &crate::config::TokenHarborConfig,
) -> anyhow::Result<(FreeTierInfo, TokenHarborEntries)> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build()?;
    let ft = client.get(TOKENHARBOR_FREE_TIER_URL).bearer_auth(api_key).send().await?;
    if !ft.status().is_success() {
        anyhow::bail!("Token Harbor free-tier API returned HTTP {}", ft.status());
    }
    let info = parse_free_tier(&ft.json::<Value>().await?);
    let resp = client.get(TOKENHARBOR_MODELS_URL).bearer_auth(api_key).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Token Harbor models API returned HTTP {}", resp.status());
    }
    let body = resp.text().await?;
    let entries = build_tokenharbor_entries(info.plan_name.as_deref(), &info.models, &body, cfg);
    Ok((info, entries))
}

/// Refreshes the cached allowance (60s TTL unless `force`). No-op without a key.
pub async fn refresh_tokenharbor_allowance(state: &AppState, force: bool) {
    let (Some(key), _) = state.config.resolve_frontdoor_api_key("tokenharbor") else {
        return;
    };
    if state.config.tokenharbor_config().enabled == Some(false) {
        return;
    }
    {
        let rt = state.hermes.th.read().unwrap();
        if !force
            && rt
                .fetched_at
                .map_or(false, |t| t.elapsed() < Duration::from_secs(TOKENHARBOR_ALLOWANCE_TTL_SECS))
        {
            return;
        }
    }
    let fetched = async {
        let client = reqwest::Client::builder().timeout(Duration::from_secs(8)).build()?;
        let resp = client.get(TOKENHARBOR_FREE_TIER_URL).bearer_auth(&key).send().await?;
        if !resp.status().is_success() {
            anyhow::bail!("HTTP {}", resp.status());
        }
        anyhow::Ok(parse_free_tier(&resp.json::<Value>().await?))
    }
    .await;
    let mut rt = state.hermes.th.write().unwrap();
    match fetched {
        Ok(info) => apply_free_tier(&mut rt, &info),
        // Keep the previous snapshot but wait a full TTL before retrying.
        Err(e) => {
            tracing::debug!(error = %e, "Token Harbor allowance refresh failed");
            rt.fetched_at = Some(Instant::now());
        }
    }
}

fn parse_retry_after_secs(lower: &str) -> Option<i64> {
    for marker in ["retry-after", "retry_after", "retry after"] {
        if let Some(idx) = lower.find(marker) {
            let digits: String = lower[idx + marker.len()..]
                .chars()
                .skip_while(|c| !c.is_ascii_digit())
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(n) = digits.parse::<i64>() {
                return Some(n.clamp(1, 24 * 3600));
            }
        }
    }
    None
}

fn contains_status_code(lower: &str, code: &str) -> bool {
    lower
        .match_indices(code)
        .any(|(i, _)| {
            let before = lower[..i].chars().next_back();
            let after = lower[i + code.len()..].chars().next();
            !before.map_or(false, |c| c.is_ascii_digit()) && !after.map_or(false, |c| c.is_ascii_digit())
        })
}

/// True when a failure looks like an exhausted allowance / rate limit (402/403/429 or quota text).
pub fn is_tokenharbor_quota_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    ["402", "403", "429"].iter().any(|c| contains_status_code(&lower, c))
        || ["quota", "allowance", "limit", "exhaust", "insufficient", "too many requests"]
            .iter()
            .any(|k| lower.contains(k))
}

/// Applies a failed Token Harbor turn to the runtime state. Cools down ONLY the failing group
/// (free vs Pass) until `Retry-After`, else the known `reset_at`, else 15 minutes. A 403 saying
/// free models are disabled disables the free group until the next catalog sync.
/// Returns true when state changed.
pub fn apply_tokenharbor_failure(
    rt: &mut TokenHarborRuntime,
    model: &str,
    err: &str,
    now: DateTime<Utc>,
) -> bool {
    if !is_tokenharbor_quota_error(err) {
        return false;
    }
    let lower = err.to_ascii_lowercase();
    let group = th_group_for_model(model);
    if group == ThGroup::Free
        && contains_status_code(&lower, "403")
        && lower.contains("free")
        && (lower.contains("disabled") || lower.contains("not enabled") || lower.contains("not available"))
    {
        rt.free_disabled = true;
        return true;
    }
    let until = if let Some(secs) = parse_retry_after_secs(&lower) {
        now + chrono::Duration::seconds(secs)
    } else if let Some(reset) = rt.reset_at.filter(|r| *r > now) {
        reset
    } else {
        now + chrono::Duration::seconds(TOKENHARBOR_DEFAULT_COOLDOWN_SECS)
    };
    match group {
        ThGroup::Free => rt.free_cooldown_until = Some(until),
        ThGroup::Pass => rt.pass_cooldown_until = Some(until),
    }
    true
}

/// Hook for the front-door failure path.
pub fn note_tokenharbor_failure(state: &AppState, model: &str, err: &str) {
    let mut rt = state.hermes.th.write().unwrap();
    if apply_tokenharbor_failure(&mut rt, model, err, Utc::now()) {
        tracing::warn!(model, "Token Harbor group placed in cooldown after quota/limit error");
    }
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
        // Output cap for any turn whose chain can reach a billed/allowance-metered model.
        if chain.iter().any(|e| e.is_paid || e.covered || e.provider == "tokenharbor") {
            model_map.insert("max_tokens".into(), serde_yaml::Value::Number(PAID_MAX_OUTPUT_TOKENS.into()));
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
    if let (Some(k), _) = state.config.resolve_frontdoor_api_key("custom") {
        map.insert("custom".to_string(), k);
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
    if let Some(k) = keys.get("tokenharbor") {
        env_lines.push(format!("TOKENHARBOR_API_KEY={k}"));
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

/// Which gated groups may appear in a turn chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteGates {
    /// Paid OpenRouter entries (false when disabled or a HARD cap is reached).
    pub allow_paid: bool,
    /// Token Harbor `:free` allowance entries.
    pub allow_th_free: bool,
    /// Token Harbor Pass-covered entries.
    pub allow_th_pass: bool,
}

impl RouteGates {
    #[allow(dead_code)]
    pub const ALL: RouteGates = RouteGates { allow_paid: true, allow_th_free: true, allow_th_pass: true };
}

/// Builds a speed-ranked, provider-interleaved chain for a specific `target_tier`.
///
/// Per tier, `balanced`/`strong` turns order: Token Harbor `:free` -> Token Harbor Pass-covered ->
/// OpenRouter paid (only when `allow_paid`) -> other free providers. `fast` turns order: free
/// providers (incl. Token Harbor `:free`) -> Token Harbor Pass fallback -> paid fallback. Cooling
/// entries follow all healthy ones; the `openrouter/free` catch-all is last. Gated-off groups are
/// omitted entirely (a HARD cap never lets a paid entry back in, even when everything else cools).
pub fn build_turn_chain_with_budget(
    pool_chain: &[ChainEntry],
    target_tier: ModelTier,
    stats: &HashMap<(String, String), ModelStatsSummary>,
    exclude: &HashSet<(String, String)>,
    gates: RouteGates,
) -> Vec<ChainEntry> {
    #[derive(Default)]
    struct Buckets {
        healthy: HashMap<ModelTier, Vec<ChainEntry>>,
        cooling: HashMap<ModelTier, Vec<ChainEntry>>,
    }
    impl Buckets {
        fn add(&mut self, tier: ModelTier, cooling: bool, e: ChainEntry) {
            let map = if cooling { &mut self.cooling } else { &mut self.healthy };
            map.entry(tier).or_default().push(e);
        }
    }

    let mut tail: Option<ChainEntry> = None;
    let mut th_free = Buckets::default();
    let mut th_pass = Buckets::default();
    let mut paid = Buckets::default();
    let mut free = Buckets::default();

    for entry in pool_chain {
        if entry.model == OPENROUTER_FREE_ROUTER {
            tail = Some(entry.clone());
            continue;
        }
        if entry.is_paid && !gates.allow_paid {
            continue;
        }
        let is_th = entry.provider == "tokenharbor";
        if is_th && entry.covered && !gates.allow_th_pass {
            continue;
        }
        if is_th && !entry.covered && !gates.allow_th_free {
            continue;
        }
        let key = (entry.provider.clone(), entry.model.clone());
        if exclude.contains(&key) {
            continue;
        }
        let cooling = stats.get(&key).map(|s| s.in_cooldown).unwrap_or(false);
        let bucket = if entry.is_paid {
            &mut paid
        } else if is_th && entry.covered {
            &mut th_pass
        } else if is_th && target_tier != ModelTier::Fast {
            &mut th_free
        } else {
            &mut free
        };
        bucket.add(entry.tier, cooling, entry.clone());
    }

    let mut out = Vec::new();
    let order = target_tier.fallback_order();
    if target_tier == ModelTier::Fast {
        // Fast stays $0-first: healthy free (incl. TH `:free`), then TH Pass, then paid fallback.
        for tier in order {
            if let Some(g) = free.healthy.remove(&tier) {
                out.extend(rank_and_interleave_group(g, stats));
            }
        }
        for tier in order {
            if let Some(g) = th_pass.healthy.remove(&tier) {
                out.extend(g);
            }
        }
        for tier in order {
            if let Some(g) = paid.healthy.remove(&tier) {
                out.extend(g);
            }
        }
    } else {
        for tier in order {
            for b in [&mut th_free, &mut th_pass, &mut paid] {
                if let Some(g) = b.healthy.remove(&tier) {
                    out.extend(g);
                }
            }
            if let Some(g) = free.healthy.remove(&tier) {
                out.extend(rank_and_interleave_group(g, stats));
            }
        }
    }
    for tier in order {
        for b in [&mut th_free, &mut th_pass, &mut paid] {
            if let Some(g) = b.cooling.remove(&tier) {
                out.extend(g);
            }
        }
        if let Some(g) = free.cooling.remove(&tier) {
            out.extend(rank_and_interleave_group(g, stats));
        }
    }
    if let Some(t) = tail {
        if !exclude.contains(&(t.provider.clone(), t.model.clone())) {
            out.push(t);
        }
    }
    out
}

#[allow(dead_code)]
pub fn build_turn_chain(
    pool_chain: &[ChainEntry],
    target_tier: ModelTier,
    stats: &HashMap<(String, String), ModelStatsSummary>,
    exclude: &HashSet<(String, String)>,
) -> Vec<ChainEntry> {
    build_turn_chain_with_budget(pool_chain, target_tier, stats, exclude, RouteGates::ALL)
}

/// Minutes (>= 1) until the soonest cooldown among `pool_chain` entries ends, if any are cooling.
pub fn soonest_cooldown_minutes(
    pool_chain: &[ChainEntry],
    stats: &HashMap<(String, String), ModelStatsSummary>,
    now: DateTime<Utc>,
) -> Option<i64> {
    pool_chain
        .iter()
        .filter(|e| !e.is_paid)
        .filter_map(|e| stats.get(&(e.provider.clone(), e.model.clone())))
        .filter_map(|s| s.cooldown_until.as_deref())
        .filter_map(|c| DateTime::parse_from_rfc3339(c).ok())
        .map(|d| d.with_timezone(&Utc))
        .filter(|d| *d > now)
        .min()
        .map(|d| ((d - now).num_seconds() as f64 / 60.0).ceil().max(1.0) as i64)
}

/// User-facing message when the paid HARD cap removed paid entries and nothing healthy is left.
pub fn budget_blocked_message(minutes: Option<i64>) -> String {
    format!(
        "Free models are busy and the paid budget cap is reached — try again in {} min",
        minutes.unwrap_or(5)
    )
}

pub fn find_chain_entry(state: &AppState, model: &str, provider: Option<&str>) -> Option<ChainEntry> {
    let snap = state.hermes.snapshot.read().ok()?;
    snap.chain
        .iter()
        .find(|e| e.model == model && provider.map_or(true, |p| e.provider == p))
        .or_else(|| snap.chain.iter().find(|e| e.model == model))
        .cloned()
}

pub fn estimate_turn_cost_usd(entry: Option<&ChainEntry>, input_tokens: u64, output_tokens: u64) -> f64 {
    let Some(e) = entry else {
        return 0.0;
    };
    if !e.is_paid && !e.covered {
        return 0.0;
    }
    let pin = e.price_in_per_m.unwrap_or(0.0);
    let pout = e.price_out_per_m.unwrap_or(0.0);
    ((input_tokens as f64) * pin + (output_tokens as f64) * pout) / 1_000_000.0
}

/// Spend of real OpenRouter charges only (`is_paid=1 AND covered=0`) for `created_at LIKE prefix%`.
async fn paid_spend_for_prefix(pool: &SqlitePool, prefix: String) -> f64 {
    sqlx::query_scalar::<_, Option<f64>>(
        "SELECT SUM(estimated_cost_usd) FROM hermes_turn_usage \
         WHERE is_paid = 1 AND covered = 0 AND created_at LIKE ?",
    )
    .bind(format!("{prefix}%"))
    .fetch_one(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or(0.0)
}

/// OpenRouter spend this UTC month.
pub async fn monthly_spend_usd(pool: &SqlitePool) -> f64 {
    paid_spend_for_prefix(pool, Utc::now().format("%Y-%m").to_string()).await
}

/// OpenRouter spend this UTC day.
pub async fn daily_spend_usd(pool: &SqlitePool) -> f64 {
    paid_spend_for_prefix(pool, Utc::now().format("%Y-%m-%d").to_string()).await
}

#[allow(clippy::too_many_arguments)]
pub async fn record_turn_usage(
    pool: &SqlitePool,
    chat_id: &str,
    provider: &str,
    model: &str,
    tier: ModelTier,
    is_paid: bool,
    covered: bool,
    input_tokens: u64,
    output_tokens: u64,
    estimated_cost_usd: f64,
) {
    let now = Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO hermes_turn_usage \
         (chat_id, provider, model, tier, is_paid, covered, input_tokens, output_tokens, estimated_cost_usd, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(chat_id)
    .bind(provider)
    .bind(model)
    .bind(tier.as_str())
    .bind(if is_paid { 1i64 } else { 0i64 })
    .bind(if covered { 1i64 } else { 0i64 })
    .bind(input_tokens as i64)
    .bind(output_tokens as i64)
    .bind(estimated_cost_usd)
    .bind(now)
    .execute(pool)
    .await;
}

/// OpenRouter spend vs HARD caps.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaidBudget {
    /// False when paid routing is disabled in config.
    pub enabled: bool,
    pub month_spend: f64,
    pub month_budget: f64,
    pub day_spend: f64,
    pub day_budget: f64,
}

impl PaidBudget {
    pub fn compute(
        cfg: &crate::config::FrontdoorPaidConfig,
        month_spend: f64,
        day_spend: f64,
    ) -> Self {
        PaidBudget {
            enabled: cfg.enabled != Some(false),
            month_spend,
            month_budget: cfg.monthly_budget_usd.unwrap_or(DEFAULT_MONTHLY_BUDGET_USD).max(0.0),
            day_spend,
            day_budget: cfg.daily_budget_usd.unwrap_or(DEFAULT_DAILY_BUDGET_USD).max(0.0),
        }
    }

    pub fn cap_reached(&self) -> bool {
        self.month_spend >= self.month_budget || self.day_spend >= self.day_budget
    }

    pub fn allowed(&self) -> bool {
        self.enabled && !self.cap_reached()
    }
}

pub async fn paid_budget(state: &AppState) -> PaidBudget {
    let cfg = state.config.frontdoor_paid_config();
    PaidBudget::compute(&cfg, monthly_spend_usd(&state.pool).await, daily_spend_usd(&state.pool).await)
}

/// Current routing gates (paid HARD caps + Token Harbor allowance/cooldowns); refreshes the
/// Token Harbor allowance cache when stale.
pub async fn current_gates(state: &AppState) -> (RouteGates, PaidBudget) {
    let budget = paid_budget(state).await;
    refresh_tokenharbor_allowance(state, false).await;
    let (allow_th_free, allow_th_pass) = {
        let rt = state.hermes.th.read().unwrap();
        th_gates(&rt, Utc::now())
    };
    (RouteGates { allow_paid: budget.allowed(), allow_th_free, allow_th_pass }, budget)
}

/// Atomically rewrites `<HERMES_HOME>/config.yaml` for the current turn under `hermes_turn_lock`
/// with the speed-ranked chain for `target_tier` and the turn's `reasoning_effort`.
/// Hermes's mtime-cached config loader picks it up on the next `POST /v1/runs` with zero restart.
///
/// Fails with a user-facing `BadRequest` when a paid HARD cap removed the paid entries and no
/// healthy free/Token Harbor entry remains.
pub async fn prepare_turn_config(
    state: &AppState,
    target_tier: ModelTier,
    reasoning_effort: &str,
    exclude: &HashSet<(String, String)>,
) -> AppResult<Vec<ChainEntry>> {
    // A complete custom endpoint replaces the whole chain: one entry, no gates, no fallback.
    if let Some(entry) = custom_entry(state) {
        write_hermes_config_yaml(state, std::slice::from_ref(&entry), Some(reasoning_effort))
            .map_err(AppError::Internal)?;
        return Ok(vec![entry]);
    }
    let pool_chain = state.hermes.snapshot.read().unwrap().chain.clone();
    if pool_chain.is_empty() {
        return Ok(Vec::new());
    }
    let stats = load_model_stats(&state.pool).await;
    let (gates, budget) = current_gates(state).await;
    let ordered = build_turn_chain_with_budget(&pool_chain, target_tier, &stats, exclude, gates);
    let pool_has_paid = pool_chain.iter().any(|e| e.is_paid);
    if pool_has_paid && budget.enabled && budget.cap_reached() {
        let any_healthy = ordered
            .iter()
            .any(|e| !stats.get(&(e.provider.clone(), e.model.clone())).map_or(false, |s| s.in_cooldown));
        if !any_healthy {
            let mins = soonest_cooldown_minutes(&pool_chain, &stats, Utc::now());
            return Err(AppError::BadRequest(budget_blocked_message(mins)));
        }
    }
    if !ordered.is_empty() {
        write_hermes_config_yaml(state, &ordered, Some(reasoning_effort))
            .map_err(AppError::Internal)?;
    }
    Ok(ordered)
}

// ---------------------------------------------------------------------------
// Budget / allowance alerts (surfaced through the existing attention hub)
// ---------------------------------------------------------------------------

fn alert_threshold(pct: f64) -> Option<u32> {
    if pct >= 100.0 {
        Some(100)
    } else if pct >= 80.0 {
        Some(80)
    } else {
        None
    }
}

/// Alert items for OpenRouter month/day spend and Token Harbor Pass usage at >=80% and >=100%.
/// Keys embed `(kind, window, threshold)` so the attention hub raises each alert once per window.
pub fn budget_alert_items(
    budget: &PaidBudget,
    th: &TokenHarborStatus,
    now: DateTime<Utc>,
) -> Vec<crate::services::attention::AttentionItem> {
    let mut specs: Vec<(String, u32, String, String)> = Vec::new(); // (kind+window, threshold, title, subtitle)
    if budget.enabled {
        let windows = [
            ("openrouter_month", now.format("%Y-%m").to_string(), "monthly", budget.month_spend, budget.month_budget),
            ("openrouter_day", now.format("%Y-%m-%d").to_string(), "daily", budget.day_spend, budget.day_budget),
        ];
        for (kind, window, label, spend, cap) in windows {
            if cap <= 0.0 {
                continue;
            }
            if let Some(th_pct) = alert_threshold(spend / cap * 100.0) {
                let title = if th_pct >= 100 {
                    format!("OpenRouter {label} budget cap reached")
                } else {
                    format!("OpenRouter {label} budget at 80%")
                };
                specs.push((
                    format!("{kind}:{window}"),
                    th_pct,
                    title,
                    format!("${spend:.2} of ${cap:.2}; paid models are {}", if th_pct >= 100 { "off until the window resets" } else { "close to the hard cap" }),
                ));
            }
        }
    }
    if th.configured {
        let pct = if th.plan_exhausted { 100.0 } else { th.plan_used_pct.unwrap_or(0.0) };
        if let Some(th_pct) = alert_threshold(pct) {
            let plan = th.plan_name.as_deref().unwrap_or("plan");
            let window = th.reset_at.clone().unwrap_or_else(|| now.format("%Y-%m").to_string());
            specs.push((
                format!("tokenharbor_plan:{window}"),
                th_pct,
                if th_pct >= 100 {
                    format!("Token Harbor {plan} allowance exhausted")
                } else {
                    format!("Token Harbor {plan} allowance at 80%")
                },
                format!("{pct:.0}% used; Token Harbor models are {}", if th_pct >= 100 { "skipped until reset" } else { "nearing the limit" }),
            ));
        }
    }
    specs
        .into_iter()
        .map(|(kw, th_pct, title, subtitle)| crate::services::attention::AttentionItem {
            key: format!("hermes_budget:{kw}:{th_pct}"),
            kind: "hermes_budget".to_string(),
            severity: if th_pct >= 100 { "urgent" } else { "warning" }.to_string(),
            notify: true,
            title,
            subtitle,
            timestamp: now.to_rfc3339(),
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
        })
        .collect()
}

/// Recomputes budget alerts and hands them to the attention hub (called from its loop).
pub async fn refresh_budget_alerts(state: &AppState) {
    if !has_any_provider_key(state) {
        state.attention.set_hermes_alerts(Vec::new());
        return;
    }
    let budget = paid_budget(state).await;
    refresh_tokenharbor_allowance(state, false).await;
    let configured = state.config.resolve_frontdoor_api_key("tokenharbor").0.is_some();
    let th = th_status(&state.hermes.th.read().unwrap(), configured, Utc::now());
    state.attention.set_hermes_alerts(budget_alert_items(&budget, &th, Utc::now()));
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
    let (gates, _) = current_gates(state).await;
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
        // Never spend capped/allowance-metered quota on probes.
        if (entry.is_paid && !gates.allow_paid)
            || (entry.provider == "tokenharbor"
                && !(if entry.covered { gates.allow_th_pass } else { gates.allow_th_free }))
        {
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

/// Drops `strong` free Google (Gemini Pro) entries unless explicitly allowed.
pub fn apply_free_provider_safety(entries: Vec<ChainEntry>, allow_gemini_pro: bool) -> Vec<ChainEntry> {
    if allow_gemini_pro {
        return entries;
    }
    entries
        .into_iter()
        .filter(|e| !(e.provider == "google" && e.tier == ModelTier::Strong))
        .collect()
}

/// Builds the full (ungated) provider pool: free providers, paid OpenRouter, Token Harbor.
/// Also refreshes the Token Harbor allowance snapshot. Returns `(chain, sync_error)`.
async fn build_pool_chain(state: &AppState, keys: &HashMap<String, String>) -> (Vec<ChainEntry>, Option<String>) {
    let mut buckets: Vec<Vec<ChainEntry>> = Vec::new();
    let mut sync_err: Option<String> = None;
    let allow_gemini_pro = state.config.frontdoor_allow_gemini_pro();

    // Order provider buckets speed-first (Cerebras -> Groq -> Google -> NVIDIA -> OpenRouter).
    for prov in ["cerebras", "groq", "google", "nvidia"] {
        if keys.contains_key(prov) {
            buckets.push(apply_free_provider_safety(curated_provider_models(prov), allow_gemini_pro));
        }
    }
    if keys.contains_key("openrouter") {
        let paid_cfg = state.config.frontdoor_paid_config();
        let mut live_prices = HashMap::new();
        match fetch_openrouter_catalog().await {
            Ok((list, prices)) => {
                live_prices = prices;
                if !list.is_empty() {
                    buckets.push(list);
                } else {
                    sync_err = Some("OpenRouter catalog returned 0 matching :free tool-capable >=64k models; using curated fallback".into());
                    buckets.push(curated_openrouter_free());
                }
            }
            Err(e) => {
                sync_err = Some(format!("OpenRouter catalog sync failed ({e}); using curated fallback"));
                buckets.push(curated_openrouter_free());
            }
        }
        let paid_list = paid_openrouter_models(&paid_cfg, &live_prices);
        if !paid_list.is_empty() {
            buckets.insert(0, paid_list);
        }
    }
    if let Some(key) = keys.get("tokenharbor") {
        let th_cfg = state.config.tokenharbor_config();
        if th_cfg.enabled != Some(false) {
            match fetch_tokenharbor_catalog(key, &th_cfg).await {
                Ok((info, entries)) => {
                    {
                        let mut rt = state.hermes.th.write().unwrap();
                        apply_free_tier(&mut rt, &info);
                        rt.free_disabled = false;
                    }
                    if !entries.pass.is_empty() {
                        buckets.insert(0, entries.pass);
                    }
                    if !entries.free.is_empty() {
                        buckets.insert(0, entries.free);
                    }
                }
                Err(e) => {
                    let msg = format!("Token Harbor catalog sync failed ({e}); Token Harbor models skipped");
                    sync_err = Some(match sync_err {
                        Some(prev) => format!("{prev}; {msg}"),
                        None => msg,
                    });
                }
            }
        }
    }

    let chain = interleave_chains(buckets, keys.contains_key("openrouter"));
    (chain, sync_err)
}

/// Refreshes the free-model chain, writes isolated `HERMES_HOME` config, and reloads Hermes when idle.
pub async fn sync_models(state: &AppState) -> AppResult<HermesStatus> {
    let keys = collect_api_keys(state);
    let (chain, sync_err) = if let Some(entry) = custom_entry(state) {
        (vec![entry], None)
    } else {
        build_pool_chain(state, &keys).await
    };
    let version = if let Some(bin) = state.config.resolve_hermes_bin() {
        probe_version(&bin).await
    } else {
        None
    };

    if !chain.is_empty() {
        let stats = load_model_stats(&state.pool).await;
        let (gates, _) = current_gates(state).await;
        let ordered = build_turn_chain_with_budget(&chain, ModelTier::Balanced, &stats, &HashSet::new(), gates);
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

/// Reloads Hermes's warm MCP session when the set of MCP tools exposed to Hermes changes
/// (e.g. `mail_hermes` or `vault_rag_hermes` toggled in Settings), since Hermes caches
/// `list_tools` at startup. Safe to call during an active turn (defers until turn end).
pub fn reload_for_mcp_change(state: &AppState) {
    if state.hermes.active_turn_count() > 0 {
        state.hermes.reload_pending.store(true, Ordering::SeqCst);
        return;
    }
    let st = state.clone();
    tokio::spawn(async move {
        if !st.hermes.is_child_alive().await {
            return;
        }
        st.hermes.stop().await;
        let _ = ensure_running(&st).await;
    });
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
            "No free-model provider API key is configured. Add an OpenRouter (or Gemini/NVIDIA/Groq/Cerebras/Token Harbor) key in Settings → Front-door (Hermes).".into(),
        ));
    }

    // Make sure config.yaml + .env exist before spawning.
    let chain_empty = state.hermes.snapshot.read().unwrap().chain.is_empty() && custom_entry(state).is_none();
    if chain_empty {
        let keys = collect_api_keys(state);
        let (chain, _) = build_pool_chain(state, &keys).await;
        let stats = load_model_stats(&state.pool).await;
        let (gates, _) = current_gates(state).await;
        let ordered = build_turn_chain_with_budget(&chain, ModelTier::Balanced, &stats, &HashSet::new(), gates);
        write_hermes_files(state, &ordered, Some("none")).map_err(AppError::Internal)?;
        let mut snap = state.hermes.snapshot.write().unwrap();
        snap.chain = chain;
        snap.last_sync_at = Some(Utc::now().to_rfc3339());
    } else if let Some(entry) = custom_entry(state) {
        write_hermes_files(state, std::slice::from_ref(&entry), Some("none")).map_err(AppError::Internal)?;
        state.hermes.snapshot.write().unwrap().chain = vec![entry];
    } else {
        let chain = state.hermes.snapshot.read().unwrap().chain.clone();
        let stats = load_model_stats(&state.pool).await;
        let (gates, _) = current_gates(state).await;
        let ordered = build_turn_chain_with_budget(&chain, ModelTier::Balanced, &stats, &HashSet::new(), gates);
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

    // A new process has to list the tools again before it counts as connected.
    *state.hermes.mcp_tools.write().unwrap() = None;
    let child = gateway_command(&bin, &home, state.hermes.port, &state.hermes.api_key)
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

/// The supervised `hermes gateway run`. `HOME` is isolated too: on every start Hermes rewrites
/// `$HOME/.config/systemd/user/hermes-gateway.service` to its own `HERMES_HOME`, which would
/// repoint the owner's personal gateway (Telegram, …) at Workbench's home.
fn gateway_command(bin: &Path, home: &Path, port: u16, api_key: &str) -> Command {
    let mut cmd = Command::new(bin);
    cmd.args(["gateway", "run", "--replace"])
        .env("HOME", home)
        .env("HERMES_HOME", home)
        .env("API_SERVER_ENABLED", "true")
        .env("API_SERVER_HOST", "127.0.0.1")
        .env("API_SERVER_PORT", port.to_string())
        .env("API_SERVER_KEY", api_key);
    cmd
}

/// Reinstall that gives Hermes MCP support, on a Python version it supports (`<3.14`). `messaging`
/// brings `aiohttp` (its API server) and keeps a personal Telegram/Discord gateway working.
pub const HERMES_INSTALL_CMD: &str = "uv tool install --force --python 3.13 'hermes-agent[mcp,messaging]'";

/// Hermes connects to MCP servers before its API server answers `/health`, so the listing has
/// normally arrived already; the wait only covers a slow connection.
async fn wait_for_mcp(state: &AppState, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    while state.hermes.mcp_tools().is_none() {
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    true
}

/// False when the Python environment behind `bin` has no `mcp` package (Hermes then skips every
/// MCP server with only a debug log line). `None` when that can't be determined.
async fn has_mcp_package(bin: &Path) -> Option<bool> {
    let python = std::fs::canonicalize(bin).ok()?.with_file_name("python");
    if !python.is_file() {
        return None;
    }
    let status = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new(python)
            .args(["-I", "-c", "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('mcp') else 3)"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await
    .ok()?
    .ok()?;
    match status.code() {
        Some(0) => Some(true),
        Some(3) => Some(false),
        _ => None,
    }
}

fn mcp_failure_text(has_package: Option<bool>, url: &str, log: &Path) -> String {
    if has_package == Some(false) {
        format!(
            "Hermes has no Workbench tools: its Python environment lacks the `mcp` package. \
             Reinstall it with `{HERMES_INSTALL_CMD}`, then retry."
        )
    } else {
        format!(
            "Hermes has no Workbench tools: it did not connect to the Workbench MCP server at {url}. \
             Check {}, then retry.",
            log.display()
        )
    }
}

/// [`ensure_running`], plus proof that Hermes loaded the Workbench tools. Restarts Hermes once when
/// it did not (it may predate a fixed install), then fails with the reason: without the tools it
/// would answer from memory and claim Workbench has none.
pub async fn ensure_tools(state: &AppState) -> AppResult<()> {
    ensure_running(state).await?;
    if wait_for_mcp(state, Duration::from_secs(3)).await {
        return Ok(());
    }
    state.hermes.stop().await;
    ensure_running(state).await?;
    if wait_for_mcp(state, Duration::from_secs(5)).await {
        return Ok(());
    }
    let has_package = match state.config.resolve_hermes_bin() {
        Some(bin) => has_mcp_package(&bin).await,
        None => None,
    };
    let text = mcp_failure_text(has_package, &workbench_mcp_url(state), &hermes_home(state).join("logs/agent.log"));
    tracing::warn!(error = %text, "Hermes front door has no Workbench tools");
    *state.hermes.mcp_error.write().unwrap() = Some(text.clone());
    Err(AppError::BadRequest(text))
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
    let (gates, budget) = current_gates(state).await;
    let th_configured = state.config.resolve_frontdoor_api_key("tokenharbor").0.is_some();
    let th = th_status(&state.hermes.th.read().unwrap(), th_configured, Utc::now());
    let ranked: Vec<ChainEntry> = if let Some(entry) = custom_entry(state) {
        vec![entry]
    } else {
        build_turn_chain_with_budget(&snap.chain, ModelTier::Balanced, &stats, &HashSet::new(), gates)
    }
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
        mcp_tools: state.hermes.mcp_tools().filter(|_| running),
        mcp_error: state.hermes.mcp_error(),
        port: state.hermes.port,
        last_sync_at: snap.last_sync_at,
        last_sync_error: snap.last_sync_error,
        primary,
        fallbacks,
        providers: provider_statuses(state),
        paid_enabled: gates.allow_paid,
        monthly_spend_usd: budget.month_spend,
        monthly_budget_usd: budget.month_budget,
        daily_spend_usd: budget.day_spend,
        daily_budget_usd: budget.day_budget,
        tokenharbor: th,
        tokenharbor_enabled: state.config.tokenharbor_config().enabled != Some(false),
        allow_gemini_pro: state.config.frontdoor_allow_gemini_pro(),
        custom: custom_status(state),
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
    Completed { output: String, model: Option<String>, input_tokens: Option<u64>, output_tokens: Option<u64> },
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
            input_tokens: v
                .pointer("/usage/input_tokens")
                .or_else(|| v.pointer("/usage/prompt_tokens"))
                .and_then(Value::as_u64),
            output_tokens: v
                .pointer("/usage/output_tokens")
                .or_else(|| v.pointer("/usage/completion_tokens"))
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
                    if let Some(d) = dispatched_primary.filter(|d| d.model == m) {
                        return (Some(m.to_string()), Some(d.provider.clone()));
                    }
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
    fn normalize_custom_base_url_appends_v1_only_when_missing() {
        assert_eq!(normalize_custom_base_url("https://api.example.com"), Some("https://api.example.com/v1".into()));
        assert_eq!(normalize_custom_base_url("https://api.example.com/v1/"), Some("https://api.example.com/v1".into()));
        assert_eq!(normalize_custom_base_url("http://127.0.0.1:11434"), Some("http://127.0.0.1:11434/v1".into()));
        assert_eq!(normalize_custom_base_url("ftp://x"), None);
        assert_eq!(normalize_custom_base_url("  "), None);
    }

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

    const NO_PAID: RouteGates = RouteGates { allow_paid: false, allow_th_free: true, allow_th_pass: true };

    fn entry(provider: &str, hermes_provider: &str, model: &str) -> ChainEntry {
        ChainEntry {
            provider: provider.into(),
            hermes_provider: hermes_provider.into(),
            model: model.into(),
            tier: classify_tier(provider, model),
            is_paid: false,
            price_in_per_m: None,
            price_out_per_m: None,
            base_url: None,
            context_length: Some(131072),
            stats: None,
            covered: false,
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

    #[tokio::test]
    async fn detects_a_hermes_install_without_the_mcp_package() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::TempDir::new().unwrap();
        let bin = tmp.path().join("hermes");
        std::fs::write(&bin, "").unwrap();
        assert_eq!(has_mcp_package(&bin).await, None, "no python next to the binary");
        let python = tmp.path().join("python");
        for (code, want) in [(0, Some(true)), (3, Some(false)), (1, None)] {
            // Replace by rename: writing a script that is being executed can fail with ETXTBSY.
            let next = tmp.path().join("next");
            std::fs::write(&next, format!("#!/bin/sh\nexit {code}\n")).unwrap();
            std::fs::set_permissions(&next, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::rename(&next, &python).unwrap();
            assert_eq!(has_mcp_package(&bin).await, want, "exit {code}");
        }
    }

    /// Regression (2026-12-31): starting Hermes repointed the owner's own hermes-gateway unit.
    #[test]
    fn supervised_hermes_gets_an_isolated_home() {
        let cmd = gateway_command(Path::new("/bin/hermes"), Path::new("/wb/hermes"), 1, "k");
        for var in ["HOME", "HERMES_HOME"] {
            let v = cmd.as_std().get_envs().find(|(k, _)| *k == var).and_then(|(_, v)| v);
            assert_eq!(v, Some(std::ffi::OsStr::new("/wb/hermes")), "{var}");
        }
    }

    #[test]
    fn mcp_failure_names_the_cause_and_the_fix() {
        let log = Path::new("/h/logs/agent.log");
        let missing = mcp_failure_text(Some(false), "http://127.0.0.1:4173/mcp", log);
        assert!(missing.contains("`mcp` package") && missing.contains(HERMES_INSTALL_CMD), "{missing}");
        for other in [Some(true), None] {
            let t = mcp_failure_text(other, "http://127.0.0.1:4173/mcp", log);
            assert!(t.contains("http://127.0.0.1:4173/mcp") && t.contains("/h/logs/agent.log"), "{t}");
        }
    }

    #[test]
    fn an_mcp_listing_clears_the_error() {
        let m = HermesManager::new();
        assert_eq!(m.mcp_tools(), None);
        *m.mcp_error.write().unwrap() = Some("down".into());
        m.note_mcp_listing(50);
        assert_eq!(m.mcp_tools(), Some(50));
        assert_eq!(m.mcp_error(), None);
    }

    #[test]
    fn render_config_yaml_sets_boundaries_and_mcp_headers() {
        let chain = vec![
            ChainEntry {
                provider: "openrouter".into(),
                hermes_provider: "openrouter".into(),
                model: "nvidia/nemotron:free".into(),
                tier: ModelTier::Strong,
                is_paid: false,
                price_in_per_m: None,
                price_out_per_m: None,
                base_url: Some("https://openrouter.ai/api/v1".into()),
                context_length: Some(131072),
                stats: None,
                covered: false,
            },
            ChainEntry {
                provider: "groq".into(),
                hermes_provider: "custom".into(),
                model: "llama-3.3-70b-versatile".into(),
                tier: ModelTier::Balanced,
                is_paid: false,
                price_in_per_m: None,
                price_out_per_m: None,
                base_url: Some("https://api.groq.com/openai/v1".into()),
                context_length: Some(131072),
                stats: None,
                covered: false,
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
            parse_hermes_sse_data(r#"{"event":"run.completed","output":"done","usage":{"input_tokens":1200,"output_tokens":42}}"#),
            TranslatedEvent::Completed { output: "done".into(), model: None, input_tokens: Some(1200), output_tokens: Some(42) }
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

    #[test]
    fn paid_models_prioritized_for_balanced_and_strong_demoted_when_budget_hit() {
        let mut pool = paid_openrouter_models(&crate::config::FrontdoorPaidConfig::default(), &HashMap::new());
        pool.push(entry("cerebras", "custom", "qwen-3.8-27b"));
        pool.push(entry("cerebras", "custom", "gpt-oss-120b"));
        pool.push(entry("openrouter", "openrouter", OPENROUTER_FREE_ROUTER));

        // Fast stays free-first ($0).
        let fast = build_turn_chain_with_budget(&pool, ModelTier::Fast, &HashMap::new(), &HashSet::new(), RouteGates::ALL);
        assert!(!fast[0].is_paid);
        assert_eq!(fast[0].model, "qwen-3.8-27b");

        // Balanced prefers paid Claude Haiku 5.5 first.
        let bal = build_turn_chain_with_budget(&pool, ModelTier::Balanced, &HashMap::new(), &HashSet::new(), RouteGates::ALL);
        assert!(bal[0].is_paid);
        assert_eq!(bal[0].model, "anthropic/claude-haiku-5.5");

        // Strong prefers paid GPT-5 mini first.
        let strong = build_turn_chain_with_budget(&pool, ModelTier::Strong, &HashMap::new(), &HashSet::new(), RouteGates::ALL);
        assert!(strong[0].is_paid);
        assert_eq!(strong[0].model, "openai/gpt-5-mini");

        // When soft budget cap is reached (allow_paid = false), all paid models are omitted.
        let capped = build_turn_chain_with_budget(&pool, ModelTier::Balanced, &HashMap::new(), &HashSet::new(), NO_PAID);
        assert!(capped.iter().all(|e| !e.is_paid));
        assert_eq!(capped[0].model, "gpt-oss-120b");

        // Cost estimation math check.
        let cost = estimate_turn_cost_usd(Some(&bal[0]), 15_000, 1_000);
        assert!((cost - 0.002).abs() < 1e-6);
    }

    fn cooling_stats(provider: &str, model: &str) -> ((String, String), ModelStatsSummary) {
        (
            (provider.into(), model.into()),
            ModelStatsSummary {
                sample_count: 1,
                avg_ttft_ms: None,
                avg_tps: None,
                success_rate: Some(0.0),
                stall_count: 0,
                error_count: 1,
                consecutive_failures: 1,
                cooldown_until: Some((Utc::now() + chrono::Duration::minutes(7)).to_rfc3339()),
                in_cooldown: true,
                last_used_at: None,
            },
        )
    }

    const TH_MODELS: &str = r#"{"data":[
        {"id":"claude-haiku-5.5","context_length":200000,"covered_by_plans":["Pro","max"],"pricing":{"prompt":"0.0000008","completion":"0.000004"}},
        {"id":"qwen3.7-flash","context_length":131072,"covered_by_plans":["PRO"],"pricing":{"prompt":"0.00000015","completion":"0.0000005"}},
        {"id":"deepseek-v4-pro","context_length":131072,"covered_by_plans":["pro"],"pricing":{"prompt":"0.0000008","completion":"0.0000016"}},
        {"id":"claude-opus-5","context_length":200000,"covered_by_plans":["pro"],"pricing":{"prompt":"0.000015","completion":"0.000075"}},
        {"id":"gpt-5-mini","context_length":128000,"covered_by_plans":["pro"]},
        {"id":"claude-sonnet-5","context_length":200000,"covered_by_plans":["max"],"pricing":{"prompt":"0.0000003","completion":"0.0000009"}},
        {"id":"some-model","context_length":131072,"covered_by_plans":[]},
        {"id":"gpt-oss-120b:free","context_length":131072,"covered_by_plans":["pro"]},
        {"id":"tiny:free","context_length":8000}
    ]}"#;

    #[test]
    fn tokenharbor_keeps_only_covered_within_price_ceiling_cheapest_first() {
        let cfg = crate::config::TokenHarborConfig::default();
        let e = build_tokenharbor_entries(Some("Pro"), &[], TH_MODELS, &cfg);
        let pass: Vec<&str> = e.pass.iter().map(|x| x.model.as_str()).collect();
        // sonnet (other plan), opus (over ceiling), some-model (uncovered) and :free ids are excluded.
        assert!(!pass.contains(&"claude-sonnet-5"));
        assert!(!pass.contains(&"claude-opus-5"));
        assert!(!pass.contains(&"some-model"));
        assert!(!pass.iter().any(|m| m.ends_with(":free")));
        // claude-haiku output $4.00 is within the ceiling; balanced tier is cheapest-first (flash < haiku).
        assert_eq!(pass, vec!["qwen3.7-flash", "claude-haiku-5.5", "deepseek-v4-pro", "gpt-5-mini"]);
        assert!(e.pass.iter().all(|x| x.covered && !x.is_paid && x.provider == "tokenharbor" && x.hermes_provider == "custom"));
        assert_eq!(e.pass[0].price_in_per_m.map(|p| (p * 100.0).round()), Some(15.0));
        // Unknown plan -> no Pass entries; :free group still present (context >= 64k only).
        let none = build_tokenharbor_entries(None, &[], TH_MODELS, &cfg);
        assert!(none.pass.is_empty());
        assert_eq!(none.free.iter().map(|x| x.model.as_str()).collect::<Vec<_>>(), vec!["gpt-oss-120b:free"]);
        assert!(none.free.iter().all(|x| !x.covered && !x.is_paid));
    }

    /// Real `/api/cli/free-tier` lists BARE ids, while in `/v1/models` the bare id is the
    /// Pass-covered model and the free variant is `<id>:free`. Routing the bare id bills the Pass.
    #[test]
    fn tokenharbor_free_hint_bare_ids_map_to_free_variants_not_pass_models() {
        let models = r#"{"data":[
            {"id":"deepseek-v4-flash","context_length":1000000,"covered_by_plans":["Agent Pass"]},
            {"id":"deepseek-v4-flash:free","context_length":1000000,"covered_by_plans":[]},
            {"id":"mimo-v2.5","context_length":1048576,"covered_by_plans":["Agent Pass"]}
        ]}"#;
        let cfg = crate::config::TokenHarborConfig::default();
        let hint = vec!["deepseek-v4-flash".to_string(), "mimo-v2.5".to_string()];
        let e = build_tokenharbor_entries(Some("Agent Pass"), &hint, models, &cfg);
        let free: Vec<&str> = e.free.iter().map(|x| x.model.as_str()).collect();
        // Bare hint -> its `:free` variant; a hint with no `:free` variant is a Pass model, so dropped.
        assert_eq!(free, vec!["deepseek-v4-flash:free"]);
        let pass: Vec<&str> = e.pass.iter().map(|x| x.model.as_str()).collect();
        assert!(pass.contains(&"deepseek-v4-flash") && pass.contains(&"mimo-v2.5"));
        // Hint that maps to nothing falls back to the catalog's `:free` ids.
        let e2 = build_tokenharbor_entries(Some("Agent Pass"), &["mimo-v2.5".to_string()], models, &cfg);
        assert_eq!(e2.free.iter().map(|x| x.model.as_str()).collect::<Vec<_>>(), vec!["deepseek-v4-flash:free"]);
    }

    #[test]
    fn tokenharbor_pinned_lists_still_filtered_and_unknown_price_sorts_last() {
        let cfg = crate::config::TokenHarborConfig {
            enabled: None,
            balanced_models: vec!["claude-opus-5".into(), "claude-haiku-5.5".into(), "nope".into()],
            strong_models: vec![],
        };
        let e = build_tokenharbor_entries(Some("pro"), &[], TH_MODELS, &cfg);
        let bal: Vec<&str> = e.pass.iter().filter(|x| x.tier == ModelTier::Balanced).map(|x| x.model.as_str()).collect();
        assert_eq!(bal, vec!["claude-haiku-5.5"]); // pinned list replaces auto-balanced; opus over ceiling
        let fast: Vec<&str> = e.pass.iter().filter(|x| x.tier == ModelTier::Fast).map(|x| x.model.as_str()).collect();
        assert_eq!(fast, vec!["gpt-5-mini"]);
    }

    #[test]
    fn price_ceiling_applies_to_openrouter_pinned_and_defaults() {
        assert!(price_within_ceiling(Some(1.0), Some(4.0), false));
        assert!(!price_within_ceiling(Some(1.01), Some(0.1), true));
        assert!(!price_within_ceiling(Some(0.1), Some(4.125), true));
        assert!(!price_within_ceiling(None, None, false));
        let cfg = crate::config::FrontdoorPaidConfig {
            balanced_models: vec!["anthropic/claude-haiku-5.5".into(), "x/expensive".into(), "x/unknown".into()],
            ..Default::default()
        };
        let mut live = HashMap::new();
        live.insert("x/expensive".to_string(), (5.0, 20.0));
        let out = paid_openrouter_models(&cfg, &live);
        let bal: Vec<&str> = out.iter().filter(|e| e.tier == ModelTier::Balanced).map(|e| e.model.as_str()).collect();
        assert_eq!(bal, vec!["anthropic/claude-haiku-5.5"]);
        assert!(out.iter().all(|e| e.model != "google/gemini-3.8-flash"));
    }

    #[test]
    fn classify_tokenharbor_bare_slugs() {
        assert_eq!(classify_tier("tokenharbor", "claude-haiku-5.5"), ModelTier::Balanced);
        assert_eq!(classify_tier("tokenharbor", "qwen3.7-flash"), ModelTier::Balanced);
        assert_eq!(classify_tier("tokenharbor", "gemini-3-flash"), ModelTier::Balanced);
        assert_eq!(classify_tier("tokenharbor", "deepseek-v4-pro"), ModelTier::Strong);
        assert_eq!(classify_tier("tokenharbor", "claude-sonnet-5"), ModelTier::Strong);
        assert_eq!(classify_tier("tokenharbor", "claude-opus-5"), ModelTier::Strong);
        assert_eq!(classify_tier("tokenharbor", "foo-max"), ModelTier::Strong);
        assert_eq!(classify_tier("tokenharbor", "qwen3.7-flash-lite"), ModelTier::Fast);
        assert_eq!(classify_tier("tokenharbor", "gpt-5-nano"), ModelTier::Fast);
        assert_eq!(classify_tier("tokenharbor", "gpt-5-mini"), ModelTier::Fast);
        assert_eq!(classify_tier("tokenharbor", "gpt-oss-120b:free"), ModelTier::Balanced);
    }

    fn th(model: &str, covered: bool, tier: ModelTier) -> ChainEntry {
        let mut e = entry("tokenharbor", "custom", model);
        e.covered = covered;
        e.tier = tier;
        e
    }

    #[test]
    fn hard_cap_removes_paid_even_when_all_free_cooling() {
        let mut pool = paid_openrouter_models(&crate::config::FrontdoorPaidConfig::default(), &HashMap::new());
        pool.push(entry("cerebras", "custom", "gpt-oss-120b"));
        let mut stats = HashMap::new();
        let (k, v) = cooling_stats("cerebras", "gpt-oss-120b");
        stats.insert(k, v);
        for tier in [ModelTier::Fast, ModelTier::Balanced, ModelTier::Strong] {
            let chain = build_turn_chain_with_budget(&pool, tier, &stats, &HashSet::new(), NO_PAID);
            assert!(chain.iter().all(|e| !e.is_paid), "{tier:?}");
            assert_eq!(chain.len(), 1);
        }
        let mins = soonest_cooldown_minutes(&pool, &stats, Utc::now());
        assert_eq!(mins, Some(7));
        assert_eq!(
            budget_blocked_message(mins),
            "Free models are busy and the paid budget cap is reached — try again in 7 min"
        );
    }

    #[test]
    fn paid_budget_caps_month_and_day() {
        let cfg = crate::config::FrontdoorPaidConfig::default();
        assert!(PaidBudget::compute(&cfg, 4.99, 0.49).allowed());
        assert!(!PaidBudget::compute(&cfg, 5.0, 0.0).allowed());
        assert!(!PaidBudget::compute(&cfg, 0.0, 0.50).allowed());
        let off = crate::config::FrontdoorPaidConfig { enabled: Some(false), ..Default::default() };
        assert!(!PaidBudget::compute(&off, 0.0, 0.0).allowed());
    }

    #[test]
    fn tokenharbor_routing_order_free_then_pass_then_paid_then_other_free() {
        let mut pool = paid_openrouter_models(&crate::config::FrontdoorPaidConfig::default(), &HashMap::new());
        pool.push(th("gpt-oss-120b:free", false, ModelTier::Balanced));
        pool.push(th("claude-haiku-5.5", true, ModelTier::Balanced));
        pool.push(th("gpt-5-nano", true, ModelTier::Fast));
        pool.push(entry("cerebras", "custom", "gpt-oss-120b"));
        pool.push(entry("cerebras", "custom", "qwen-3.8-27b"));

        let bal = build_turn_chain(&pool, ModelTier::Balanced, &HashMap::new(), &HashSet::new());
        let names: Vec<&str> = bal.iter().take(4).map(|e| e.model.as_str()).collect();
        assert_eq!(names[0], "gpt-oss-120b:free");
        assert_eq!(names[1], "claude-haiku-5.5");
        assert_eq!(names[2], "anthropic/claude-haiku-5.5"); // paid OpenRouter
        assert!(bal.iter().position(|e| e.model == "gpt-oss-120b" && e.provider == "cerebras").unwrap() > 2);

        // Fast: free providers (cerebras) first, TH Pass fallback after, nothing paid before it.
        let fast = build_turn_chain(&pool, ModelTier::Fast, &HashMap::new(), &HashSet::new());
        assert_eq!(fast[0].provider, "cerebras");
        let pass_pos = fast.iter().position(|e| e.model == "gpt-5-nano").unwrap();
        let paid_pos = fast.iter().position(|e| e.is_paid).unwrap();
        let last_free = fast.iter().rposition(|e| !e.is_paid && !e.covered).unwrap();
        assert!(pass_pos > last_free && pass_pos < paid_pos);
    }

    #[test]
    fn tokenharbor_groups_cool_down_separately() {
        let now = Utc::now();
        let mut rt = TokenHarborRuntime::default();
        assert_eq!(th_gates(&rt, now), (true, true));

        // 429 on a Pass model: only the Pass group cools (Retry-After honoured).
        assert!(apply_tokenharbor_failure(&mut rt, "claude-haiku-5.5", "HTTP 429 Too Many Requests, Retry-After: 30", now));
        assert_eq!(th_gates(&rt, now), (true, false));
        assert!(rt.pass_cooldown_until.unwrap() <= now + chrono::Duration::seconds(31));
        assert_eq!(th_gates(&rt, now + chrono::Duration::seconds(40)), (true, true));

        // 429 on a :free model with no hints: 15 min on the free group only.
        let mut rt = TokenHarborRuntime::default();
        assert!(apply_tokenharbor_failure(&mut rt, "gpt-oss-120b:free", "429", now));
        assert_eq!(th_gates(&rt, now), (false, true));
        let mins = (rt.free_cooldown_until.unwrap() - now).num_minutes();
        assert!((14..=15).contains(&mins));

        // Known reset_at is used when there is no Retry-After.
        let mut rt = TokenHarborRuntime { reset_at: Some(now + chrono::Duration::hours(3)), ..Default::default() };
        assert!(apply_tokenharbor_failure(&mut rt, "deepseek-v4-pro", "monthly allowance exhausted", now));
        assert_eq!(rt.pass_cooldown_until, rt.reset_at);

        // 403 "free models disabled" disables the free group until the next sync.
        let mut rt = TokenHarborRuntime::default();
        assert!(apply_tokenharbor_failure(&mut rt, "x:free", "HTTP 403: free models are disabled for this key", now));
        assert!(rt.free_disabled);
        assert_eq!(th_gates(&rt, now), (false, true));

        // Unrelated errors do nothing.
        let mut rt = TokenHarborRuntime::default();
        assert!(!apply_tokenharbor_failure(&mut rt, "claude-haiku-5.5", "tool call parse error", now));
        assert!(!apply_tokenharbor_failure(&mut rt, "claude-haiku-5.5", "run 14290 failed", now));
    }

    #[test]
    fn tokenharbor_exhausted_allowance_gates_groups_until_reset() {
        let now = Utc::now();
        let info = parse_free_tier(&json!({
            "plan_name": "Pro", "plan_used_pct": 100, "plan_exhausted": true,
            "used_pct": 12.5, "exhausted": false,
            "reset_at": (now + chrono::Duration::hours(2)).to_rfc3339(),
            "models": ["gpt-oss-120b:free"]
        }));
        let mut rt = TokenHarborRuntime::default();
        apply_free_tier(&mut rt, &info);
        assert_eq!(info.models, vec!["gpt-oss-120b:free"]);
        assert_eq!(th_gates(&rt, now), (true, false));
        // After reset_at passes, the stale flag no longer blocks.
        assert_eq!(th_gates(&rt, now + chrono::Duration::hours(3)), (true, true));
        // Free allowance exhausted blocks only the free group.
        rt.plan_exhausted = false;
        rt.free_exhausted = true;
        assert_eq!(th_gates(&rt, now), (false, true));

        // Gated chain omits the blocked group entirely.
        let pool = vec![
            th("gpt-oss-120b:free", false, ModelTier::Balanced),
            th("claude-haiku-5.5", true, ModelTier::Balanced),
            entry("cerebras", "custom", "gpt-oss-120b"),
        ];
        let (f, p) = th_gates(&rt, now);
        let gates = RouteGates { allow_paid: true, allow_th_free: f, allow_th_pass: p };
        let chain = build_turn_chain_with_budget(&pool, ModelTier::Balanced, &HashMap::new(), &HashSet::new(), gates);
        assert_eq!(chain.iter().map(|e| e.model.as_str()).collect::<Vec<_>>(), vec!["claude-haiku-5.5", "gpt-oss-120b"]);
    }

    #[test]
    fn config_yaml_caps_output_tokens_for_paid_and_tokenharbor() {
        let chain = vec![th("claude-haiku-5.5", true, ModelTier::Balanced)];
        let mut keys = HashMap::new();
        keys.insert("tokenharbor".to_string(), "thk_live_x".to_string());
        let yaml = render_config_yaml(&chain, "http://127.0.0.1:1/mcp", None, &keys, None);
        assert!(yaml.contains("max_tokens: 4096"));
        assert!(yaml.contains("api_key: thk_live_x"));
        let free = vec![entry("cerebras", "custom", "gpt-oss-120b")];
        assert!(!render_config_yaml(&free, "http://127.0.0.1:1/mcp", None, &keys, None).contains("max_tokens"));
    }

    #[test]
    fn budget_alerts_fire_once_per_window_threshold() {
        let now = Utc::now();
        let cfg = crate::config::FrontdoorPaidConfig::default();
        let th_off = TokenHarborStatus::default();
        assert!(budget_alert_items(&PaidBudget::compute(&cfg, 1.0, 0.1), &th_off, now).is_empty());
        let a = budget_alert_items(&PaidBudget::compute(&cfg, 4.0, 0.1), &th_off, now);
        assert_eq!(a.len(), 1);
        assert!(a[0].key.ends_with(":80") && a[0].severity == "warning");
        let b = budget_alert_items(&PaidBudget::compute(&cfg, 5.5, 0.5), &th_off, now);
        assert_eq!(b.len(), 2);
        assert!(b.iter().all(|i| i.key.ends_with(":100") && i.severity == "urgent"));
        let th_hot = TokenHarborStatus { configured: true, plan_name: Some("Pro".into()), plan_used_pct: Some(85.0), ..Default::default() };
        let c = budget_alert_items(&PaidBudget::compute(&cfg, 0.0, 0.0), &th_hot, now);
        assert_eq!(c.len(), 1);
        assert!(c[0].key.starts_with("hermes_budget:tokenharbor_plan:"));
    }

    #[test]
    fn gemini_pro_excluded_from_free_lineup_by_default() {
        let list = vec![entry("google", "gemini", "gemini-3.5-pro"), entry("google", "gemini", "gemini-3.8-flash")];
        let out = apply_free_provider_safety(list.clone(), false);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].model, "gemini-3.8-flash");
        assert_eq!(apply_free_provider_safety(list, true).len(), 2);
    }
}
