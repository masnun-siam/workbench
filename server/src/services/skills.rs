use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use semver::Version;
use serde::Deserialize;

use crate::models::SkillInfo;

#[derive(Debug, Deserialize, Default)]
struct RawFrontmatter {
    name: Option<String>,
    description: Option<String>,
    #[serde(rename = "argument-hint")]
    argument_hint: Option<String>,
}

pub fn discover_skills() -> Vec<SkillInfo> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let skills = discover_skills_from_roots(&skill_roots(&home));
    let commands = discover_commands_from_roots(&command_roots(&home));
    merge_skills_and_commands(skills, commands)
}

#[derive(Debug, Clone)]
pub struct SkillRoot {
    pub namespace: String,
    pub path: PathBuf,
}

/// The one skill source: the Claude plugin cache and `~/.claude/skills`. Agents without native
/// skills (agy, opencode) get them inline from these same files (see `adapters::skill_inline`).
pub fn skill_roots(home: &Path) -> Vec<SkillRoot> {
    let mut roots = Vec::new();

    // 1. Latest semver blubird plugin in the Claude plugin cache
    let blubird_cache = home.join(".claude/plugins/cache/agentic-workflow/blubird");
    if let Some(latest_dir) = pick_latest_semver_dir(&blubird_cache) {
        let skills_dir = latest_dir.join("skills");
        if skills_dir.is_dir() {
            roots.push(SkillRoot {
                namespace: "blubird".to_string(),
                path: skills_dir,
            });
        }
    }

    // 2. Personal / workflow skills
    let claude_skills = home.join(".claude/skills");
    if claude_skills.is_dir() {
        roots.push(SkillRoot {
            namespace: "workflow".to_string(),
            path: claude_skills,
        });
    }

    // 3. VibeXP skills
    let vibexp_cache = home.join(".claude/plugins/cache/vibexp/vibexp");
    if let Some(latest_dir) = pick_latest_semver_dir(&vibexp_cache) {
        let skills_dir = latest_dir.join("skills");
        if skills_dir.is_dir() {
            roots.push(SkillRoot {
                namespace: "vibexp".to_string(),
                path: skills_dir,
            });
        }
    }

    roots
}

/// Slash-command sources: `~/.claude/commands` plus the `commands` dir of every enabled plugin
/// that declares an install path. Missing or unparseable files are silently skipped.
pub fn command_roots(home: &Path) -> Vec<SkillRoot> {
    let mut roots = Vec::new();

    let claude_commands = home.join(".claude/commands");
    if claude_commands.is_dir() {
        roots.push(SkillRoot {
            namespace: "claude".to_string(),
            path: claude_commands,
        });
    }

    let settings_raw = match std::fs::read_to_string(home.join(".claude/settings.json")) {
        Ok(raw) => raw,
        Err(_) => return roots,
    };
    let settings: serde_json::Value = match serde_json::from_str(&settings_raw) {
        Ok(value) => value,
        Err(_) => return roots,
    };
    let Some(enabled) = settings.get("enabledPlugins").and_then(|v| v.as_object()) else {
        return roots;
    };

    let mut enabled_keys: Vec<&str> = enabled
        .iter()
        .filter(|(_, v)| v.as_bool() == Some(true))
        .map(|(k, _)| k.as_str())
        .collect();
    enabled_keys.sort_unstable();

    let installed_raw =
        match std::fs::read_to_string(home.join(".claude/plugins/installed_plugins.json")) {
            Ok(raw) => raw,
            Err(_) => return roots,
        };
    let installed: serde_json::Value = match serde_json::from_str(&installed_raw) {
        Ok(value) => value,
        Err(_) => return roots,
    };
    let Some(plugins) = installed.get("plugins").and_then(|v| v.as_object()) else {
        return roots;
    };

    for key in enabled_keys {
        let Some(arr) = plugins.get(key).and_then(|v| v.as_array()) else {
            continue;
        };
        let Some(install_path) = arr
            .first()
            .and_then(|entry| entry.get("installPath"))
            .and_then(|v| v.as_str())
        else {
            continue;
        };
        let commands_dir = PathBuf::from(install_path).join("commands");
        if !commands_dir.is_dir() {
            continue;
        }
        let namespace = match key.split_once('@') {
            Some((plugin, _)) => plugin.to_string(),
            None => key.to_string(),
        };
        roots.push(SkillRoot {
            namespace,
            path: commands_dir,
        });
    }

    roots
}

pub fn pick_latest_semver_dir(parent: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(parent).ok()?;
    let mut best: Option<(Version, PathBuf)> = None;
    let mut fallback: Option<(String, PathBuf)> = None;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if let Ok(ver) = Version::parse(dir_name.trim_start_matches('v')) {
            if best.as_ref().is_none_or(|(b, _)| &ver > b) {
                best = Some((ver, path));
            }
        } else if fallback.as_ref().is_none_or(|(f, _)| &dir_name > f) {
            fallback = Some((dir_name, path));
        }
    }

    best.map(|(_, p)| p).or_else(|| fallback.map(|(_, p)| p))
}

pub fn discover_skills_from_roots(roots: &[SkillRoot]) -> Vec<SkillInfo> {
    let mut by_id: HashMap<String, SkillInfo> = HashMap::new();

    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root.path) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir_path = entry.path();
            if !dir_path.is_dir() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            if dir_name.starts_with('.') || dir_name.ends_with("-workspace") {
                continue;
            }
            let skill_md = dir_path.join("SKILL.md");
            if !skill_md.is_file() {
                continue;
            }
            let Ok(content) = std::fs::read_to_string(&skill_md) else {
                continue;
            };
            let Some(skill) = parse_skill_md(&root.namespace, &dir_name, &skill_md, &content)
            else {
                continue;
            };
            by_id.entry(skill.id.clone()).or_insert(skill);
        }
    }

    let mut list: Vec<SkillInfo> = by_id.into_values().collect();
    sort_skill_list(&mut list);
    list
}

/// Claude Code custom slash commands. `*.md` files directly in a root become `/<stem>`; files one
/// subdirectory deep (`<sub>/<file>.md`) become `/<sub>:<stem>`. The name always comes from the
/// file path, never from frontmatter.
pub fn discover_commands_from_roots(roots: &[SkillRoot]) -> Vec<SkillInfo> {
    let mut by_id: HashMap<String, SkillInfo> = HashMap::new();

    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root.path) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }
            if path.is_dir() {
                let Ok(sub_entries) = std::fs::read_dir(&path) else {
                    continue;
                };
                for sub_entry in sub_entries.flatten() {
                    let sub_path = sub_entry.path();
                    if sub_path.extension().and_then(|e| e.to_str()) != Some("md") {
                        continue;
                    }
                    let stem = sub_entry
                        .path()
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    if stem.is_empty() || stem.starts_with('.') {
                        continue;
                    }
                    let name = format!("{file_name}:{stem}");
                    if let Some(cmd) = parse_command_md(&root.namespace, &name, &sub_path) {
                        by_id.entry(cmd.id.clone()).or_insert(cmd);
                    }
                }
            } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
                let stem = entry
                    .path()
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                if stem.is_empty() || stem.starts_with('.') {
                    continue;
                }
                if let Some(cmd) = parse_command_md(&root.namespace, &stem, &path) {
                    by_id.entry(cmd.id.clone()).or_insert(cmd);
                }
            }
        }
    }

    let mut list: Vec<SkillInfo> = by_id.into_values().collect();
    sort_skill_list(&mut list);
    list
}

fn parse_command_md(namespace: &str, name: &str, source_path: &Path) -> Option<SkillInfo> {
    let content = std::fs::read_to_string(source_path).ok()?;
    let (fm, body) = split_frontmatter(&content);
    let parsed = parse_frontmatter_resilient(&fm);

    let command = if namespace == "claude" {
        format!("/{name}")
    } else {
        format!("/{namespace}:{name}")
    };

    Some(SkillInfo {
        id: format!("cmd:{namespace}:{name}"),
        name: name.to_string(),
        namespace: namespace.to_string(),
        command,
        description: parsed.description.unwrap_or_default().trim().to_string(),
        argument_hint: parsed.argument_hint.unwrap_or_default().trim().to_string(),
        category: "Claude Commands".to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        body: body.trim().to_string(),
    })
}

/// Merge skill and command catalogs; skills win when a command's command string collides.
pub fn merge_skills_and_commands(
    skills: Vec<SkillInfo>,
    commands: Vec<SkillInfo>,
) -> Vec<SkillInfo> {
    let skill_commands: HashSet<String> = skills.iter().map(|s| s.command.clone()).collect();
    let mut merged: Vec<SkillInfo> = skills
        .into_iter()
        .chain(
            commands
                .into_iter()
                .filter(|c| !skill_commands.contains(&c.command)),
        )
        .collect();
    sort_skill_list(&mut merged);
    merged
}

fn sort_skill_list(list: &mut [SkillInfo]) {
    list.sort_by(|a, b| {
        a.category
            .cmp(&b.category)
            .then_with(|| a.namespace.cmp(&b.namespace))
            .then_with(|| a.name.cmp(&b.name))
    });
}

pub fn parse_skill_md(
    namespace: &str,
    dir_name: &str,
    source_path: &Path,
    content: &str,
) -> Option<SkillInfo> {
    let (fm, body) = split_frontmatter(content);
    let parsed = parse_frontmatter_resilient(&fm);

    let name = parsed
        .name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| dir_name.to_string());

    let command = match namespace {
        "blubird" => format!("/blubird:{name}"),
        "vibexp" => format!("/vibexp:{name}"),
        _ => format!("/{name}"),
    };
    let id = format!("{namespace}:{name}");
    let category = categorize_skill(namespace, &name);

    Some(SkillInfo {
        id,
        name,
        namespace: namespace.to_string(),
        command,
        description: parsed.description.unwrap_or_default().trim().to_string(),
        argument_hint: parsed.argument_hint.unwrap_or_default().trim().to_string(),
        category,
        source_path: source_path.to_string_lossy().to_string(),
        body: body.trim().to_string(),
    })
}

fn split_frontmatter(content: &str) -> (String, String) {
    let trimmed = content.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---\n") && !trimmed.starts_with("---\r\n") {
        return (String::new(), content.to_string());
    }
    let after_open = if let Some(rest) = trimmed.strip_prefix("---\r\n") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("---\n") {
        rest
    } else {
        return (String::new(), content.to_string());
    };

    if let Some(idx) = after_open.find("\n---\n") {
        let fm = after_open[..idx].to_string();
        let body = after_open[idx + 5..].to_string();
        return (fm, body);
    }
    if let Some(idx) = after_open.find("\n---\r\n") {
        let fm = after_open[..idx].to_string();
        let body = after_open[idx + 6..].to_string();
        return (fm, body);
    }
    if let Some(idx) = after_open.rfind("\n---") {
        let tail = &after_open[idx + 4..];
        if tail.trim().is_empty() {
            let fm = after_open[..idx].to_string();
            return (fm, String::new());
        }
    }

    (String::new(), content.to_string())
}

fn parse_frontmatter_resilient(fm: &str) -> RawFrontmatter {
    if fm.trim().is_empty() {
        return RawFrontmatter::default();
    }
    if let Ok(parsed) = serde_yaml::from_str::<RawFrontmatter>(fm) {
        if parsed.name.is_some() || parsed.description.is_some() {
            return parsed;
        }
    }

    // Fallback parser for YAML frontmatter containing unquoted colons or `<...>` placeholders
    let mut out = RawFrontmatter::default();
    let mut current_key: Option<&str> = None;

    for line in fm.lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(key) = current_key {
                let extra = line.trim();
                if !extra.is_empty() {
                    match key {
                        "description" => {
                            let buf = out.description.get_or_insert_with(String::new);
                            if !buf.is_empty() {
                                buf.push(' ');
                            }
                            buf.push_str(extra);
                        }
                        "argument-hint" => {
                            let buf = out.argument_hint.get_or_insert_with(String::new);
                            if !buf.is_empty() {
                                buf.push(' ');
                            }
                            buf.push_str(extra);
                        }
                        _ => {}
                    }
                }
            }
            continue;
        }

        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = unquote(v.trim());
            match key {
                "name" => {
                    out.name = Some(val);
                    current_key = Some("name");
                }
                "description" => {
                    out.description = Some(val);
                    current_key = Some("description");
                }
                "argument-hint" => {
                    out.argument_hint = Some(val);
                    current_key = Some("argument-hint");
                }
                _ => {
                    current_key = None;
                }
            }
        }
    }

    out
}

fn unquote(s: &str) -> String {
    if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
    {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

fn categorize_skill(namespace: &str, name: &str) -> String {
    if namespace == "vibexp" {
        return "Knowledge & Tasks".to_string();
    }
    match name {
        "collect-docs"
        | "refine-docs"
        | "create-prd"
        | "create-tasks"
        | "refine-issues"
        | "implement-issue"
        | "project-coordinator"
        | "coordinator-plus"
        | "agentic-onboard"
        | "docs-updater" => "Lifecycle".to_string(),
        "pr-review"
        | "qa-review"
        | "verifier-locally"
        | "reproduce-bug"
        | "pr-grind"
        | "business-code-validator"
        | "security-sweep"
        | "ci-optimize"
        | "diagnosing-bugs" => "Review & QA".to_string(),
        "release-pr" | "release-note" | "monthly-update" => "Release & Comms".to_string(),
        "day-end-reconcile" | "weekly-review" | "skill-feedback" => {
            "Reporting & Reconcile".to_string()
        }
        "obsidian-cli" | "obsidian-markdown" | "obsidian-bases" | "json-canvas" | "tsk-cli" => {
            "Knowledge & Tasks".to_string()
        }
        _ => "Other".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_tricky_frontmatter_with_unquoted_colons_and_angle_brackets() {
        let md = r#"---
name: release-note
description: Turn a merged release PR into a note: handles @here and CCs: Ashique, Najmul
argument-hint: <pr-url> [channel:<name>] [cc:<name>,<name>,...]
---

# Release note
Body text here.
"#;
        let skill = parse_skill_md("workflow", "release-note", Path::new("/tmp/SKILL.md"), md)
            .expect("should parse");
        assert_eq!(skill.id, "workflow:release-note");
        assert_eq!(skill.command, "/release-note");
        assert_eq!(
            skill.argument_hint,
            "<pr-url> [channel:<name>] [cc:<name>,<name>,...]"
        );
        assert!(skill.description.contains("handles @here"));
        assert!(skill.body.starts_with("# Release note"));
    }

    #[test]
    fn roots_come_only_from_claude_locations() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path();
        // Gemini plugin folders are no longer a source, even when they exist.
        for ns in ["blubird", "workflow", "vibexp"] {
            std::fs::create_dir_all(home.join(format!(".gemini/config/plugins/{ns}/skills/x")))
                .unwrap();
        }
        assert!(skill_roots(home).is_empty());
        std::fs::create_dir_all(home.join(".claude/skills")).unwrap();
        std::fs::create_dir_all(home.join(".claude/plugins/cache/vibexp/vibexp/1.0.0/skills"))
            .unwrap();
        let roots = skill_roots(home);
        let ns: Vec<&str> = roots.iter().map(|r| r.namespace.as_str()).collect();
        assert_eq!(ns, ["workflow", "vibexp"]);
        assert!(roots
            .iter()
            .all(|r| !r.path.to_string_lossy().contains(".gemini")));
    }

    #[test]
    fn picks_highest_semver_directory() {
        let tmp = TempDir::new().unwrap();
        std::fs::create_dir_all(tmp.path().join("1.2.0")).unwrap();
        std::fs::create_dir_all(tmp.path().join("1.10.0")).unwrap();
        std::fs::create_dir_all(tmp.path().join("0.28.0")).unwrap();
        let latest = pick_latest_semver_dir(tmp.path()).unwrap();
        assert_eq!(latest.file_name().unwrap().to_str().unwrap(), "1.10.0");
    }

    #[test]
    fn command_roots_include_claude_commands_and_only_enabled_plugins_with_commands_dir() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path();
        std::fs::create_dir_all(home.join(".claude/commands")).unwrap();

        std::fs::create_dir_all(home.join(".claude/plugins")).unwrap();
        let enabled_plugin = home.join("plugins/myplug");
        std::fs::create_dir_all(enabled_plugin.join("commands")).unwrap();
        let disabled_plugin = home.join("plugins/otherplug");
        std::fs::create_dir_all(disabled_plugin.join("commands")).unwrap();
        let enabled_without_commands = home.join("plugins/nocmds");
        std::fs::create_dir_all(&enabled_without_commands).unwrap();

        std::fs::write(
            home.join(".claude/settings.json"),
            serde_json::json!({
                "enabledPlugins": {
                    "myplug@mymarket": true,
                    "otherplug@othermarket": false,
                    "nocmds@mymarket": true,
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            home.join(".claude/plugins/installed_plugins.json"),
            serde_json::json!({
                "plugins": {
                    "myplug@mymarket": [{ "installPath": enabled_plugin }],
                    "otherplug@othermarket": [{ "installPath": disabled_plugin }],
                    "nocmds@mymarket": [{ "installPath": enabled_without_commands }],
                }
            })
            .to_string(),
        )
        .unwrap();

        let roots = command_roots(home);
        let claude_root = roots
            .iter()
            .find(|r| r.namespace == "claude")
            .expect("claude commands root");
        assert_eq!(claude_root.path, home.join(".claude/commands"));

        let myplug_root = roots
            .iter()
            .find(|r| r.namespace == "myplug")
            .expect("enabled plugin with commands dir");
        assert_eq!(myplug_root.path, enabled_plugin.join("commands"));

        assert!(roots.iter().all(|r| r.namespace != "otherplug"));
        assert!(roots.iter().all(|r| r.namespace != "nocmds"));
    }

    #[test]
    fn discovers_commands_from_roots() {
        let tmp = TempDir::new().unwrap();
        let claude_dir = tmp.path().join("claude");
        std::fs::create_dir_all(claude_dir.join("frontend")).unwrap();
        std::fs::write(
            claude_dir.join("qwen-swarm.md"),
            "---\ndescription: Orchestrate swarms\n---\n\nSwarm body.\n",
        )
        .unwrap();
        std::fs::write(
            claude_dir.join("frontend/review.md"),
            "---\ndescription: Review the frontend\n---\n\nReview body.\n",
        )
        .unwrap();
        std::fs::write(claude_dir.join(".hidden.md"), "ignored\n").unwrap();

        let plug_dir = tmp.path().join("myplug");
        std::fs::create_dir_all(&plug_dir).unwrap();
        std::fs::write(plug_dir.join("go.md"), "Go body.\n").unwrap();

        let roots = vec![
            SkillRoot {
                namespace: "claude".to_string(),
                path: claude_dir.clone(),
            },
            SkillRoot {
                namespace: "myplug".to_string(),
                path: plug_dir,
            },
        ];
        let commands = discover_commands_from_roots(&roots);

        let by_command: HashMap<&str, &SkillInfo> =
            commands.iter().map(|c| (c.command.as_str(), c)).collect();

        let swarm = by_command
            .get("/qwen-swarm")
            .copied()
            .expect("claude command from top-level md");
        assert_eq!(swarm.id, "cmd:claude:qwen-swarm");
        assert_eq!(swarm.name, "qwen-swarm");
        assert_eq!(swarm.category, "Claude Commands");
        assert_eq!(swarm.description, "Orchestrate swarms");
        assert_eq!(swarm.body, "Swarm body.");
        assert_eq!(
            swarm.source_path,
            claude_dir.join("qwen-swarm.md").to_string_lossy()
        );

        let review = by_command
            .get("/frontend:review")
            .copied()
            .expect("command one subdir deep");
        assert_eq!(review.name, "frontend:review");
        assert_eq!(review.id, "cmd:claude:frontend:review");

        let go = by_command
            .get("/myplug:go")
            .copied()
            .expect("plugin-namespaced command");
        assert_eq!(go.namespace, "myplug");
        assert_eq!(go.id, "cmd:myplug:go");

        assert!(commands.iter().all(|c| c.command != "/.hidden"));
    }

    #[test]
    fn merge_drops_command_colliding_with_skill_command() {
        let skill = SkillInfo {
            id: "workflow:release-note".to_string(),
            name: "release-note".to_string(),
            namespace: "workflow".to_string(),
            command: "/release-note".to_string(),
            description: "Skill version".to_string(),
            argument_hint: String::new(),
            category: "Release & Comms".to_string(),
            source_path: "/tmp/SKILL.md".to_string(),
            body: String::new(),
        };
        let colliding = SkillInfo {
            id: "cmd:claude:release-note".to_string(),
            name: "release-note".to_string(),
            namespace: "claude".to_string(),
            command: "/release-note".to_string(),
            description: "Command version".to_string(),
            argument_hint: String::new(),
            category: "Claude Commands".to_string(),
            source_path: "/tmp/release-note.md".to_string(),
            body: String::new(),
        };
        let distinct = SkillInfo {
            id: "cmd:claude:standup".to_string(),
            name: "standup".to_string(),
            namespace: "claude".to_string(),
            command: "/standup".to_string(),
            description: String::new(),
            argument_hint: String::new(),
            category: "Claude Commands".to_string(),
            source_path: "/tmp/standup.md".to_string(),
            body: String::new(),
        };

        let merged = merge_skills_and_commands(vec![skill], vec![colliding, distinct]);
        assert_eq!(merged.len(), 2);
        assert!(merged.iter().any(|s| s.id == "workflow:release-note"));
        assert!(merged.iter().any(|s| s.id == "cmd:claude:standup"));
        assert!(merged.iter().all(|s| s.id != "cmd:claude:release-note"));
    }

    #[test]
    fn discovers_real_installed_skills_if_present() {
        let skills = discover_skills();
        if let Some(home) = dirs::home_dir() {
            if home
                .join(".claude/plugins/cache/agentic-workflow/blubird")
                .exists()
            {
                assert!(skills.iter().any(|s| s.id == "blubird:implement-issue"));
                assert!(skills.iter().any(|s| s.id == "workflow:release-note"));
            }
        }
    }
}
