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
    tools.extend(["hc", "gh", "slackcli", "obsidian", "vibexp", "tsk", "jev", "ketch"]);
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
}
