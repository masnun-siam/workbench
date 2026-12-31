use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use clap::Parser;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Parser)]
#[command(name = "workbench-server", about = "Workbench local developer command center daemon")]
pub struct CliArgs {
    #[arg(long, env = "WORKBENCH_HOST", default_value = "127.0.0.1")]
    pub host: String,

    #[arg(long, env = "WORKBENCH_PORT", default_value_t = 4173)]
    pub port: u16,

    #[arg(long, env = "WORKBENCH_DB_PATH")]
    pub db_path: Option<PathBuf>,

    #[arg(long, env = "WORKBENCH_CONFIG_PATH")]
    pub config_path: Option<PathBuf>,

    #[arg(long, env = "WORKBENCH_AUTH_TOKEN")]
    pub auth_token: Option<String>,

    #[arg(long, env = "WORKBENCH_STATIC_DIR")]
    pub static_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FrontdoorPaidConfig {
    /// Enable paid-first OpenRouter models for `balanced` and `strong` tiers (default: true when OpenRouter key is configured).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// HARD monthly OpenRouter spend cap in USD (default: 5.0). When reached, no paid entries are routed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monthly_budget_usd: Option<f64>,
    /// HARD daily (UTC day) OpenRouter spend cap in USD (default: 0.50).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daily_budget_usd: Option<f64>,
    /// Override `balanced` tier OpenRouter paid model IDs (ordered best-first).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub balanced_models: Vec<String>,
    /// Override `strong` tier OpenRouter paid model IDs (ordered best-first).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strong_models: Vec<String>,
}

/// Token Harbor routing overrides (pinned lists are still filtered to covered models + price ceiling).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TokenHarborConfig {
    /// Set to `false` to disable Token Harbor routing entirely (default: enabled when a key exists).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// Pinned `balanced` Pass-covered model slugs (best-first).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub balanced_models: Vec<String>,
    /// Pinned `strong` Pass-covered model slugs (best-first).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strong_models: Vec<String>,
}

/// Custom OpenAI-compatible endpoint that replaces the whole Hermes model chain.
/// The API key lives in `frontdoor_api_keys["custom"]`, not here.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FrontdoorCustomConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FileConfig {
    pub auth_token: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub dictation_api_keys: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub frontdoor_api_keys: BTreeMap<String, String>,
    /// API keys of the OpenAI-compatible endpoints opencode runs against, by endpoint id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agent_endpoint_api_keys: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hermes_bin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frontdoor_paid: Option<FrontdoorPaidConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokenharbor: Option<TokenHarborConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frontdoor_custom: Option<FrontdoorCustomConfig>,
    /// Allow free-tier Google Gemini Pro (`strong`) in the free lineup (default: false).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub frontdoor_allow_gemini_pro: bool,
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub db_path: PathBuf,
    pub config_path: Option<PathBuf>,
    pub static_dir: Option<PathBuf>,
    pub bearer_token: Option<String>,
}

pub fn is_local_host(host: &str) -> bool {
    matches!(host.trim(), "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

impl AppConfig {
    pub fn load(args: CliArgs) -> anyhow::Result<Self> {
        Self::load_with_home(args, None)
    }

    pub fn load_with_home(args: CliArgs, home_override: Option<&Path>) -> anyhow::Result<Self> {
        let resolve_workbench_dir = || -> anyhow::Result<PathBuf> {
            let home = match home_override {
                Some(h) => h.to_path_buf(),
                None => dirs::home_dir().context("Could not determine home directory")?,
            };
            Ok(home.join(".workbench"))
        };

        let has_explicit_db = args.db_path.is_some();
        let db_path = match args.db_path {
            Some(p) => p,
            None => resolve_workbench_dir()?.join("workbench.db"),
        };

        if let Some(parent) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Failed to create {}", parent.display()))?;
        }

        let is_local = is_local_host(&args.host);
        let explicit_token = args
            .auth_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (bearer_token, config_path) = if let Some(tok) = explicit_token {
            (Some(tok), None)
        } else if !is_local {
            let cfg_path = match args.config_path {
                Some(p) => p,
                None if has_explicit_db => db_path
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .unwrap_or_else(|| Path::new("."))
                    .join("config.toml"),
                None => resolve_workbench_dir()?.join("config.toml"),
            };

            if let Some(parent) = cfg_path.parent().filter(|p| !p.as_os_str().is_empty()) {
                std::fs::create_dir_all(parent)
                    .with_context(|| format!("Failed to create {}", parent.display()))?;
            }

            let mut cfg: FileConfig = if cfg_path.exists() {
                let raw = std::fs::read_to_string(&cfg_path)?;
                toml::from_str(&raw).unwrap_or_default()
            } else {
                FileConfig::default()
            };
            if cfg.auth_token.as_deref().unwrap_or("").is_empty() {
                let token = format!("wb_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
                cfg.auth_token = Some(token);
                let serialized = toml::to_string_pretty(&cfg)?;
                std::fs::write(&cfg_path, serialized)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(
                        &cfg_path,
                        std::fs::Permissions::from_mode(0o600),
                    );
                }
            }
            (cfg.auth_token, Some(cfg_path))
        } else {
            (None, None)
        };

        Ok(Self {
            host: args.host,
            port: args.port,
            db_path,
            config_path,
            static_dir: args.static_dir,
            bearer_token,
        })
    }

    /// Path to `config.toml` used for persisting secrets (e.g. dictation API keys).
    /// Always stays alongside `db_path` when `config_path` is not explicitly set.
    pub fn secrets_config_path(&self) -> PathBuf {
        if let Some(ref p) = self.config_path {
            return p.clone();
        }
        self.db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .join("config.toml")
    }

    /// Directory holding downloaded models (e.g. the local dictation model), next to the DB.
    pub fn models_dir(&self) -> PathBuf {
        self.db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .join("models")
    }

    pub fn read_file_config(&self) -> FileConfig {
        let path = self.secrets_config_path();
        if !path.exists() {
            return FileConfig::default();
        }
        std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| toml::from_str(&raw).ok())
            .unwrap_or_default()
    }

    pub fn write_dictation_api_key(
        &self,
        provider: &str,
        api_key: Option<&str>,
    ) -> anyhow::Result<()> {
        let path = self.secrets_config_path();
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Failed to create {}", parent.display()))?;
        }
        let mut cfg = self.read_file_config();
        match api_key.map(str::trim).filter(|s| !s.is_empty()) {
            Some(key) => {
                cfg.dictation_api_keys
                    .insert(provider.to_string(), key.to_string());
            }
            None => {
                cfg.dictation_api_keys.remove(provider);
            }
        }
        let serialized = toml::to_string_pretty(&cfg)?;
        std::fs::write(&path, serialized)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    /// Resolve a dictation provider API key from `config.toml` first, then env vars.
    /// Returns `(Option<key>, source)` where `source` is `"config"`, `"env"`, or `"none"`.
    pub fn resolve_dictation_api_key(&self, provider: &str) -> (Option<String>, &'static str) {
        let cfg = self.read_file_config();
        if let Some(key) = cfg
            .dictation_api_keys
            .get(provider)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            return (Some(key.to_string()), "config");
        }

        let env_candidates: &[&str] = match provider {
            "deepgram" => &[
                "DEEPGRAM_API_KEY",
                "WORKBENCH_DEEPGRAM_API_KEY",
                "WORKBENCH_DICTATION_API_KEY",
            ],
            "openai_compatible" => &[
                "OPENAI_API_KEY",
                "WORKBENCH_OPENAI_API_KEY",
                "WORKBENCH_DICTATION_API_KEY",
            ],
            _ => &["WORKBENCH_DICTATION_API_KEY"],
        };
        for var in env_candidates {
            if let Ok(val) = std::env::var(var) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return (Some(trimmed.to_string()), "env");
                }
            }
        }
        (None, "none")
    }

    pub fn write_frontdoor_api_key(
        &self,
        provider: &str,
        api_key: Option<&str>,
    ) -> anyhow::Result<()> {
        let mut cfg = self.read_file_config();
        match api_key.map(str::trim).filter(|s| !s.is_empty()) {
            Some(key) => {
                cfg.frontdoor_api_keys
                    .insert(provider.to_string(), key.to_string());
            }
            None => {
                cfg.frontdoor_api_keys.remove(provider);
            }
        }
        self.write_file_config(&cfg)
    }

    /// Stores (or, with an empty/None key, removes) the API key of an agent endpoint.
    pub fn write_agent_endpoint_api_key(&self, endpoint_id: &str, api_key: Option<&str>) -> anyhow::Result<()> {
        let mut cfg = self.read_file_config();
        match api_key.map(str::trim).filter(|s| !s.is_empty()) {
            Some(key) => {
                cfg.agent_endpoint_api_keys.insert(endpoint_id.to_string(), key.to_string());
            }
            None => {
                cfg.agent_endpoint_api_keys.remove(endpoint_id);
            }
        }
        self.write_file_config(&cfg)
    }

    /// All agent endpoint API keys by endpoint id (never sent to the web).
    pub fn agent_endpoint_api_keys(&self) -> BTreeMap<String, String> {
        self.read_file_config().agent_endpoint_api_keys
    }

    pub fn write_hermes_bin(&self, bin: Option<&str>) -> anyhow::Result<()> {
        let mut cfg = self.read_file_config();
        cfg.hermes_bin = bin.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        self.write_file_config(&cfg)
    }

    pub fn frontdoor_paid_config(&self) -> FrontdoorPaidConfig {
        self.read_file_config().frontdoor_paid.unwrap_or_default()
    }

    pub fn tokenharbor_config(&self) -> TokenHarborConfig {
        self.read_file_config().tokenharbor.unwrap_or_default()
    }

    pub fn frontdoor_custom_config(&self) -> FrontdoorCustomConfig {
        self.read_file_config().frontdoor_custom.unwrap_or_default()
    }

    pub fn write_frontdoor_custom_config(&self, cfg: FrontdoorCustomConfig) -> anyhow::Result<()> {
        let mut file = self.read_file_config();
        file.frontdoor_custom = Some(cfg);
        self.write_file_config(&file)
    }

    pub fn frontdoor_allow_gemini_pro(&self) -> bool {
        self.read_file_config().frontdoor_allow_gemini_pro
    }

    pub fn write_frontdoor_paid_config(&self, cfg: FrontdoorPaidConfig) -> anyhow::Result<()> {
        let mut file = self.read_file_config();
        file.frontdoor_paid = Some(cfg);
        self.write_file_config(&file)
    }

    pub fn write_tokenharbor_config(&self, cfg: TokenHarborConfig) -> anyhow::Result<()> {
        let mut file = self.read_file_config();
        file.tokenharbor = Some(cfg);
        self.write_file_config(&file)
    }

    pub fn write_frontdoor_allow_gemini_pro(&self, allow: bool) -> anyhow::Result<()> {
        let mut file = self.read_file_config();
        file.frontdoor_allow_gemini_pro = allow;
        self.write_file_config(&file)
    }

    fn write_file_config(&self, cfg: &FileConfig) -> anyhow::Result<()> {
        let path = self.secrets_config_path();
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Failed to create {}", parent.display()))?;
        }
        let serialized = toml::to_string_pretty(cfg)?;
        std::fs::write(&path, serialized)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    /// Resolve a front-door LLM provider API key from `config.toml` first, then env vars.
    /// Returns `(Option<key>, source)` where `source` is `"config"`, `"env"`, or `"none"`.
    pub fn resolve_frontdoor_api_key(&self, provider: &str) -> (Option<String>, &'static str) {
        let cfg = self.read_file_config();
        if let Some(key) = cfg
            .frontdoor_api_keys
            .get(provider)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            return (Some(key.to_string()), "config");
        }

        let env_candidates: &[&str] = match provider {
            "openrouter" => &["OPENROUTER_API_KEY"],
            "google" => &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
            "nvidia" => &["NVIDIA_API_KEY"],
            "groq" => &["GROQ_API_KEY"],
            "cerebras" => &["CEREBRAS_API_KEY"],
            "tokenharbor" => &["TOKENHARBOR_API_KEY"],
            "custom" => &["WORKBENCH_FRONTDOOR_CUSTOM_API_KEY"],
            _ => &[],
        };
        for var in env_candidates {
            if let Ok(val) = std::env::var(var) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return (Some(trimmed.to_string()), "env");
                }
            }
        }
        (None, "none")
    }

    /// Resolve the `hermes` binary path from `config.toml`, `WORKBENCH_HERMES_BIN`, `PATH`, or `~/.local/bin/hermes`.
    pub fn resolve_hermes_bin(&self) -> Option<PathBuf> {
        let cfg = self.read_file_config();
        if let Some(bin) = cfg.hermes_bin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(bin);
            if p.is_file() {
                return Some(p);
            }
        }
        if let Ok(bin) = std::env::var("WORKBENCH_HERMES_BIN") {
            let trimmed = bin.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let candidate = dir.join("hermes");
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        if let Some(home) = dirs::home_dir() {
            let local = home.join(".local/bin/hermes");
            if local.is_file() {
                return Some(local);
            }
        }
        None
    }
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() >= 8 {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("••••{tail}")
    } else if !chars.is_empty() {
        "••••".to_string()
    } else {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn base_args(host: &str) -> CliArgs {
        CliArgs {
            host: host.to_string(),
            port: 14173,
            db_path: None,
            config_path: None,
            auth_token: None,
            static_dir: None,
        }
    }

    #[test]
    fn recognizes_local_hosts_including_ipv6() {
        assert!(is_local_host("127.0.0.1"));
        assert!(is_local_host("localhost"));
        assert!(is_local_host("::1"));
        assert!(is_local_host("[::1]"));
        assert!(!is_local_host("0.0.0.0"));
        assert!(!is_local_host("100.64.0.1"));
    }

    #[test]
    fn explicit_paths_and_auth_token_never_touch_home_workbench() {
        let fake_home = TempDir::new().unwrap();
        let iso = TempDir::new().unwrap();
        let db = iso.path().join("iso.db");
        let cfg = iso.path().join("iso.toml");

        // Local bind with explicit db_path & config_path
        let mut args1 = base_args("127.0.0.1");
        args1.db_path = Some(db.clone());
        args1.config_path = Some(cfg.clone());
        let loaded1 = AppConfig::load_with_home(args1, Some(fake_home.path())).unwrap();
        assert!(loaded1.bearer_token.is_none());
        assert!(!fake_home.path().join(".workbench").exists());
        assert!(!cfg.exists());

        // IPv6 local bind with explicit db_path
        let mut args2 = base_args("::1");
        args2.db_path = Some(db.clone());
        let loaded2 = AppConfig::load_with_home(args2, Some(fake_home.path())).unwrap();
        assert!(loaded2.bearer_token.is_none());
        assert!(!fake_home.path().join(".workbench").exists());

        // Remote bind with explicit config_path creates config at explicit path only
        let mut args3 = base_args("0.0.0.0");
        args3.db_path = Some(db.clone());
        args3.config_path = Some(cfg.clone());
        let loaded3 = AppConfig::load_with_home(args3, Some(fake_home.path())).unwrap();
        assert!(loaded3.bearer_token.as_deref().unwrap().starts_with("wb_"));
        assert_eq!(loaded3.config_path.as_deref(), Some(cfg.as_path()));
        assert!(cfg.exists());
        assert!(!fake_home.path().join(".workbench").exists());

        // Explicit --auth-token skips config file and ~/.workbench entirely
        let mut args4 = base_args("0.0.0.0");
        args4.db_path = Some(db.clone());
        args4.auth_token = Some("wb_explicit_tok".to_string());
        let loaded4 = AppConfig::load_with_home(args4, Some(fake_home.path())).unwrap();
        assert_eq!(loaded4.bearer_token.as_deref(), Some("wb_explicit_tok"));
        assert!(loaded4.config_path.is_none());
        assert!(!fake_home.path().join(".workbench").exists());
    }

    #[test]
    fn default_omitted_paths_preserve_workbench_home_behavior() {
        let fake_home = TempDir::new().unwrap();
        let args = base_args("0.0.0.0");
        let loaded = AppConfig::load_with_home(args, Some(fake_home.path())).unwrap();
        let expected_dir = fake_home.path().join(".workbench");
        assert_eq!(loaded.db_path, expected_dir.join("workbench.db"));
        assert_eq!(
            loaded.config_path.as_deref(),
            Some(expected_dir.join("config.toml").as_path())
        );
        assert!(expected_dir.join("config.toml").exists());
        let tok = loaded.bearer_token.unwrap();
        assert!(tok.starts_with("wb_"));

        // Second load reuses persisted token
        let loaded2 =
            AppConfig::load_with_home(base_args("0.0.0.0"), Some(fake_home.path())).unwrap();
        assert_eq!(loaded2.bearer_token.as_deref(), Some(tok.as_str()));
    }
}
