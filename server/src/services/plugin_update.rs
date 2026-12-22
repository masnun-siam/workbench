//! Version check and update of the globally installed (user scope) blubird plugin, marketplace
//! `agentic-workflow`, through the `claude plugin` CLI. Per-project entries in
//! `installed_plugins.json` are ignored: sessions in those projects load the global version.
//!
//! An update downloads a new version directory; sessions already running keep the old one.

use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use semver::Version;
use serde::Serialize;
use serde_json::Value;
use tokio::{process::Command, sync::Mutex};

const MARKETPLACE: &str = "agentic-workflow";
const PLUGIN_ID: &str = "blubird@agentic-workflow";
/// How long a marketplace refresh (a git pull) is reused before a page view triggers another.
const CHECK_TTL: Duration = Duration::from_secs(30 * 60);
/// The CLI gives its own git pull 120s.
const TIMEOUT: Duration = Duration::from_secs(150);

#[derive(Debug, Serialize)]
pub struct PluginStatus {
    /// None when blubird is not installed for the user.
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    /// The last marketplace refresh failed: `latest_version` may be old.
    pub check_error: Option<String>,
}

struct Check {
    at: Instant,
    error: Option<String>,
}

/// Last marketplace refresh. Held across CLI calls so checks and updates never overlap.
static LAST_CHECK: Mutex<Option<Check>> = Mutex::const_new(None);

fn is_older(version: &str, latest: &str) -> bool {
    let parse = |v: &str| Version::parse(v.trim().trim_start_matches('v')).ok();
    matches!((parse(version), parse(latest)), (Some(v), Some(l)) if v < l)
}

fn read_json(path: PathBuf) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Reads the marketplace clone and the user's install from disk.
fn read_status(home: &Path, check_error: Option<String>) -> PluginStatus {
    let plugins = home.join(".claude/plugins");
    let version = |v: &Value| v["version"].as_str().map(str::to_string);
    let latest_version = read_json(plugins.join("marketplaces").join(MARKETPLACE).join(".claude-plugin/plugin.json"))
        .as_ref()
        .and_then(version);
    let installed = read_json(plugins.join("installed_plugins.json")).unwrap_or_default();
    let installed_version = installed["plugins"][PLUGIN_ID]
        .as_array()
        .and_then(|a| a.iter().find(|e| e["scope"] == "user"))
        .and_then(version);
    PluginStatus {
        update_available: matches!((&installed_version, &latest_version), (Some(i), Some(l)) if is_older(i, l)),
        installed_version,
        latest_version,
        check_error,
    }
}

/// The CLI's `--json` result is the last JSON line on stdout; `outcome` says how it went.
fn parse_result(success: bool, stdout: &str, stderr: &str) -> Result<(), String> {
    let result = stdout.lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok().filter(Value::is_object));
    let outcome = result.as_ref().and_then(|r| r["outcome"].as_str());
    if success && outcome.is_none_or(|o| o == "ok") {
        return Ok(());
    }
    let message = result
        .as_ref()
        .and_then(|r| r["message"].as_str())
        .or_else(|| stderr.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("claude plugin command failed");
    Err(message.trim().to_string())
}

async fn claude_plugin(home: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd = Command::new("claude");
    cmd.arg("plugin")
        .args(args)
        .arg("--json")
        .current_dir(home)
        .env("HOME", home)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(TIMEOUT, cmd.output())
        .await
        .map_err(|_| format!("claude plugin timed out after {}s", TIMEOUT.as_secs()))?
        .map_err(|e| format!("failed to run claude: {e}"))?;
    parse_result(
        output.status.success(),
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
    )
}

async fn refresh_marketplace(home: &Path) -> Check {
    let error = claude_plugin(home, &["marketplace", "update", MARKETPLACE]).await.err();
    if let Some(e) = &error {
        tracing::warn!(error = %e, "blubird plugin version check failed");
    }
    Check { at: Instant::now(), error }
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "no home directory".to_string())
}

/// Current versions; pulls the marketplace first when `force`d or the last pull is old.
pub async fn status(force: bool) -> Result<PluginStatus, String> {
    let home = home()?;
    let mut last = LAST_CHECK.lock().await;
    // Nothing installed: nothing to check.
    if read_status(&home, None).installed_version.is_none() {
        return Ok(read_status(&home, None));
    }
    if force || last.as_ref().is_none_or(|c| c.at.elapsed() > CHECK_TTL) {
        *last = Some(refresh_marketplace(&home).await);
    }
    Ok(read_status(&home, last.as_ref().and_then(|c| c.error.clone())))
}

/// Pulls the marketplace and updates the global install when it is behind.
pub async fn update() -> Result<PluginStatus, String> {
    let home = home()?;
    let mut last = LAST_CHECK.lock().await;
    let check = refresh_marketplace(&home).await;
    let error = check.error.clone();
    *last = Some(check);
    if let Some(e) = error {
        return Err(format!("Could not fetch the latest blubird version: {e}"));
    }
    if read_status(&home, None).update_available {
        claude_plugin(&home, &["update", PLUGIN_ID, "--scope", "user"]).await?;
    }
    Ok(read_status(&home, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write(path: PathBuf, v: Value) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, v.to_string()).unwrap();
    }

    #[test]
    fn compares_semver_not_text() {
        assert!(is_older("1.9.0", "1.10.0"));
        assert!(!is_older("1.10.0", "1.10.0"));
        assert!(!is_older("1.11.0", "1.10.0"));
        assert!(!is_older("abc123", "1.10.0"));
    }

    #[test]
    fn status_reads_only_the_global_install() {
        let tmp = tempfile::tempdir().unwrap();
        let plugins = tmp.path().join(".claude/plugins");
        write(plugins.join("marketplaces/agentic-workflow/.claude-plugin/plugin.json"), json!({"version": "1.10.0"}));
        let installed = |user: &str| {
            write(
                plugins.join("installed_plugins.json"),
                json!({"plugins": {PLUGIN_ID: [
                    {"scope": "project", "version": "0.23.0", "projectPath": "/p"},
                    {"scope": "user", "version": user},
                ]}}),
            )
        };
        installed("1.10.0");
        let s = read_status(tmp.path(), None);
        assert_eq!(s.installed_version.as_deref(), Some("1.10.0"));
        assert!(!s.update_available);
        installed("1.9.0");
        assert!(read_status(tmp.path(), None).update_available);
    }

    #[test]
    fn status_without_plugins_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let s = read_status(tmp.path(), None);
        assert!(!s.update_available && s.installed_version.is_none() && s.latest_version.is_none());
    }

    #[test]
    fn parses_cli_results() {
        assert!(parse_result(true, "{\"outcome\":\"ok\",\"message\":\"done\"}\n", "").is_ok());
        let failed = "{\"outcome\":\"failed\",\"message\":\"Plugin not found\"}";
        assert_eq!(parse_result(false, failed, "x").unwrap_err(), "Plugin not found");
        assert_eq!(parse_result(false, "", "boom\n\n").unwrap_err(), "boom");
    }
}
