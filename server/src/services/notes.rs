use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::process::Command;
use walkdir::{DirEntry, WalkDir};

use crate::models::{DocCommentRecord, WorkbenchSettings};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteEntry {
    pub path: String,
    pub rel_path: String,
    pub name: String,
    pub folder: String,
    pub modified_at: String,
    pub size_bytes: u64,
    pub meeting_date: Option<String>,
    pub meeting_time: Option<String>,
    pub meeting_title: Option<String>,
    pub preview: String,
    /// Frontmatter `title`, when the note has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoveNoteResult {
    pub method: String, // "obsidian_cli" | "filesystem"
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NoteVariant {
    pub label: String,
    pub path: String,
    pub branch: Option<String>,
    /// "working_tree" | "worktree" | "git_ref"
    pub source_kind: String,
    pub writable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedNote {
    pub path: String,
    pub display_path: String,
    pub name: String,
    pub content: String,
    pub branch: Option<String>,
    /// "working_tree" | "worktree" | "git_ref"
    pub source_kind: String,
    pub writable: bool,
    pub repo_root: Option<String>,
    pub variants: Vec<NoteVariant>,
}

#[derive(Debug, Clone)]
pub enum NoteTarget {
    File(PathBuf),
    GitRef {
        repo_root: PathBuf,
        git_ref: String,
        rel_path: String,
    },
}

impl NoteTarget {
    pub fn canonical_key(&self) -> String {
        match self {
            NoteTarget::File(p) => p.to_string_lossy().to_string(),
            NoteTarget::GitRef {
                repo_root,
                git_ref,
                rel_path,
            } => format_git_ref_path(repo_root, git_ref, rel_path),
        }
    }

    pub fn display_name(&self) -> String {
        match self {
            NoteTarget::File(p) => p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("note.md")
                .to_string(),
            NoteTarget::GitRef { rel_path, .. } => Path::new(rel_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("note.md")
                .to_string(),
        }
    }
}

pub fn format_git_ref_path(repo_root: &Path, git_ref: &str, rel_path: &str) -> String {
    format!("git://{}#{}:{}", repo_root.to_string_lossy(), git_ref, rel_path)
}

pub fn parse_note_target(raw: &str, roots: &[PathBuf]) -> anyhow::Result<NoteTarget> {
    if let Some(rest) = raw.strip_prefix("git://") {
        let (repo_str, ref_and_path) = rest
            .split_once('#')
            .ok_or_else(|| anyhow::anyhow!("Invalid git note reference"))?;
        let (git_ref, rel_path) = ref_and_path
            .split_once(':')
            .ok_or_else(|| anyhow::anyhow!("Invalid git note reference"))?;
        if git_ref.trim().is_empty()
            || git_ref.starts_with('-')
            || git_ref.chars().any(|c| c.is_whitespace() || c == '\0')
        {
            anyhow::bail!("Invalid git ref");
        }
        let rel = rel_path.trim_start_matches('/');
        if rel.is_empty()
            || !Path::new(rel)
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            anyhow::bail!("Invalid relative path in git note reference");
        }
        let safe_repo = ensure_path_in_roots(Path::new(repo_str), roots)?;
        return Ok(NoteTarget::GitRef {
            repo_root: safe_repo,
            git_ref: git_ref.to_string(),
            rel_path: rel.to_string(),
        });
    }
    let safe = ensure_path_in_roots(Path::new(raw), roots)?;
    Ok(NoteTarget::File(safe))
}

pub fn read_note_target(target: &NoteTarget) -> anyhow::Result<String> {
    match target {
        NoteTarget::File(p) => std::fs::read_to_string(p)
            .map_err(|e| anyhow::anyhow!("Could not read file: {e}")),
        NoteTarget::GitRef {
            repo_root,
            git_ref,
            rel_path,
        } => git_show_file(repo_root, git_ref, rel_path),
    }
}

/// Directory names the vault/project walkers never descend into.
pub fn is_skipped_dir_name(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".obsidian"
            | ".trash"
            | "node_modules"
            | "target"
            | ".worktrees"
            | "dist"
            | ".next"
            | ".venv"
    )
}

pub fn should_skip(entry: &DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    is_skipped_dir_name(&entry.file_name().to_string_lossy())
}

pub fn allowed_roots(settings: &WorkbenchSettings, project_paths: &[String]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if !settings.obsidian_vault_path.trim().is_empty() {
        roots.push(PathBuf::from(&settings.obsidian_vault_path));
    }
    if !settings.meeting_manager_folder.trim().is_empty() {
        roots.push(PathBuf::from(&settings.meeting_manager_folder));
    }
    for p in project_paths {
        if !p.trim().is_empty() {
            roots.push(PathBuf::from(p));
        }
    }
    roots
}

pub fn ensure_path_in_roots(target: &Path, roots: &[PathBuf]) -> anyhow::Result<PathBuf> {
    let canonical = if target.exists() {
        target.canonicalize()?
    } else if let Some(parent) = target.parent() {
        let cp = parent.canonicalize()?;
        let fname = target
            .file_name()
            .ok_or_else(|| anyhow::anyhow!("Invalid file path"))?;
        cp.join(fname)
    } else {
        anyhow::bail!("Invalid file path");
    };

    for root in roots {
        if let Ok(croot) = root.canonicalize() {
            if canonical.starts_with(&croot) {
                return Ok(canonical);
            }
        }
    }

    anyhow::bail!(
        "Access denied: {} is outside configured vault, meeting, or project roots",
        target.display()
    )
}

/// True for a directory the note listings never show: the skip list, or any
/// dot-folder below the walk root (the root itself may sit under one).
fn is_hidden_listing_dir(entry: &DirEntry) -> bool {
    should_skip(entry)
        || (entry.depth() > 0 && entry.file_type().is_dir() && entry.file_name().to_string_lossy().starts_with('.'))
}

/// Top-level folders of `root` that the listings show (not dot-folders, not
/// the skip list), sorted case-insensitively.
pub fn top_level_folders(root: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(root) else { return Vec::new() };
    let mut out: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.') && !is_skipped_dir_name(n))
        .collect();
    out.sort_by_key(|a| a.to_lowercase());
    out
}

/// Checks a `folder` filter (relative to `root`) and returns its absolute path.
/// Rejects absolute paths, `..`, hidden or skipped folders, missing folders and
/// symlinks that lead outside the root.
pub fn resolve_subfolder(root: &Path, folder: &str) -> anyhow::Result<PathBuf> {
    let rel = check_subfolder_syntax(folder)?;
    let f = rel.to_string_lossy().to_string();
    let croot = root.canonicalize()?;
    let target = root
        .join(&rel)
        .canonicalize()
        .map_err(|_| anyhow::anyhow!("folder '{f}' does not exist"))?;
    if !target.starts_with(&croot) || !target.is_dir() {
        anyhow::bail!("folder '{f}' is outside the source root");
    }
    Ok(root.join(rel))
}

/// The checks of [`resolve_subfolder`] that need no file system: a relative
/// path of plain, non-hidden, non-skipped names.
pub fn check_subfolder_syntax(folder: &str) -> anyhow::Result<PathBuf> {
    let f = folder.trim().trim_matches('/');
    let rel = Path::new(f);
    if f.is_empty() || Path::new(folder.trim()).is_absolute() {
        anyhow::bail!("folder must be a path relative to the source root");
    }
    for c in rel.components() {
        match c {
            Component::Normal(n) => {
                let n = n.to_string_lossy();
                if n.starts_with('.') || is_skipped_dir_name(&n) {
                    anyhow::bail!("folder '{f}' is not listed");
                }
            }
            _ => anyhow::bail!("folder must be a path relative to the source root"),
        }
    }
    Ok(rel.to_path_buf())
}

pub fn list_markdown_files(root: &Path, query: Option<&str>, limit: usize) -> Vec<NoteEntry> {
    list_markdown_files_in(root, None, query, limit)
}

/// [`list_markdown_files`] limited to `folder` (an absolute path inside
/// `root`, from [`resolve_subfolder`]); paths stay relative to `root`.
pub fn list_markdown_files_in(root: &Path, folder: Option<&Path>, query: Option<&str>, limit: usize) -> Vec<NoteEntry> {
    if !root.is_dir() {
        return Vec::new();
    }

    let q_lower = query
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut items = Vec::new();
    let start = folder.unwrap_or(root);
    // Keep the depth limit relative to the source root.
    let depth_used = start.strip_prefix(root).map(|p| p.components().count()).unwrap_or(0);
    let walker = WalkDir::new(start)
        .max_depth(6usize.saturating_sub(depth_used))
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !is_hidden_listing_dir(e));

    for entry in walker.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }

        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let rel_path = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();
        let folder = Path::new(&rel_path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();

        if let Some(ref q) = q_lower {
            if !name.to_lowercase().contains(q) && !rel_path.to_lowercase().contains(q) {
                continue;
            }
        }

        let meta = std::fs::metadata(path).ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified_at = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|st| {
                let dt: DateTime<Utc> = st.into();
                dt.to_rfc3339()
            })
            .unwrap_or_default();

        let (meeting_date, meeting_time, meeting_title) = parse_meeting_filename(&name);
        let (preview, title) = read_preview_and_title(path);
        let abs = path
            .canonicalize()
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .to_string();

        items.push(NoteEntry {
            path: abs,
            rel_path,
            name,
            folder,
            modified_at,
            size_bytes,
            meeting_date,
            meeting_time,
            meeting_title,
            preview,
            title,
        });
    }

    items.sort_by(|a, b| match (&b.meeting_date, &a.meeting_date) {
        (Some(bd), Some(ad)) => bd
            .cmp(ad)
            .then_with(|| b.meeting_time.cmp(&a.meeting_time))
            .then_with(|| b.modified_at.cmp(&a.modified_at)),
        _ => b.modified_at.cmp(&a.modified_at),
    });

    items.truncate(limit);
    items
}

pub fn parse_meeting_filename(filename: &str) -> (Option<String>, Option<String>, Option<String>) {
    let stem = filename.strip_suffix(".md").unwrap_or(filename);
    // Pattern: YYYY-MM-DD HHMM Title
    let bytes = stem.as_bytes();
    if bytes.len() > 16
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b' '
        && bytes[15] == b' '
        && stem[..4].chars().all(|c| c.is_ascii_digit())
        && stem[5..7].chars().all(|c| c.is_ascii_digit())
        && stem[8..10].chars().all(|c| c.is_ascii_digit())
        && stem[11..15].chars().all(|c| c.is_ascii_digit())
    {
        let date = stem[..10].to_string();
        let hhmm = format!("{}:{}", &stem[11..13], &stem[13..15]);
        let title = stem[16..].trim().to_string();
        return (Some(date), Some(hhmm), Some(title));
    }
    (None, None, None)
}

pub fn split_frontmatter(raw: &str) -> (String, String) {
    let trimmed = raw.trim_start_matches('\u{feff}');
    let after_open = if let Some(rest) = trimmed.strip_prefix("---\r\n") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("---\n") {
        rest
    } else {
        return (String::new(), trimmed.to_string());
    };

    // Scan line-by-line keeping byte offsets so LF, CRLF, and EOF `---` (empty body) all work.
    let mut offset = 0usize;
    for chunk in after_open.split_inclusive('\n') {
        let line = chunk.trim_end_matches('\n').trim_end_matches('\r');
        if line == "---" {
            let fm = after_open[..offset]
                .trim_end_matches('\n')
                .trim_end_matches('\r')
                .to_string();
            let body_start = offset + chunk.len();
            let body = after_open[body_start..].to_string();
            return (fm, body);
        }
        offset += chunk.len();
    }

    (String::new(), trimmed.to_string())
}

/// Frontmatter `title` (a non-empty string), if any.
pub fn frontmatter_title(frontmatter: &str) -> Option<String> {
    if frontmatter.trim().is_empty() {
        return None;
    }
    match serde_yaml::from_str::<serde_yaml::Value>(frontmatter) {
        Ok(serde_yaml::Value::Mapping(m)) => m
            .get("title")
            .and_then(|v| v.as_str())
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty()),
        _ => None,
    }
}

pub fn read_preview_and_title(path: &Path) -> (String, Option<String>) {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return (String::new(), None);
    };
    let (fm, body) = split_frontmatter(&raw);
    (preview_of(&body), frontmatter_title(&fm))
}

#[cfg(test)]
fn read_preview(path: &Path) -> String {
    read_preview_and_title(path).0
}

fn preview_of(body: &str) -> String {
    let mut preview_lines = Vec::new();

    for line in body.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        preview_lines.push(t.to_string());
        if preview_lines.len() >= 2 {
            break;
        }
    }

    let joined = preview_lines.join(" ");
    if joined.chars().count() > 180 {
        format!("{}…", joined.chars().take(180).collect::<String>())
    } else {
        joined
    }
}

fn obsidian_config_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("obsidian/obsidian.json"));
        }
    }
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join("Library/Application Support/obsidian/obsidian.json"));
        paths.push(home.join(".config/obsidian/obsidian.json"));
    }
    paths
}

pub fn registered_obsidian_vault_name_from_files(
    canonical_vault: &Path,
    config_files: &[PathBuf],
) -> Option<String> {
    for cfg in config_files {
        let Ok(raw) = std::fs::read_to_string(cfg) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(vaults) = val.get("vaults").and_then(|v| v.as_object()) else {
            continue;
        };
        for (_id, entry) in vaults {
            let Some(p) = entry.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            if let Ok(c_registered) = Path::new(p).canonicalize() {
                if c_registered == canonical_vault {
                    return canonical_vault
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.to_string())
                        .filter(|s| !s.is_empty());
                }
            }
        }
    }
    None
}

pub fn registered_obsidian_vault_name(canonical_vault: &Path) -> Option<String> {
    registered_obsidian_vault_name_from_files(canonical_vault, &obsidian_config_candidates())
}

pub async fn move_or_rename_note(
    vault_root: Option<&Path>,
    file_path: &Path,
    new_name: Option<&str>,
    target_folder: Option<&str>,
) -> anyhow::Result<MoveNoteResult> {
    let orig_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| anyhow::anyhow!("Invalid file name"))?;

    let clean_new_name = new_name.map(|s| s.trim()).filter(|s| !s.is_empty());
    if let Some(n) = clean_new_name {
        if n.contains('/') || n.contains('\\') || n == "." || n == ".." {
            anyhow::bail!("Invalid new_name: must be a file name without path separators");
        }
    }

    let final_name = clean_new_name
        .map(|s| {
            if s.ends_with(".md") {
                s.to_string()
            } else {
                format!("{s}.md")
            }
        })
        .unwrap_or_else(|| orig_name.to_string());

    let clean_target = target_folder
        .map(|s| s.trim().trim_matches('/'))
        .filter(|s| !s.is_empty());
    if let Some(folder) = clean_target {
        let valid = Path::new(folder)
            .components()
            .all(|c| matches!(c, Component::Normal(_)));
        if !valid {
            anyhow::bail!("Invalid target_folder: path traversal is not allowed");
        }
    }

    let mut current_fs_path = file_path.to_path_buf();

    // Try link-safe Obsidian CLI only when vault_root matches a registered vault in obsidian.json
    if let Some(vault) = vault_root {
        if let (Ok(c_vault), Ok(c_file)) = (vault.canonicalize(), file_path.canonicalize()) {
            if let (Some(vault_name), Ok(rel)) = (
                registered_obsidian_vault_name(&c_vault),
                c_file.strip_prefix(&c_vault),
            ) {
                let vault_arg = format!("vault={vault_name}");
                let rel_str = rel.to_string_lossy().to_string();
                let mut current_rel = rel_str.clone();
                let mut used_cli = false;

                if let Some(clean_folder) = clean_target {
                    let to_arg = format!("to={clean_folder}/");
                    let out = Command::new("obsidian")
                        .args([&vault_arg, "move", &format!("path={current_rel}"), &to_arg])
                        .output()
                        .await;
                    if let Ok(o) = out {
                        let txt = format!(
                            "{}{}",
                            String::from_utf8_lossy(&o.stdout),
                            String::from_utf8_lossy(&o.stderr)
                        );
                        let moved_candidate = c_vault.join(clean_folder).join(orig_name);
                        if o.status.success()
                            && !txt.to_lowercase().contains("error")
                            && moved_candidate.exists()
                        {
                            used_cli = true;
                            current_rel = format!("{clean_folder}/{orig_name}");
                            current_fs_path = moved_candidate;
                        }
                    }
                }

                if final_name != orig_name && (used_cli || clean_target.is_none()) {
                    let out = Command::new("obsidian")
                        .args([
                            &vault_arg,
                            "rename",
                            &format!("path={current_rel}"),
                            &format!("name={final_name}"),
                        ])
                        .output()
                        .await;
                    if let Ok(o) = out {
                        let txt = format!(
                            "{}{}",
                            String::from_utf8_lossy(&o.stdout),
                            String::from_utf8_lossy(&o.stderr)
                        );
                        if o.status.success() && !txt.to_lowercase().contains("error") {
                            used_cli = true;
                        }
                    }
                }

                if used_cli {
                    let dest_dir = match clean_target {
                        Some(f) => c_vault.join(f),
                        None => c_file.parent().unwrap_or(&c_vault).to_path_buf(),
                    };
                    let expected = dest_dir.join(&final_name);
                    if expected.exists() {
                        return Ok(MoveNoteResult {
                            method: "obsidian_cli".to_string(),
                            new_path: expected.to_string_lossy().to_string(),
                        });
                    }
                }
            }
        }
    }

    // Filesystem fallback (used for non-registered vaults / temp copies or when Obsidian is closed)
    let dest_dir = if let Some(folder) = clean_target {
        let Some(vault) = vault_root else {
            anyhow::bail!(
                "Target folder move is only supported for files inside the Obsidian vault"
            );
        };
        let c_vault = vault
            .canonicalize()
            .map_err(|e| anyhow::anyhow!("Invalid Obsidian vault path: {e}"))?;
        let c_file = current_fs_path
            .canonicalize()
            .map_err(|e| anyhow::anyhow!("Invalid source file path: {e}"))?;
        if !c_file.starts_with(&c_vault) {
            anyhow::bail!(
                "Target folder move is only supported for files inside the Obsidian vault"
            );
        }
        let candidate = c_vault.join(folder);
        if candidate.exists() && !candidate.canonicalize()?.starts_with(&c_vault) {
            anyhow::bail!(
                "Invalid target_folder: destination must remain inside the Obsidian vault"
            );
        }
        std::fs::create_dir_all(&candidate)?;
        let c_dest = candidate.canonicalize()?;
        if !c_dest.starts_with(&c_vault) {
            anyhow::bail!(
                "Invalid target_folder: destination resolved outside the Obsidian vault"
            );
        }
        c_dest
    } else {
        let parent = current_fs_path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Missing parent directory"))?
            .to_path_buf();
        std::fs::create_dir_all(&parent)?;
        parent
    };

    let dest_path = dest_dir.join(&final_name);
    if current_fs_path.canonicalize().ok().as_ref() != Some(&dest_path.canonicalize().unwrap_or_else(|_| dest_path.clone())) {
        std::fs::rename(&current_fs_path, &dest_path)?;
    }

    Ok(MoveNoteResult {
        method: "filesystem".to_string(),
        new_path: dest_path
            .canonicalize()
            .unwrap_or(dest_path)
            .to_string_lossy()
            .to_string(),
    })
}

pub fn build_revision_prompt(
    file_path: &str,
    comments: &[DocCommentRecord],
    extra_instructions: Option<&str>,
) -> String {
    let mut out = format!(
        "Revise the markdown file `{file_path}` in place to address the review comments below.\n\n\
        Rules:\n\
        - Edit `{file_path}` directly using your file-editing tools.\n\
        - Preserve existing frontmatter, headings, and formatting unrelated to the comments.\n\
        - Address every comment carefully and report a concise summary of what changed.\n\n\
        Review comments:\n"
    );

    for (idx, c) in comments.iter().enumerate() {
        out.push_str(&format!("\n{}. ", idx + 1));
        if !c.anchor_quote.trim().is_empty() {
            out.push_str(&format!("Target excerpt: \"{}\"\n", c.anchor_quote.trim()));
        } else if let (Some(s), Some(e)) = (c.start_line, c.end_line) {
            out.push_str(&format!("Target lines: {s}-{e}\n"));
        } else {
            out.push_str("Target: General document feedback\n");
        }
        out.push_str(&format!("   Feedback: {}\n", c.body.trim()));
    }

    if let Some(extra) = extra_instructions.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        out.push_str(&format!("\nAdditional instructions:\n{extra}\n"));
    }

    out
}

pub fn build_session_feedback_prompt(
    display_path: &str,
    branch: Option<&str>,
    comments: &[DocCommentRecord],
    extra_instructions: Option<&str>,
) -> String {
    let location = match branch.filter(|b| !b.trim().is_empty()) {
        Some(b) => format!("`{display_path}` (branch `{b}`)"),
        None => format!("`{display_path}`"),
    };
    let mut out = format!(
        "Please update {location} based on my review feedback below:\n"
    );

    for (idx, c) in comments.iter().enumerate() {
        out.push_str(&format!("\n{}. ", idx + 1));
        if !c.anchor_quote.trim().is_empty() {
            out.push_str(&format!("Regarding \"{}\":\n", c.anchor_quote.trim()));
            out.push_str(&format!("   {}\n", c.body.trim()));
        } else if let (Some(s), Some(e)) = (c.start_line, c.end_line) {
            out.push_str(&format!("Lines {s}-{e}:\n   {}\n", c.body.trim()));
        } else {
            out.push_str(&format!("{}\n", c.body.trim()));
        }
    }

    if let Some(extra) = extra_instructions.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        out.push_str(&format!("\nAdditional notes:\n{extra}\n"));
    }

    out
}

// ---------- branch- and worktree-aware markdown link resolution ----------

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn strip_fragment_and_line_suffix(raw: &str) -> String {
    let no_frag = raw.split('#').next().unwrap_or(raw);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    // Strip trailing :123 or :123-456 after .md
    if let Some(colon_idx) = no_query.rfind(':') {
        let suffix = &no_query[colon_idx + 1..];
        let before = &no_query[..colon_idx];
        if before.to_ascii_lowercase().ends_with(".md")
            && !suffix.is_empty()
            && suffix
                .chars()
                .all(|c| c.is_ascii_digit() || c == '-' || c == 'L' || c == 'l')
        {
            return before.to_string();
        }
    }
    no_query.to_string()
}

fn git_cmd_output(dir: &Path, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

fn git_show_file(repo_root: &Path, git_ref: &str, rel_path: &str) -> anyhow::Result<String> {
    let spec = format!("{git_ref}:{rel_path}");
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .args(["show", &spec])
        .output()
        .map_err(|e| anyhow::anyhow!("Failed to run git show: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        anyhow::bail!("Could not read `{rel_path}` at `{git_ref}`: {stderr}");
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn git_ref_has_file(repo_root: &Path, git_ref: &str, rel_path: &str) -> bool {
    let spec = format!("{git_ref}:{rel_path}");
    std::process::Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .args(["cat-file", "-e", &spec])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
struct GitWorktreeInfo {
    path: PathBuf,
    branch: Option<String>,
    is_main: bool,
}

fn list_git_worktrees(dir: &Path) -> Vec<GitWorktreeInfo> {
    let Some(stdout) = git_cmd_output(dir, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    let mut results = Vec::new();
    let mut cur_path: Option<PathBuf> = None;
    let mut cur_branch: Option<String> = None;

    for line in stdout.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            if let Some(prev) = cur_path.take() {
                let is_main = results.is_empty();
                results.push(GitWorktreeInfo {
                    path: prev.canonicalize().unwrap_or(prev),
                    branch: cur_branch.take(),
                    is_main,
                });
            }
            cur_path = Some(PathBuf::from(p.trim()));
            cur_branch = None;
        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
            cur_branch = Some(b.trim().to_string());
        } else if line.trim() == "detached" {
            cur_branch = None;
        }
    }
    if let Some(last) = cur_path {
        let is_main = results.is_empty();
        results.push(GitWorktreeInfo {
            path: last.canonicalize().unwrap_or(last),
            branch: cur_branch,
            is_main,
        });
    }
    results
}

fn parse_github_blob_url(raw: &str) -> Option<(String, String)> {
    // Returns (owner/repo, rest_after_blob_or_raw)
    let stripped = raw
        .strip_prefix("https://github.com/")
        .or_else(|| raw.strip_prefix("http://github.com/"))?;
    let parts: Vec<&str> = stripped.splitn(4, '/').collect();
    if parts.len() == 4 && (parts[2] == "blob" || parts[2] == "raw") {
        let repo = format!("{}/{}", parts[0], parts[1]);
        return Some((repo, parts[3].to_string()));
    }
    None
}

fn split_github_ref_and_path(repo_root: Option<&Path>, rest: &str) -> (Option<String>, String) {
    let segments: Vec<&str> = rest.split('/').collect();
    if segments.len() < 2 {
        return (None, rest.to_string());
    }
    // Try matching multi-segment branch names (e.g. feat/foo) against git refs first.
    if let Some(root) = repo_root {
        if let Some(refs_out) = git_cmd_output(
            root,
            &["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"],
        ) {
            let refs: Vec<String> = refs_out
                .lines()
                .map(|l| l.trim().strip_prefix("origin/").unwrap_or(l.trim()).to_string())
                .filter(|s| !s.is_empty())
                .collect();
            for split_at in (1..segments.len()).rev() {
                let candidate_ref = segments[..split_at].join("/");
                if refs.iter().any(|r| r == &candidate_ref) {
                    return (Some(candidate_ref), segments[split_at..].join("/"));
                }
            }
        }
    }
    (Some(segments[0].to_string()), segments[1..].join("/"))
}

fn normalize_rel_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches("./").trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    for c in Path::new(trimmed).components() {
        match c {
            Component::Normal(os) => parts.push(os.to_string_lossy().to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            _ => return None,
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn find_unique_by_basename(root: &Path, filename: &str) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    let walker = WalkDir::new(root)
        .max_depth(6)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            if !e.file_type().is_dir() {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !matches!(
                name.as_ref(),
                ".git" | ".obsidian" | ".trash" | "node_modules" | "target" | "dist" | ".next" | ".venv"
            )
        });

    for entry in walker.flatten() {
        let p = entry.path();
        if p.is_file() && p.file_name().and_then(|n| n.to_str()) == Some(filename) {
            let mtime = std::fs::metadata(p)
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if best.as_ref().map(|(bt, _)| mtime > *bt).unwrap_or(true) {
                best = Some((mtime, p.to_path_buf()));
            }
        }
    }
    best.map(|(_, p)| p)
}

pub fn resolve_markdown_link(
    raw_href: &str,
    repo_path: Option<&Path>,
    explicit_branch: Option<&str>,
    roots: &[PathBuf],
    github_repo_map: &[(String, String)],
) -> anyhow::Result<ResolvedNote> {
    let trimmed = raw_href.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Empty file path");
    }

    // Already a virtual git:// reference
    if trimmed.starts_with("git://") {
        let target = parse_note_target(trimmed, roots)?;
        if let NoteTarget::GitRef {
            repo_root,
            git_ref,
            rel_path,
        } = &target
        {
            return resolve_markdown_link(
                rel_path,
                Some(repo_root),
                Some(git_ref),
                roots,
                github_repo_map,
            );
        }
    }

    let cleaned = percent_decode(&strip_fragment_and_line_suffix(trimmed));
    let mut requested_branch = explicit_branch
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // 1. Parse GitHub blob URLs, file:// URLs, absolute paths, or relative paths.
    let mut effective_repo: Option<PathBuf> = repo_path.map(|p| p.to_path_buf());
    let mut abs_candidate: Option<PathBuf> = None;
    let mut rel_candidate: Option<String> = None;

    if let Some((gh_repo, rest)) = parse_github_blob_url(&cleaned) {
        if let Some((_, proj_path)) = github_repo_map
            .iter()
            .find(|(gh, _)| gh.eq_ignore_ascii_case(&gh_repo))
        {
            effective_repo = Some(PathBuf::from(proj_path));
        }
        let (url_branch, rel) = split_github_ref_and_path(effective_repo.as_deref(), &rest);
        if requested_branch.is_none() {
            requested_branch = url_branch;
        }
        rel_candidate = normalize_rel_path(&rel);
    } else if let Some(rest) = cleaned.strip_prefix("file://") {
        let path_part = rest.strip_prefix("localhost").unwrap_or(rest);
        abs_candidate = Some(PathBuf::from(path_part));
    } else if Path::new(&cleaned).is_absolute() {
        abs_candidate = Some(PathBuf::from(&cleaned));
    } else {
        rel_candidate = normalize_rel_path(&cleaned);
    }

    // 2. Discover git repo root & worktrees (from effective_repo or abs_candidate's ancestor).
    let git_probe_dir: Option<PathBuf> = effective_repo
        .as_ref()
        .filter(|p| p.is_dir())
        .cloned()
        .or_else(|| {
            abs_candidate.as_ref().and_then(|p| {
                let mut cur = p.as_path();
                while let Some(parent) = cur.parent() {
                    if parent.is_dir() {
                        return Some(parent.to_path_buf());
                    }
                    cur = parent;
                }
                None
            })
        });

    let worktrees = git_probe_dir
        .as_deref()
        .map(list_git_worktrees)
        .unwrap_or_default();
    let main_repo_root: Option<PathBuf> = worktrees
        .first()
        .map(|w| w.path.clone())
        .or_else(|| {
            git_probe_dir
                .as_deref()
                .and_then(|d| git_cmd_output(d, &["rev-parse", "--show-toplevel"]))
                .map(|s| {
                    let p = PathBuf::from(s.trim());
                    p.canonicalize().unwrap_or(p)
                })
        });

    // Build effective allowed roots: configured roots + linked worktrees of any allowed repo.
    let mut effective_roots: Vec<PathBuf> = roots.to_vec();
    if let Some(ref main_root) = main_repo_root {
        if ensure_path_in_roots(main_root, roots).is_ok() {
            for wt in &worktrees {
                effective_roots.push(wt.path.clone());
            }
        }
    }

    // If abs_candidate was given, derive rel_candidate if it sits under any worktree or main_repo_root.
    let mut exact_explicit_file: Option<PathBuf> = None;
    if let Some(ref abs) = abs_candidate {
        let canonical_or_abs = abs.canonicalize().unwrap_or_else(|_| abs.clone());
        if abs.is_file() {
            exact_explicit_file = Some(canonical_or_abs.clone());
        }
        if rel_candidate.is_none() {
            // Check worktrees longest-prefix first so `.worktrees/<branch>/...` strips to the inner rel path.
            let mut sorted_wts = worktrees.clone();
            sorted_wts.sort_by(|a, b| b.path.as_os_str().len().cmp(&a.path.as_os_str().len()));
            for wt in &sorted_wts {
                if let Ok(stripped) = canonical_or_abs.strip_prefix(&wt.path) {
                    rel_candidate = normalize_rel_path(&stripped.to_string_lossy());
                    break;
                }
            }
            if rel_candidate.is_none() {
                if let Some(ref main_root) = main_repo_root {
                    if let Ok(stripped) = canonical_or_abs.strip_prefix(main_root) {
                        rel_candidate = normalize_rel_path(&stripped.to_string_lossy());
                    }
                }
            }
        }
    } else if let Some(ref rel) = rel_candidate {
        // If relative path explicitly starts with `.worktrees/<name>/<inner>`, keep exact file AND inner rel path!
        if let Some(ref repo) = effective_repo.as_ref().or(main_repo_root.as_ref()) {
            let direct = repo.join(rel);
            if direct.is_file() && rel.starts_with(".worktrees/") {
                let canon = direct.canonicalize().unwrap_or(direct);
                exact_explicit_file = Some(canon.clone());
                let mut sorted_wts = worktrees.clone();
                sorted_wts.sort_by(|a, b| b.path.as_os_str().len().cmp(&a.path.as_os_str().len()));
                for wt in &sorted_wts {
                    if let Ok(stripped) = canon.strip_prefix(&wt.path) {
                        rel_candidate = normalize_rel_path(&stripped.to_string_lossy());
                        break;
                    }
                }
            }
        }
    }

    // Non-git direct file case (e.g. Obsidian vault or meeting note).
    if worktrees.is_empty() && main_repo_root.is_none() {
        let target_path = abs_candidate
            .or_else(|| {
                effective_repo
                    .as_ref()
                    .and_then(|r| rel_candidate.as_ref().map(|rel| r.join(rel)))
            })
            .ok_or_else(|| anyhow::anyhow!("Could not resolve path: {raw_href}"))?;
        let safe = ensure_path_in_roots(&target_path, &effective_roots)?;
        let content = std::fs::read_to_string(&safe)
            .map_err(|e| anyhow::anyhow!("File not found: {} ({e})", safe.display()))?;
        let name = safe
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("note.md")
            .to_string();
        return Ok(ResolvedNote {
            path: safe.to_string_lossy().to_string(),
            display_path: rel_candidate.unwrap_or_else(|| name.clone()),
            name,
            content,
            branch: None,
            source_kind: "working_tree".to_string(),
            writable: true,
            repo_root: None,
            variants: Vec::new(),
        });
    }

    // Verify the repo itself is within allowed roots.
    if let Some(ref main_root) = main_repo_root {
        ensure_path_in_roots(main_root, &effective_roots)?;
    }

    // 3. Collect all variants across worktrees and git branches for `rel_candidate`.
    let mut variants: Vec<NoteVariant> = Vec::new();
    let mut wt_mtimes: Vec<(usize, std::time::SystemTime)> = Vec::new();
    let mut covered_branches: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Some(ref rel) = rel_candidate {
        for wt in &worktrees {
            let candidate = wt.path.join(rel);
            if candidate.is_file() {
                if let Ok(safe) = ensure_path_in_roots(&candidate, &effective_roots) {
                    let mtime = std::fs::metadata(&safe)
                        .and_then(|m| m.modified())
                        .unwrap_or(std::time::UNIX_EPOCH);
                    let source_kind = if wt.is_main { "working_tree" } else { "worktree" };
                    let label = match (&wt.branch, wt.is_main) {
                        (Some(b), true) => b.clone(),
                        (Some(b), false) => format!("{b} (worktree)"),
                        (None, true) => "working tree".to_string(),
                        (None, false) => format!(
                            "{} (worktree)",
                            wt.path
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("detached")
                        ),
                    };
                    if let Some(ref b) = wt.branch {
                        covered_branches.insert(b.clone());
                    }
                    let idx = variants.len();
                    variants.push(NoteVariant {
                        label,
                        path: safe.to_string_lossy().to_string(),
                        branch: wt.branch.clone(),
                        source_kind: source_kind.to_string(),
                        writable: true,
                    });
                    wt_mtimes.push((idx, mtime));
                }
            }
        }

        // Also check git branches (explicit branch first, then recent local & remote branches).
        if let Some(ref main_root) = main_repo_root {
            let mut branch_candidates: Vec<String> = Vec::new();
            if let Some(ref b) = requested_branch {
                branch_candidates.push(b.clone());
                if !b.starts_with("origin/") {
                    branch_candidates.push(format!("origin/{b}"));
                }
            }
            if let Some(refs_out) = git_cmd_output(
                main_root,
                &[
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--count=35",
                    "--format=%(refname:short)",
                    "refs/heads",
                    "refs/remotes/origin",
                ],
            ) {
                for line in refs_out.lines() {
                    let r = line.trim();
                    if r.is_empty() || r == "origin/HEAD" || r == "origin" {
                        continue;
                    }
                    if !branch_candidates.iter().any(|existing| existing == r) {
                        branch_candidates.push(r.to_string());
                    }
                }
            }

            let mut git_variants_added = 0usize;
            for git_ref in branch_candidates {
                if git_variants_added >= 10 {
                    break;
                }
                let short_branch = git_ref.strip_prefix("origin/").unwrap_or(&git_ref);
                if covered_branches.contains(short_branch) {
                    continue;
                }
                if git_ref_has_file(main_root, &git_ref, rel) {
                    covered_branches.insert(short_branch.to_string());
                    variants.push(NoteVariant {
                        label: format!("{git_ref} (branch)"),
                        path: format_git_ref_path(main_root, &git_ref, rel),
                        branch: Some(git_ref.clone()),
                        source_kind: "git_ref".to_string(),
                        writable: false,
                    });
                    git_variants_added += 1;
                }
            }
        }
    }

    // 4. Pick the best variant.
    let chosen: Option<NoteVariant> = if let Some(ref want_branch) = requested_branch {
        // Explicit branch requested: prefer matching worktree, else matching git_ref.
        let want_short = want_branch.strip_prefix("origin/").unwrap_or(want_branch);
        variants
            .iter()
            .find(|v| {
                v.writable
                    && v.branch
                        .as_deref()
                        .map(|b| b == want_branch || b == want_short)
                        .unwrap_or(false)
            })
            .or_else(|| {
                variants.iter().find(|v| {
                    v.branch
                        .as_deref()
                        .map(|b| {
                            b == want_branch
                                || b == want_short
                                || b.strip_prefix("origin/") == Some(want_short)
                        })
                        .unwrap_or(false)
                })
            })
            .cloned()
    } else if let Some(ref exact) = exact_explicit_file {
        let exact_str = exact.to_string_lossy();
        variants
            .iter()
            .find(|v| v.path == exact_str.as_ref())
            .cloned()
            .or_else(|| {
                ensure_path_in_roots(exact, &effective_roots)
                    .ok()
                    .map(|safe| NoteVariant {
                        label: "working tree".to_string(),
                        path: safe.to_string_lossy().to_string(),
                        branch: None,
                        source_kind: "working_tree".to_string(),
                        writable: true,
                    })
            })
    } else if !wt_mtimes.is_empty() {
        // Pick the worktree/working_tree with the most recent mtime (so an updated PRD in a worktree wins over an older draft).
        wt_mtimes
            .iter()
            .max_by_key(|(_, mt)| *mt)
            .map(|(idx, _)| variants[*idx].clone())
    } else {
        variants.first().cloned()
    };

    // 5. Fallback: search by basename inside main_repo_root (including .worktrees).
    let chosen = match chosen {
        Some(v) => v,
        None => {
            let filename = rel_candidate
                .as_deref()
                .and_then(|r| Path::new(r).file_name().and_then(|n| n.to_str()))
                .or_else(|| {
                    abs_candidate
                        .as_deref()
                        .and_then(|p| p.file_name().and_then(|n| n.to_str()))
                });
            if let (Some(main_root), Some(fname)) = (main_repo_root.as_ref(), filename) {
                if let Some(found) = find_unique_by_basename(main_root, fname) {
                    let safe = ensure_path_in_roots(&found, &effective_roots)?;
                    let matched_wt = worktrees
                        .iter()
                        .filter(|w| safe.starts_with(&w.path))
                        .max_by_key(|w| w.path.as_os_str().len());
                    let source_kind = matched_wt
                        .map(|w| if w.is_main { "working_tree" } else { "worktree" })
                        .unwrap_or("working_tree");
                    let branch = matched_wt.and_then(|w| w.branch.clone());
                    let label = branch
                        .clone()
                        .unwrap_or_else(|| source_kind.replace('_', " "));
                    let v = NoteVariant {
                        label,
                        path: safe.to_string_lossy().to_string(),
                        branch,
                        source_kind: source_kind.to_string(),
                        writable: true,
                    };
                    variants.push(v.clone());
                    v
                } else {
                    anyhow::bail!("Markdown file not found in working tree, worktrees, or branches: {raw_href}");
                }
            } else {
                anyhow::bail!("Markdown file not found: {raw_href}");
            }
        }
    };

    let target = parse_note_target(&chosen.path, &effective_roots)?;
    let content = read_note_target(&target)?;
    let display_path = rel_candidate.unwrap_or_else(|| target.display_name());
    let name = target.display_name();

    Ok(ResolvedNote {
        path: chosen.path,
        display_path,
        name,
        content,
        branch: chosen.branch,
        source_kind: chosen.source_kind,
        writable: chosen.writable,
        repo_root: main_repo_root.map(|p| p.to_string_lossy().to_string()),
        variants,
    })
}

// ---------- jev meeting insights ----------

/// A choice made at least this confidently counts as the meeting's project.
const MEETING_PROJECT_MIN_CONFIDENCE: f64 = 0.6;
/// Probability bands for "has action items for me".
const ACTION_YES_MIN: f64 = 0.75;
const ACTION_NO_MAX: f64 = 0.2;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MeetingProject {
    pub id: String,
    pub name: String,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct MeetingInsights {
    pub project: Option<MeetingProject>,
    /// `Some(true/false)` only outside the abstain band.
    pub has_action_items: Option<bool>,
    pub action_items_confidence: Option<f64>,
}

/// Names offered to jev: unique, non-empty, never the reserved `none`, at most 200.
pub fn meeting_project_options(projects: &[(String, String)]) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    projects
        .iter()
        .filter(|(_, n)| !n.trim().is_empty() && !n.eq_ignore_ascii_case("none") && seen.insert(n.clone()))
        .take(200)
        .cloned()
        .collect()
}

pub fn insights_from(
    options: &[(String, String)],
    project_choice: Option<(String, f64)>,
    action_p: Option<f64>,
) -> MeetingInsights {
    let project = project_choice.and_then(|(name, conf)| {
        if conf < MEETING_PROJECT_MIN_CONFIDENCE {
            return None;
        }
        options
            .iter()
            .find(|(_, n)| *n == name)
            .map(|(id, n)| MeetingProject { id: id.clone(), name: n.clone(), confidence: conf })
    });
    let has_action_items = action_p.and_then(|p| {
        if p >= ACTION_YES_MIN {
            Some(true)
        } else if p <= ACTION_NO_MAX {
            Some(false)
        } else {
            None
        }
    });
    MeetingInsights { project, has_action_items, action_items_confidence: action_p }
}

/// jev reading of one meeting note: its main project and whether it holds action items for the author.
/// `projects`: (id, name). Returns `None` when jev is off or fails.
pub async fn meeting_insights(
    pool: &sqlx::SqlitePool,
    projects: &[(String, String)],
    content: &str,
) -> Option<MeetingInsights> {
    use crate::services::jev;
    let options = meeting_project_options(projects);
    let mut opts: Vec<(&str, Option<&str>)> = options.iter().map(|(_, n)| (n.as_str(), None)).collect();
    opts.push(("none", Some("no registered project, or several equally")));
    let questions = serde_json::json!({
        "project": jev::choice("Which registered project is this meeting note mainly about?", &opts),
        "actions": jev::noul(
            "Does this meeting note contain action items assigned to me, the person who wrote the note?",
            Some("a follow-up or to-do is assigned to the note author (me, or unnamed 'I'll ...')"),
            Some("no action items, or they all belong to other people"),
        ),
    });
    let ans = jev::eval(pool, "notes.meeting_insights", serde_json::json!(content), questions, 86_400)
        .await
        .ok()?;
    Some(insights_from(&options, ans.choice("project"), ans.noul("actions")))
}

#[cfg(test)]
mod insights_tests {
    use super::*;

    fn opts() -> Vec<(String, String)> {
        vec![("1".into(), "atlas".into()), ("2".into(), "none".into()), ("3".into(), "atlas".into()), ("4".into(), "bop".into())]
    }

    #[test]
    fn options_skip_none_and_dupes() {
        let o = meeting_project_options(&opts());
        assert_eq!(o.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(), vec!["atlas", "bop"]);
    }

    #[test]
    fn maps_choice_and_bands() {
        let o = meeting_project_options(&opts());
        let i = insights_from(&o, Some(("bop".into(), 0.8)), Some(0.9));
        assert_eq!(i.project.unwrap().id, "4");
        assert_eq!(i.has_action_items, Some(true));
        let i = insights_from(&o, Some(("none".into(), 0.9)), Some(0.5));
        assert!(i.project.is_none() && i.has_action_items.is_none());
        let i = insights_from(&o, Some(("atlas".into(), 0.4)), Some(0.1));
        assert!(i.project.is_none());
        assert_eq!(i.has_action_items, Some(false));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_meeting_manager_filenames() {
        let (d, t, title) =
            parse_meeting_filename("2026-11-17 0902 Team Standup- Mobile Launch.md");
        assert_eq!(d.as_deref(), Some("2026-11-17"));
        assert_eq!(t.as_deref(), Some("09:02"));
        assert_eq!(title.as_deref(), Some("Team Standup- Mobile Launch"));

        let (d2, _, _) = parse_meeting_filename("random-note.md");
        assert!(d2.is_none());
    }

    #[test]
    fn enforces_safe_root_path_guard() {
        let tmp = TempDir::new().unwrap();
        let allowed = tmp.path().join("vault");
        std::fs::create_dir_all(&allowed).unwrap();
        let ok_file = allowed.join("note.md");
        std::fs::write(&ok_file, "# hi").unwrap();

        let outside = tmp.path().join("secret.txt");
        std::fs::write(&outside, "nope").unwrap();

        assert!(ensure_path_in_roots(&ok_file, &[allowed.clone()]).is_ok());
        assert!(ensure_path_in_roots(&outside, &[allowed]).is_err());
    }

    #[test]
    fn builds_structured_revision_prompt() {
        let comments = vec![DocCommentRecord {
            id: "c1".to_string(),
            file_path: "/tmp/doc.md".to_string(),
            anchor_quote: "old phrase".to_string(),
            anchor_prefix: None,
            anchor_suffix: None,
            start_line: None,
            end_line: None,
            body: "Make this clearer".to_string(),
            status: "open".to_string(),
            dispatched_run_id: None,
            created_at: "2026-12-09".to_string(),
        }];
        let prompt = build_revision_prompt("/tmp/doc.md", &comments, Some("Keep it brief"));
        assert!(prompt.contains("old phrase"));
        assert!(prompt.contains("Make this clearer"));
        assert!(prompt.contains("Keep it brief"));
    }

    #[test]
    fn splits_crlf_frontmatter_and_empty_body() {
        let crlf = "---\r\ntitle: Hello\r\ntags: [a, b]\r\n---\r\n\r\n# Heading\r\nFirst paragraph line.\r\n";
        let (fm, body) = split_frontmatter(crlf);
        assert_eq!(fm, "title: Hello\r\ntags: [a, b]");
        assert!(body.contains("First paragraph line."));

        let empty_body_lf = "---\ntitle: OnlyFrontmatter\n---";
        let (fm2, body2) = split_frontmatter(empty_body_lf);
        assert_eq!(fm2, "title: OnlyFrontmatter");
        assert_eq!(body2, "");

        let empty_body_crlf = "\u{feff}---\r\ntitle: CrlfEmpty\r\n---\r\n";
        let (fm3, body3) = split_frontmatter(empty_body_crlf);
        assert_eq!(fm3, "title: CrlfEmpty");
        assert_eq!(body3, "");

        let tmp = TempDir::new().unwrap();
        let f1 = tmp.path().join("crlf.md");
        std::fs::write(&f1, crlf).unwrap();
        assert_eq!(read_preview(&f1), "First paragraph line.");

        let f2 = tmp.path().join("empty_body.md");
        std::fs::write(&f2, empty_body_lf).unwrap();
        assert_eq!(read_preview(&f2), "");
    }

    #[test]
    fn detects_registered_obsidian_vault_by_canonical_path() {
        let tmp = TempDir::new().unwrap();
        let vault_dir = tmp.path().join("MyNotes");
        let other_dir = tmp.path().join("TempNotes");
        std::fs::create_dir_all(&vault_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();

        let obs_json = tmp.path().join("obsidian.json");
        std::fs::write(
            &obs_json,
            serde_json::json!({
                "vaults": {
                    "abc123": { "path": vault_dir.to_string_lossy(), "open": true }
                }
            })
            .to_string(),
        )
        .unwrap();

        let c_vault = vault_dir.canonicalize().unwrap();
        let c_other = other_dir.canonicalize().unwrap();
        assert_eq!(
            registered_obsidian_vault_name_from_files(&c_vault, &[obs_json.clone()]),
            Some("MyNotes".to_string())
        );
        assert_eq!(
            registered_obsidian_vault_name_from_files(&c_other, &[obs_json]),
            None
        );
    }

    #[tokio::test]
    async fn move_or_rename_note_uses_filesystem_for_unregistered_temp_vault() {
        let tmp = TempDir::new().unwrap();
        let vault = tmp.path().join("temp-vault");
        std::fs::create_dir_all(&vault).unwrap();
        let note = vault.join("draft.md");
        std::fs::write(&note, "# Draft\nBody").unwrap();

        let res = move_or_rename_note(Some(&vault), &note, Some("renamed"), Some("archive/2026"))
            .await
            .unwrap();
        assert_eq!(res.method, "filesystem");
        assert!(!note.exists());
        let expected = vault.join("archive/2026/renamed.md").canonicalize().unwrap();
        assert_eq!(PathBuf::from(&res.new_path), expected);
        assert!(expected.is_file());
    }

    #[tokio::test]
    async fn rejects_target_folder_move_when_vault_root_is_none() {
        let tmp = TempDir::new().unwrap();
        let note = tmp.path().join("external.md");
        std::fs::write(&note, "# External").unwrap();

        let unique_folder = "wb_test_should_never_exist_in_cwd_9f2a";
        let res = move_or_rename_note(None, &note, Some("renamed"), Some(unique_folder)).await;
        assert!(res.is_err());
        assert!(note.is_file());
        assert!(!Path::new(unique_folder).exists());
    }

    #[tokio::test]
    async fn rejects_target_folder_move_for_file_outside_vault_root() {
        let tmp = TempDir::new().unwrap();
        let vault = tmp.path().join("vault");
        let meetings = tmp.path().join("meetings");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::create_dir_all(&meetings).unwrap();

        let outside_note = meetings.join("standup.md");
        std::fs::write(&outside_note, "# Standup").unwrap();

        let res =
            move_or_rename_note(Some(&vault), &outside_note, Some("renamed"), Some("sub")).await;
        assert!(res.is_err());
        assert!(outside_note.is_file());
        assert!(!vault.join("sub").exists());

        // Rename-only (target_folder = None) on file outside vault still works in-place
        let renamed_res =
            move_or_rename_note(Some(&vault), &outside_note, Some("standup-v2"), None)
                .await
                .unwrap();
        assert_eq!(renamed_res.method, "filesystem");
        assert!(!outside_note.exists());
        assert!(meetings.join("standup-v2.md").is_file());
    }

    #[test]
    fn resolves_markdown_links_across_worktrees_branches_and_github_urls() {
        let tmp = TempDir::new().unwrap();
        let repo = tmp.path().join("acme-docs");
        std::fs::create_dir_all(&repo).unwrap();

        let git = |dir: &Path, args: &[&str]| {
            let status = std::process::Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(args)
                .env("GIT_AUTHOR_NAME", "Test")
                .env("GIT_AUTHOR_EMAIL", "test@example.com")
                .env("GIT_COMMITTER_NAME", "Test")
                .env("GIT_COMMITTER_EMAIL", "test@example.com")
                .status()
                .unwrap();
            assert!(status.success(), "git {:?} failed", args);
        };

        git(&repo, &["init", "-b", "staging"]);
        std::fs::write(repo.join("README.md"), "# Acme Docs\n").unwrap();
        git(&repo, &["add", "README.md"]);
        git(&repo, &["commit", "-m", "init"]);

        // 1. Create a branch-only PRD (committed on prd-archive-review, no worktree).
        git(&repo, &["checkout", "-b", "prd-archive-review"]);
        std::fs::create_dir_all(repo.join("docs/prds/archive")).unwrap();
        std::fs::write(
            repo.join("docs/prds/archive/old.md"),
            "# Archive PRD\nBranch-only content.\n",
        )
        .unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "docs: add archive PRD"]);
        git(&repo, &["checkout", "staging"]);
        assert!(!repo.join("docs/prds/archive/old.md").exists());

        // 2. Create a worktree PRD like create-prd step 8 does (.worktrees/prd-billing-review).
        let wt_dir = repo.join(".worktrees/prd-billing-review");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                "prd-billing-review",
                wt_dir.to_str().unwrap(),
                "staging",
            ],
        );
        std::fs::create_dir_all(wt_dir.join("docs/prds/billing")).unwrap();
        std::fs::write(
            wt_dir.join("docs/prds/billing/invoices.md"),
            "# Billing Invoices PRD\nIn review in worktree.\n",
        )
        .unwrap();
        git(&wt_dir, &["add", "."]);
        git(&wt_dir, &["commit", "-m", "docs: add billing PRD for review"]);

        let roots = vec![repo.clone()];
        let gh_map = vec![("acme/docs".to_string(), repo.to_string_lossy().to_string())];

        // Relative path with line anchor -> resolves into the worktree!
        let r1 = resolve_markdown_link(
            "docs/prds/billing/invoices.md#L10-L20",
            Some(&repo),
            None,
            &roots,
            &gh_map,
        )
        .unwrap();
        assert_eq!(r1.source_kind, "worktree");
        assert_eq!(r1.branch.as_deref(), Some("prd-billing-review"));
        assert!(r1.writable);
        assert!(r1.content.contains("In review in worktree."));

        // file:// pointing to main checkout path (doesn't exist there) -> falls back to worktree!
        let file_url = format!(
            "file://{}/docs/prds/billing/invoices.md",
            repo.canonicalize().unwrap().to_string_lossy()
        );
        let r2 = resolve_markdown_link(&file_url, Some(&repo), None, &roots, &gh_map).unwrap();
        assert_eq!(r2.source_kind, "worktree");
        assert_eq!(r2.branch.as_deref(), Some("prd-billing-review"));

        // GitHub blob URL -> matches repo & branch and resolves to live worktree!
        let r3 = resolve_markdown_link(
            "https://github.com/acme/docs/blob/prd-billing-review/docs/prds/billing/invoices.md",
            None,
            None,
            &roots,
            &gh_map,
        )
        .unwrap();
        assert_eq!(r3.source_kind, "worktree");
        assert_eq!(r3.branch.as_deref(), Some("prd-billing-review"));

        // Branch-only PRD (not in any worktree) -> resolves via git_ref and supports parse_note_target!
        let r4 = resolve_markdown_link(
            "docs/prds/archive/old.md",
            Some(&repo),
            None,
            &roots,
            &gh_map,
        )
        .unwrap();
        assert_eq!(r4.source_kind, "git_ref");
        assert_eq!(r4.branch.as_deref(), Some("prd-archive-review"));
        assert!(!r4.writable);
        assert!(r4.content.contains("Branch-only content."));
        let parsed = parse_note_target(&r4.path, &roots).unwrap();
        let reread = read_note_target(&parsed).unwrap();
        assert_eq!(reread, r4.content);
    }
}
