//! cc-profile accounts as agents: engine id `claude:<profile>` runs Claude Code as that account.
//!
//! `cc-profile` keeps one Claude config folder per account in `~/.claude-profiles/<profile>`. A
//! profile shares the Claude adapter; only the launch command and the transcript folder differ.
//! Profiles live on this machine, so they are refused on other hosts.

use std::path::{Path, PathBuf};

/// Names cc-profile itself reserves for its commands; it cannot launch them.
const RESERVED: [&str; 3] = ["add", "edit", "delete"];

fn root() -> Option<PathBuf> {
    match std::env::var_os("CC_PROFILE_ROOT").filter(|v| !v.is_empty()) {
        Some(v) => Some(PathBuf::from(v)),
        None => Some(dirs::home_dir()?.join(".claude-profiles")),
    }
}

/// cc-profile's own naming rule.
fn valid_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        && !RESERVED.contains(&name)
}

/// The profile an engine id names, if it is one (`claude:box` gives `box`).
pub fn profile_of(engine: &str) -> Option<&str> {
    engine.strip_prefix("claude:").filter(|n| valid_name(n))
}

/// The adapter id behind an engine id: `claude` for every profile.
pub fn base_engine(engine: &str) -> &str {
    if profile_of(engine).is_some() {
        "claude"
    } else {
        engine
    }
}

fn exists_in(root: &Path, name: &str) -> bool {
    // A symlinked profile folder is refused by cc-profile too.
    std::fs::symlink_metadata(root.join(name)).is_ok_and(|m| m.is_dir())
}

/// True when the engine id names a profile that is set up on this machine.
pub fn exists(engine: &str) -> bool {
    matches!((root(), profile_of(engine)), (Some(r), Some(p)) if exists_in(&r, p))
}

fn list_in(root: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    let mut out: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| valid_name(n) && exists_in(root, n))
        .collect();
    out.sort();
    out
}

/// Launchable profile names, sorted.
pub fn list() -> Vec<String> {
    root().map(|r| list_in(&r)).unwrap_or_default()
}

/// The Claude config folder an engine uses (`~/.claude`, or the profile's own).
pub fn config_dir(engine: &str) -> Option<PathBuf> {
    match profile_of(engine) {
        Some(p) => Some(root()?.join(p)),
        None => Some(dirs::home_dir()?.join(".claude")),
    }
}

/// Base URL of a profile with a custom endpoint.
pub fn endpoint_url(engine: &str) -> Option<String> {
    let raw = std::fs::read_to_string(root()?.join(profile_of(engine)?).join("endpoint.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    v.pointer("/env/ANTHROPIC_BASE_URL")?.as_str().map(|s| s.trim_end_matches('/').to_string())
}

/// Turns a `claude ...` command into `cc-profile <profile> ...` for a profile engine; any other
/// engine's command is left alone.
pub fn wrap(engine: &str, argv: &mut Vec<String>, env: &mut Vec<(String, String)>) {
    let Some(p) = profile_of(engine) else { return };
    if argv.first().is_some_and(|a| a == "claude") {
        argv.splice(0..1, ["cc-profile".to_string(), p.to_string()]);
        // cc-profile prepends these flags; a shell default such as --dangerously-skip-permissions
        // must not override the permission mode picked here.
        env.push(("CC_CLAUDE_ARGS".to_string(), String::new()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_cc_profile() {
        assert_eq!(profile_of("claude:box"), Some("box"));
        for bad in ["claude", "claude:", "claude:add", "claude:../x", "claude:-p", "claude:a b", "qwen:box"] {
            assert_eq!(profile_of(bad), None, "{bad}");
        }
        assert_eq!(base_engine("claude:box"), "claude");
        assert_eq!(base_engine("qwen"), "qwen");
    }

    #[test]
    fn lists_only_launchable_folders() {
        let tmp = tempfile::TempDir::new().unwrap();
        for d in ["work", "box", "add", ".hidden"] {
            std::fs::create_dir(tmp.path().join(d)).unwrap();
        }
        std::fs::write(tmp.path().join("file"), "").unwrap();
        std::os::unix::fs::symlink(tmp.path().join("box"), tmp.path().join("link")).unwrap();
        assert_eq!(list_in(tmp.path()), ["box", "work"]);
    }

    #[test]
    fn wrap_swaps_the_binary_and_clears_inherited_flags() {
        let mut argv = vec!["claude".to_string(), "--resume".into(), "s".into()];
        let mut env = vec![];
        wrap("claude", &mut argv, &mut env);
        assert_eq!((argv[0].as_str(), env.len()), ("claude", 0));
        wrap("claude:box", &mut argv, &mut env);
        assert_eq!(argv, ["cc-profile", "box", "--resume", "s"]);
        assert_eq!(env, [("CC_CLAUDE_ARGS".to_string(), String::new())]);
    }
}
