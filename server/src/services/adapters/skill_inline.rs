//! Inline skill delivery: for agents that cannot expand `/ns:skill` themselves, Workbench writes
//! the skill to `<run dir>/skill.md` and the prompt tells the agent to read it.
//!
//! `skill.md` holds (a) the adapter's tool preamble, (b) an index of every discovered skill
//! with the path of its SKILL.md, and (c) the target skill's body, frontmatter stripped and
//! plugin variables resolved, with the skill's directory for its supporting files.

use std::path::{Path, PathBuf};

use crate::models::SkillInfo;

/// The skill a prompt starts with (`/blubird:implement-issue 12` -> that skill, args `12`).
/// The command must end at whitespace or the end of the prompt; the longest command wins.
pub fn find_skill<'a>(prompt: &str, skills: &'a [SkillInfo]) -> Option<(&'a SkillInfo, String)> {
    let p = prompt.trim();
    if !p.starts_with('/') {
        return None;
    }
    skills
        .iter()
        .filter(|s| {
            p.strip_prefix(s.command.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
        })
        .max_by_key(|s| s.command.len())
        .map(|s| (s, p[s.command.len()..].trim().to_string()))
}

/// `<plugin root>/skills/<name>/SKILL.md` -> `<plugin root>`.
pub fn plugin_root(source_path: &str) -> PathBuf {
    Path::new(source_path)
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .unwrap_or_default()
}

/// Directory holding SKILL.md and the skill's supporting files.
pub fn skill_dir(source_path: &str) -> PathBuf {
    Path::new(source_path).parent().map(Path::to_path_buf).unwrap_or_default()
}

/// Resolves Claude Code's skill variables in a body.
pub fn substitute_vars(body: &str, plugin_root: &Path, skill_dir: &Path, args: &str) -> String {
    let root = plugin_root.to_string_lossy();
    let dir = skill_dir.to_string_lossy();
    body.replace("${CLAUDE_PLUGIN_ROOT}", &root)
        .replace("$CLAUDE_PLUGIN_ROOT", &root)
        .replace("${CLAUDE_SKILL_DIR}", &dir)
        .replace("$CLAUDE_SKILL_DIR", &dir)
        .replace("${ARGUMENTS}", args)
        .replace("$ARGUMENTS", args)
}

/// The prompt typed into the agent in place of the slash command.
pub fn short_prompt(skill_md: &Path, args: &str) -> String {
    let mut p = format!("Read and follow the skill instructions in {}.", skill_md.display());
    if !args.trim().is_empty() {
        p.push_str(&format!(" Arguments: {}", args.trim()));
    }
    p
}

/// Contents of `skill.md`.
pub fn build_skill_doc(preamble: &str, index: &[SkillInfo], target: &SkillInfo, args: &str) -> String {
    let root = plugin_root(&target.source_path);
    let dir = skill_dir(&target.source_path);
    let mut out = String::new();
    if !preamble.trim().is_empty() {
        out.push_str("# Tool notes\n\n");
        out.push_str(preamble.trim());
        out.push_str("\n\n");
    }
    out.push_str("# Skill index\n\n");
    out.push_str("To run a skill `/x`, read its SKILL.md (path below) and follow it.\n\n");
    for s in index {
        out.push_str(&format!("- `{}` -> {}\n", s.command, s.source_path));
    }
    out.push_str(&format!("\n# Skill: {}\n\n", target.command));
    out.push_str(&format!("Skill directory (supporting files can be opened from here): {}\n", dir.display()));
    out.push_str(&format!("Plugin root: {}\n", root.display()));
    if !args.trim().is_empty() {
        out.push_str(&format!("Arguments: {}\n", args.trim()));
    }
    out.push('\n');
    out.push_str(substitute_vars(&target.body, &root, &dir, args).trim());
    out.push('\n');
    out
}

/// Where a run's `skill.md` goes: `~/.workbench/runs/<run id>/skill.md`.
pub fn run_skill_path(run_id: &str) -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".workbench/runs").join(run_id).join("skill.md"))
}

/// What delivering a prompt inline produced.
pub struct Delivered {
    pub skill_md: PathBuf,
    pub prompt: String,
}

/// If `prompt` starts with a known skill, writes its `skill.md` to `path` and returns the short
/// prompt that points at it. `None`: not a skill prompt, send it unchanged.
pub fn deliver(
    prompt: &str,
    skills: &[SkillInfo],
    preamble: &str,
    path: &Path,
) -> std::io::Result<Option<Delivered>> {
    let Some((target, args)) = find_skill(prompt, skills) else { return Ok(None) };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, build_skill_doc(preamble, skills, target, &args))?;
    Ok(Some(Delivered { skill_md: path.to_path_buf(), prompt: short_prompt(path, &args) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(command: &str, path: &str, body: &str) -> SkillInfo {
        SkillInfo {
            id: command.trim_start_matches('/').to_string(),
            name: command.trim_start_matches('/').to_string(),
            namespace: "blubird".into(),
            command: command.to_string(),
            description: String::new(),
            argument_hint: String::new(),
            category: "x".into(),
            source_path: path.to_string(),
            body: body.to_string(),
        }
    }

    #[test]
    fn finds_longest_command_with_args() {
        let skills = vec![
            skill("/blubird:implement", "/p/skills/implement/SKILL.md", ""),
            skill("/blubird:implement-issue", "/p/skills/implement-issue/SKILL.md", ""),
        ];
        let (s, args) = find_skill("/blubird:implement-issue 12 --fast", &skills).unwrap();
        assert_eq!(s.command, "/blubird:implement-issue");
        assert_eq!(args, "12 --fast");
        let (s, args) = find_skill("  /blubird:implement  ", &skills).unwrap();
        assert_eq!(s.command, "/blubird:implement");
        assert_eq!(args, "");
        assert!(find_skill("/blubird:implementation", &skills).is_none());
        assert!(find_skill("please /blubird:implement", &skills).is_none());
        assert!(find_skill("/unknown", &skills).is_none());
    }

    #[test]
    fn plugin_root_is_parent_of_skills_dir() {
        assert_eq!(
            plugin_root("/h/.claude/plugins/cache/a/blubird/1.2.0/skills/foo/SKILL.md"),
            PathBuf::from("/h/.claude/plugins/cache/a/blubird/1.2.0")
        );
        assert_eq!(skill_dir("/p/skills/foo/SKILL.md"), PathBuf::from("/p/skills/foo"));
    }

    #[test]
    fn substitutes_variables() {
        let out = substitute_vars(
            "run ${CLAUDE_PLUGIN_ROOT}/bin/x $CLAUDE_PLUGIN_ROOT; cat ${CLAUDE_SKILL_DIR}/a.md; do $ARGUMENTS",
            Path::new("/plug"),
            Path::new("/plug/skills/s"),
            "12",
        );
        assert_eq!(out, "run /plug/bin/x /plug; cat /plug/skills/s/a.md; do 12");
    }

    #[test]
    fn doc_has_preamble_index_body_and_dir_without_frontmatter() {
        let target = skill(
            "/blubird:go",
            "/plug/skills/go/SKILL.md",
            "Use ${CLAUDE_PLUGIN_ROOT}/scripts/go.sh for $ARGUMENTS",
        );
        let other = skill("/blubird:other", "/plug/skills/other/SKILL.md", "other body");
        let doc = build_skill_doc("Use chat instead of AskUserQuestion.", &[target.clone(), other], &target, "7");
        assert!(doc.starts_with("# Tool notes\n\nUse chat instead of AskUserQuestion."));
        assert!(doc.contains("- `/blubird:go` -> /plug/skills/go/SKILL.md"));
        assert!(doc.contains("- `/blubird:other` -> /plug/skills/other/SKILL.md"));
        assert!(doc.contains("read its SKILL.md"));
        assert!(doc.contains("Skill directory (supporting files can be opened from here): /plug/skills/go"));
        assert!(doc.contains("Arguments: 7"));
        assert!(doc.contains("Use /plug/scripts/go.sh for 7"));
        assert!(!doc.contains("${CLAUDE_PLUGIN_ROOT}"));
        assert!(!doc.contains("other body"));
        assert!(!doc.contains("---"));
        // Without a preamble the notes section is left out.
        assert!(build_skill_doc("", std::slice::from_ref(&target), &target, "").starts_with("# Skill index"));
    }

    #[test]
    fn short_prompt_carries_path_and_args() {
        assert_eq!(
            short_prompt(Path::new("/w/runs/r1/skill.md"), "12"),
            "Read and follow the skill instructions in /w/runs/r1/skill.md. Arguments: 12"
        );
        assert_eq!(
            short_prompt(Path::new("/w/runs/r1/skill.md"), "  "),
            "Read and follow the skill instructions in /w/runs/r1/skill.md."
        );
    }

    #[test]
    fn deliver_writes_the_doc_only_for_skill_prompts() {
        let tmp = tempfile::TempDir::new().unwrap();
        let path = tmp.path().join("runs/r1/skill.md");
        let skills = vec![skill("/blubird:go", "/plug/skills/go/SKILL.md", "body")];
        assert!(deliver("just do it", &skills, "pre", &path).unwrap().is_none());
        assert!(!path.exists());
        let d = deliver("/blubird:go 5", &skills, "pre", &path).unwrap().unwrap();
        assert!(d.prompt.ends_with("Arguments: 5"));
        assert!(std::fs::read_to_string(&path).unwrap().contains("body"));
    }
}
