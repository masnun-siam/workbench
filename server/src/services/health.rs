use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::models::{BrewPackage, CliToolStatus};

/// How long a `brew outdated` answer is reused before it is asked again.
const OUTDATED_TTL: Duration = Duration::from_secs(60 * 60);
/// `brew update` can hang on a slow network; Re-check gives up on it after this.
const BREW_UPDATE_TIMEOUT: Duration = Duration::from_secs(90);

/// One `brew outdated` entry, keyed in the cache by formula name or cask token.
#[derive(Debug, Clone)]
struct Outdated {
    latest: String,
    pinned: bool,
}

struct OutdatedCache {
    at: Instant,
    entries: HashMap<String, Outdated>,
    /// Canonical install paths of the tools seen at `at`: an upgrade moves the
    /// Cellar/Caskroom version folder, which invalidates the cache on the next poll.
    paths: HashMap<String, String>,
}

static CACHE: OnceLock<Mutex<Option<OutdatedCache>>> = OnceLock::new();

/// Probes every CLI Workbench depends on. With `refresh`, runs `brew update`
/// first and ignores the cached `brew outdated` answer (Settings › Re-check).
pub async fn check_cli_tools(refresh: bool) -> Vec<CliToolStatus> {
    let mut tools: Vec<&'static str> = super::adapters::all().iter().map(|a| a.binary()).collect();
    tools.extend(["hc", "gh", "slackcli", "obsidian", "vibexp", "tsk", "jev", "ketch", "amail"]);
    let mut handles = Vec::with_capacity(tools.len());

    for name in tools {
        handles.push(tokio::spawn(async move { probe_tool(name).await }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }

    let installed: HashMap<String, String> = out
        .iter()
        .filter_map(|t| Some((t.name.clone(), t.brew.as_ref()?.install_path.clone())))
        .collect();
    if installed.is_empty() {
        return out;
    }

    if let Some(outdated) = outdated_packages(refresh, &installed).await {
        for tool in &mut out {
            let Some(pkg) = tool.brew.as_mut() else { continue };
            if let Some(o) = outdated.get(&pkg.name) {
                pkg.latest_version = Some(o.latest.clone());
                pkg.pinned = o.pinned;
            }
        }
    }
    out
}

async fn outdated_packages(refresh: bool, installed: &HashMap<String, String>) -> Option<HashMap<String, Outdated>> {
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().await;
    if !refresh {
        if let Some(c) = guard.as_ref() {
            if c.at.elapsed() < OUTDATED_TTL && &c.paths == installed {
                return Some(c.entries.clone());
            }
        }
    }

    let brew = brew_bin()?;
    if refresh {
        let update = Command::new(&brew).arg("update").arg("--quiet").output();
        if tokio::time::timeout(BREW_UPDATE_TIMEOUT, update).await.is_err() {
            tracing::warn!("brew update timed out; using the local index");
        }
    }
    let entries = run_brew_outdated(&brew).await?;
    *guard = Some(OutdatedCache {
        at: Instant::now(),
        entries: entries.clone(),
        paths: installed.clone(),
    });
    Some(entries)
}

#[derive(Deserialize)]
struct OutdatedJson {
    #[serde(default)]
    formulae: Vec<OutdatedFormula>,
    #[serde(default)]
    casks: Vec<OutdatedCask>,
}

#[derive(Deserialize)]
struct OutdatedFormula {
    name: String,
    current_version: String,
    #[serde(default)]
    pinned: bool,
}

#[derive(Deserialize)]
struct OutdatedCask {
    name: String,
    current_version: String,
}

async fn run_brew_outdated(brew: &str) -> Option<HashMap<String, Outdated>> {
    let out = Command::new(brew)
        .args(["outdated", "--json=v2"])
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .output()
        .await
        .ok()?;
    // brew exits non-zero when something is outdated; only the JSON matters.
    parse_outdated(&String::from_utf8_lossy(&out.stdout))
}

fn parse_outdated(json: &str) -> Option<HashMap<String, Outdated>> {
    let parsed: OutdatedJson = serde_json::from_str(json).ok()?;
    // Tap packages come back as `owner/tap/name`; the install path only knows `name`.
    let short = |n: &str| n.rsplit('/').next().unwrap_or(n).to_string();
    let mut map = HashMap::new();
    for f in parsed.formulae {
        map.insert(short(&f.name), Outdated { latest: f.current_version, pinned: f.pinned });
    }
    for c in parsed.casks {
        map.insert(short(&c.name), Outdated { latest: c.current_version, pinned: false });
    }
    Some(map)
}

fn brew_bin() -> Option<String> {
    ["/opt/homebrew/bin/brew", "/usr/local/bin/brew", "/home/linuxbrew/.linuxbrew/bin/brew"]
        .into_iter()
        .find(|p| Path::new(p).exists())
        .map(str::to_string)
}

/// Which brew package installed a binary, from where its PATH symlink resolves:
/// `.../Cellar/<formula>/<version>/...` or `.../Caskroom/<cask>/<version>/...`.
fn brew_package(canonical: &str) -> Option<BrewPackage> {
    let parts: Vec<&str> = canonical.split('/').collect();
    let idx = parts.iter().position(|p| *p == "Cellar" || *p == "Caskroom")?;
    let name = parts.get(idx + 1).filter(|s| !s.is_empty())?;
    let version = parts.get(idx + 2).filter(|s| !s.is_empty())?;
    Some(BrewPackage {
        name: name.to_string(),
        cask: parts[idx] == "Caskroom",
        installed_version: version.to_string(),
        latest_version: None,
        pinned: false,
        install_path: parts[..=idx + 2].join("/"),
    })
}

async fn probe_tool(name: &str) -> CliToolStatus {
    if name == "amail" && !super::amail::available() {
        return CliToolStatus {
            name: name.to_string(),
            available: false,
            path: None,
            version: None,
            brew: None,
            reason: Some(super::amail::MACOS_ONLY.to_string()),
        };
    }
    let which_out = Command::new("which").arg(name).output().await;
    let path = match which_out {
        Ok(o) if o.status.success() => {
            let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if p.is_empty() {
                None
            } else {
                Some(p)
            }
        }
        _ => None,
    };

    let Some(path) = path else {
        return CliToolStatus {
            name: name.to_string(),
            available: false,
            path: None,
            version: None,
            brew: None,
            reason: None,
        };
    };

    let brew = std::fs::canonicalize(&path)
        .ok()
        .and_then(|p| brew_package(&p.to_string_lossy()));

    let ver_flag = if name == "obsidian" { "--help" } else { "--version" };
    let version = Command::new(name)
        .arg(ver_flag)
        .output()
        .await
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty() && name != "obsidian");

    CliToolStatus {
        name: name.to_string(),
        available: true,
        path: Some(path),
        version,
        brew,
        reason: None,
    }
}

// ---------- slackcli health ----------

const SLACKCLI_TTL: Duration = Duration::from_secs(10 * 60);
const SLACKCLI_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct SlackcliHealth {
    pub installed: bool,
    pub version: Option<String>,
    /// None while unknown (not installed, timed out).
    pub auth_ok: Option<bool>,
    pub workspace_name: Option<String>,
    pub user_id: Option<String>,
    pub auth_type: Option<String>,
    /// None: could not check (offline).
    pub update_available: Option<bool>,
    pub latest_version: Option<String>,
}

static SLACKCLI_CACHE: OnceLock<Mutex<Option<(Instant, SlackcliHealth)>>> = OnceLock::new();

fn slackcli_cache() -> &'static Mutex<Option<(Instant, SlackcliHealth)>> {
    SLACKCLI_CACHE.get_or_init(|| Mutex::new(None))
}

/// Drops the cached answer (the workspace changed).
pub async fn reset_slackcli_cache() {
    *slackcli_cache().lock().await = None;
}

/// Cached (10 min) slackcli status; spawns slackcli only when the cache is cold.
pub async fn slackcli_health() -> SlackcliHealth {
    let mut guard = slackcli_cache().lock().await;
    if let Some((at, h)) = guard.as_ref() {
        if at.elapsed() < SLACKCLI_TTL {
            return h.clone();
        }
    }
    let h = probe_slackcli("slackcli", SLACKCLI_TIMEOUT).await;
    *guard = Some((Instant::now(), h.clone()));
    h
}

async fn run_slackcli_text(program: &str, args: &[&str], limit: Duration) -> Option<(bool, String)> {
    let run = super::slack::slackcli_command(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(limit, run).await.ok()?.ok()?;
    Some((out.status.success(), String::from_utf8_lossy(&out.stdout).to_string()))
}

pub async fn probe_slackcli(program: &str, limit: Duration) -> SlackcliHealth {
    let Some((true, ver)) = run_slackcli_text(program, &["--version"], limit).await else {
        return SlackcliHealth::default();
    };
    let mut h = SlackcliHealth { installed: true, version: ver.lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()), ..Default::default() };
    let (who, upd) = tokio::join!(
        run_slackcli_text(program, &["auth", "whoami", "--json"], limit),
        run_slackcli_text(program, &["update", "check"], limit)
    );
    // whoami prints its JSON even when it exits 1, so parse stdout regardless of the exit code.
    if let Some((_, out)) = who {
        parse_whoami(&out, &mut h);
    }
    if let Some((_, out)) = upd {
        let (avail, latest) = parse_update_check(&out);
        h.update_available = avail;
        h.latest_version = latest;
    }
    h
}

/// `auth whoami --json` (`{status, workspace_name, user_id, auth_type, ...}`): keeps no email.
pub fn parse_whoami(stdout: &str, h: &mut SlackcliHealth) {
    let Some(v) = super::slack::extract_json_block(stdout) else { return };
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string).filter(|x| !x.is_empty());
    h.auth_ok = Some(v.get("status").and_then(|x| x.as_str()) == Some("ok"));
    h.workspace_name = s("workspace_name");
    h.user_id = s("user_id");
    h.auth_type = s("auth_type");
}

fn version_tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter(|t| t.matches('.').count() == 2 && t.split('.').all(|p| !p.is_empty()))
        .map(str::to_string)
        .collect()
}

/// `slackcli update check` text. Returns (update_available, latest_version); `None` availability
/// when GitHub could not be reached ("Unable to check for updates").
pub fn parse_update_check(text: &str) -> (Option<bool>, Option<String>) {
    let lower = text.to_lowercase();
    if lower.contains("unable to check") {
        return (None, None);
    }
    if lower.contains("latest version") && (lower.contains("you are on") || lower.contains("up to date")) {
        return (Some(false), None);
    }
    let current = text
        .lines()
        .find(|l| l.to_lowercase().contains("current version"))
        .and_then(|l| version_tokens(l).into_iter().next());
    let latest = text
        .lines()
        .filter(|l| !l.to_lowercase().contains("current version"))
        .flat_map(version_tokens)
        .next();
    match (&current, &latest) {
        (Some(c), Some(l)) if c != l => (Some(true), latest),
        (_, Some(_)) if lower.contains("update available") || lower.contains("new version") => (Some(true), latest),
        _ => (None, None),
    }
}

/// Attention item when the stored Slack login no longer works. Uses the cached probe; fail soft.
pub async fn slack_auth_attention_items() -> Vec<crate::services::attention::AttentionItem> {
    // Unit tests must not talk to the real slackcli.
    if cfg!(test) {
        return Vec::new();
    }
    let h = slackcli_health().await;
    if h.installed && h.auth_ok == Some(false) {
        vec![slack_auth_item()]
    } else {
        Vec::new()
    }
}

fn slack_auth_item() -> crate::services::attention::AttentionItem {
    crate::services::attention::AttentionItem {
        key: "slack_auth".to_string(),
        kind: "slack_auth".to_string(),
        severity: "warning".to_string(),
        notify: false,
        title: "Slack login expired: run slackcli auth login-auto".to_string(),
        subtitle: "Slack features in Workbench are failing until you sign in again".to_string(),
        timestamp: chrono::Utc::now().to_rfc3339(),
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brew_package_reads_formula_from_cellar_path() {
        let p = brew_package("/opt/homebrew/Cellar/gh/2.106.1/bin/gh").unwrap();
        assert_eq!(p.name, "gh");
        assert!(!p.cask);
        assert_eq!(p.installed_version, "2.106.1");
        assert_eq!(p.install_path, "/opt/homebrew/Cellar/gh/2.106.1");
    }

    #[test]
    fn brew_package_reads_cask_from_caskroom_path() {
        let p = brew_package(
            "/opt/homebrew/Caskroom/antigravity-cli/1.5.20,6722198040346624/.homebrew-command-wrappers/agy",
        )
        .unwrap();
        assert_eq!(p.name, "antigravity-cli");
        assert!(p.cask);
        assert_eq!(p.installed_version, "1.5.20,6722198040346624");
    }

    #[test]
    fn brew_package_ignores_non_brew_paths() {
        assert!(brew_package("/Users/me/.local/share/herdr-core/active/herdr-core").is_none());
        assert!(brew_package("/Applications/Obsidian.app/Contents/MacOS/obsidian-cli").is_none());
    }

    #[test]
    fn parse_outdated_reads_formulae_and_casks() {
        let json = r#"{"formulae":[{"name":"gh","installed_versions":["2.106.1"],"current_version":"2.107.0","pinned":false,"pinned_version":null},
            {"name":"shaharia-lab/tap/jev","installed_versions":["0.2.1"],"current_version":"0.3.0","pinned":true,"pinned_version":"0.2.1"}],
            "casks":[{"name":"antigravity-cli","installed_versions":["1.5.20"],"current_version":"1.6.0"}]}"#;
        let m = parse_outdated(json).unwrap();
        assert_eq!(m["gh"].latest, "2.107.0");
        assert!(!m["gh"].pinned);
        assert!(m["jev"].pinned);
        assert_eq!(m["antigravity-cli"].latest, "1.6.0");
    }

    #[test]
    fn parse_outdated_rejects_garbage() {
        assert!(parse_outdated("Error: not json").is_none());
    }

    #[test]
    fn whoami_parses_ok_and_drops_email() {
        let mut h = SlackcliHealth::default();
        parse_whoami("status line\n{\"status\":\"ok\",\"workspace_name\":\"Acme\",\"user_id\":\"U1\",\"user\":\"me\",\"email\":\"a@b.c\",\"auth_type\":\"browser\"}", &mut h);
        assert_eq!((h.auth_ok, h.workspace_name.as_deref(), h.user_id.as_deref(), h.auth_type.as_deref()), (Some(true), Some("Acme"), Some("U1"), Some("browser")));
        assert!(!format!("{h:?}").contains("a@b.c"));
        let mut bad = SlackcliHealth::default();
        parse_whoami("{\"status\":\"invalid_auth\",\"workspace_name\":\"Acme\"}", &mut bad);
        assert_eq!(bad.auth_ok, Some(false));
        let mut none = SlackcliHealth::default();
        parse_whoami("garbage", &mut none);
        assert_eq!(none.auth_ok, None);
    }

    #[test]
    fn update_check_text() {
        assert_eq!(parse_update_check("Current version: v0.21.0\nYou are on the latest version!"), (Some(false), None));
        assert_eq!(parse_update_check("Unable to check for updates\nYou are on the latest version!"), (None, None));
        assert_eq!(
            parse_update_check("Current version: v0.21.0\nLatest version: v0.22.1\nRun slackcli update"),
            (Some(true), Some("0.22.1".to_string()))
        );
        assert_eq!(parse_update_check(""), (None, None));
    }

    #[test]
    fn slack_auth_item_shape() {
        let i = slack_auth_item();
        assert_eq!((i.kind.as_str(), i.severity.as_str()), ("slack_auth", "warning"));
        assert_eq!(i.title, "Slack login expired: run slackcli auth login-auto");
    }
}
