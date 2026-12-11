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
pub struct FileConfig {
    pub auth_token: Option<String>,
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
