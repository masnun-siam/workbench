use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use tokio::process::Command;
use uuid::Uuid;
use walkdir::{DirEntry, WalkDir};

use crate::models::ProjectRecord;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredProject {
    pub name: String,
    pub path: String,
    pub kind: String, // "repo" | "product_docs"
    pub github_repo: Option<String>,
    pub repos_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitStatusInfo {
    pub branch: String,
    pub dirty_count: usize,
    pub worktrees: Vec<WorktreeEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeEntry {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
}

fn should_skip_dir(entry: &DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    matches!(
        name.as_ref(),
        ".git"
            | "node_modules"
            | "target"
            | ".worktrees"
            | "dist"
            | ".next"
            | "vendor"
            | ".venv"
            | ".cargo"
            | "__pycache__"
    )
}

pub fn scan_workspace_roots(roots: &[String]) -> Vec<DiscoveredProject> {
    let mut seen_paths = HashSet::new();
    let mut results = Vec::new();

    for root in roots {
        let root_path = PathBuf::from(root);
        if !root_path.is_dir() {
            continue;
        }

        let walker = WalkDir::new(&root_path)
            .max_depth(3)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !should_skip_dir(e));

        for entry in walker.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let repos_json_path = path.join(".blubird/repos.json");
            let is_git = path.join(".git").exists();

            if !repos_json_path.is_file() && !is_git {
                continue;
            }

            let canonical = path
                .canonicalize()
                .unwrap_or_else(|_| path.to_path_buf())
                .to_string_lossy()
                .to_string();

            if !seen_paths.insert(canonical.clone()) {
                continue;
            }

            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| canonical.clone());

            let github_repo = if is_git {
                read_github_repo_from_git(path)
            } else {
                None
            };

            let (kind, repos_json) = if repos_json_path.is_file() {
                let raw = std::fs::read_to_string(&repos_json_path).ok();
                ("product_docs".to_string(), raw)
            } else {
                ("repo".to_string(), None)
            };

            results.push(DiscoveredProject {
                name,
                path: canonical,
                kind,
                github_repo,
                repos_json,
            });
        }
    }

    results.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    results
}

pub fn read_github_repo_from_git(repo_path: &Path) -> Option<String> {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["remote", "get-url", "origin"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_github_slug(&url)
}

pub fn parse_github_slug(remote_url: &str) -> Option<String> {
    let trimmed = remote_url.trim().trim_end_matches(".git");
    if let Some(idx) = trimmed.find("github.com:") {
        let mut slug = &trimmed[idx + "github.com:".len()..];
        // ssh://git@github.com:443/owner/repo: the segment after the colon is a port.
        if let Some((first, rest)) = slug.split_once('/') {
            if !first.is_empty() && first.chars().all(|c| c.is_ascii_digit()) {
                slug = rest;
            }
        }
        return validate_slug(slug);
    }
    if let Some(idx) = trimmed.find("github.com/") {
        let slug = &trimmed[idx + "github.com/".len()..];
        return validate_slug(slug);
    }
    None
}

fn validate_slug(s: &str) -> Option<String> {
    let clean = s.trim_matches('/');
    let mut parts = clean.split('/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

/// A project that exists only on a machine: its `path` is the synthetic `hc://<host id><path>`.
/// Local-path consumers (git status, make, summary, mentions on the hub) must skip these.
pub fn is_remote_only(p: &ProjectRecord) -> bool {
    p.path.starts_with("hc://")
}

/// 400-able reason when a hub-local feature is asked of a remote-only project.
pub fn ensure_local(p: &ProjectRecord) -> Result<(), String> {
    if is_remote_only(p) {
        Err(format!("{} exists only on a remote machine; this is not available for remote projects", p.name))
    } else {
        Ok(())
    }
}

pub async fn upsert_discovered_projects(
    pool: &SqlitePool,
    discovered: Vec<DiscoveredProject>,
) -> anyhow::Result<Vec<ProjectRecord>> {
    prune_removed_projects(pool).await?;
    let now = Utc::now().to_rfc3339();
    for item in discovered {
        let existing: Option<(String,)> =
            sqlx::query_as("SELECT id FROM projects WHERE path = ?")
                .bind(&item.path)
                .fetch_optional(pool)
                .await?;

        if let Some((id,)) = existing {
            sqlx::query(
                "UPDATE projects SET name = ?, kind = ?, github_repo = COALESCE(?, github_repo), repos_json = COALESCE(?, repos_json) WHERE id = ?",
            )
            .bind(&item.name)
            .bind(&item.kind)
            .bind(&item.github_repo)
            .bind(&item.repos_json)
            .bind(id)
            .execute(pool)
            .await?;
        } else {
            let id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO projects (id, name, path, kind, github_repo, parent_product_id, repos_json, discovered_auto, pinned, created_at)
                 VALUES (?, ?, ?, ?, ?, NULL, ?, 1, 0, ?)",
            )
            .bind(id)
            .bind(&item.name)
            .bind(&item.path)
            .bind(&item.kind)
            .bind(&item.github_repo)
            .bind(&item.repos_json)
            .bind(&now)
            .execute(pool)
            .await?;
        }
    }

    let all: Vec<ProjectRecord> =
        sqlx::query_as("SELECT * FROM projects ORDER BY pinned DESC, LOWER(name) ASC")
            .fetch_all(pool)
            .await?;
    Ok(all)
}

/// Deletes projects whose folder was removed from disk. A row is kept when the nearest
/// existing ancestor is a top-level dir (`/`, `/Volumes`, `/mnt`…): that looks like a
/// detached drive, and pruning would wipe pins and settings until it is remounted.
pub async fn prune_removed_projects(pool: &SqlitePool) -> anyhow::Result<()> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, path FROM projects")
        .fetch_all(pool)
        .await?;
    for (id, path) in rows {
        // Remote-only projects live and die with their scan (`hosts::apply_scan`).
        if path.starts_with("hc://") {
            continue;
        }
        if folder_was_removed(Path::new(&path)) {
            sqlx::query("DELETE FROM projects WHERE id = ?")
                .bind(&id)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

fn folder_was_removed(path: &Path) -> bool {
    if path.exists() {
        return false;
    }
    let Some(existing) = path.ancestors().skip(1).find(|a| a.is_dir()) else {
        return false;
    };
    // Depth of the nearest existing ancestor: "/" = 1, "/Volumes" = 2.
    existing.components().count() > 2
}

/// All projects for the list view, after pruning removed folders; on an empty table,
/// seeds it from the workspace roots.
/// A project's primary GitHub repository in comparable form: trimmed,
/// without a trailing `.git` or `/`, lower-cased. `None` when there is none.
pub fn normalize_repo(s: &str) -> Option<String> {
    let t = s.trim().trim_end_matches('/');
    let t = t.strip_suffix(".git").unwrap_or(t).trim_end_matches('/');
    (!t.is_empty()).then(|| t.to_lowercase())
}

/// `duplicate_of` per project id (epic #1 D5/D7): projects sharing a primary
/// repository form a group ordered by `created_at` (ties by id); every member
/// points to the earliest, and the earliest points to the next-earliest.
pub fn duplicate_map(projects: &[ProjectRecord]) -> std::collections::HashMap<String, String> {
    let mut groups: std::collections::HashMap<String, Vec<&ProjectRecord>> = std::collections::HashMap::new();
    for p in projects {
        if let Some(key) = p.github_repo.as_deref().and_then(normalize_repo) {
            groups.entry(key).or_default().push(p);
        }
    }
    let mut out = std::collections::HashMap::new();
    for mut members in groups.into_values() {
        if members.len() < 2 {
            continue;
        }
        members.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        let earliest = members[0].id.clone();
        out.insert(earliest.clone(), members[1].id.clone());
        for m in &members[1..] {
            out.insert(m.id.clone(), earliest.clone());
        }
    }
    out
}

pub async fn list_projects(pool: &SqlitePool) -> anyhow::Result<Vec<ProjectRecord>> {
    prune_removed_projects(pool).await?;
    let rows: Vec<ProjectRecord> =
        sqlx::query_as("SELECT * FROM projects ORDER BY pinned DESC, LOWER(name) ASC")
            .fetch_all(pool)
            .await?;
    if rows.is_empty() {
        let settings = crate::db::get_settings(pool).await?;
        let discovered = scan_workspace_roots(&settings.workspace_roots);
        if !discovered.is_empty() {
            return upsert_discovered_projects(pool, discovered).await;
        }
    }
    Ok(rows)
}

/// Extracts GitHub repo slugs listed in a `.blubird/repos.json` file (supports array or object shapes).
pub fn extract_product_repos(repos_json: &str) -> Vec<(String, Option<String>)> {
    let Ok(val) = serde_json::from_str::<Value>(repos_json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    match &val {
        Value::Array(items) => {
            for item in items {
                collect_repo_entry(item, None, &mut out);
            }
        }
        Value::Object(map) => {
            if let Some(arr) = map.get("repos").and_then(|v| v.as_array()) {
                for item in arr {
                    collect_repo_entry(item, None, &mut out);
                }
            } else {
                for (k, v) in map {
                    collect_repo_entry(v, Some(k.as_str()), &mut out);
                }
            }
        }
        _ => {}
    }
    out
}

fn collect_repo_entry(val: &Value, key_hint: Option<&str>, out: &mut Vec<(String, Option<String>)>) {
    match val {
        Value::String(s) => {
            if s.contains('/') {
                out.push((s.clone(), key_hint.map(|k| k.to_string())));
            }
        }
        Value::Object(obj) => {
            let gh = obj
                .get("github")
                .or_else(|| obj.get("repo"))
                .or_else(|| obj.get("github_repo"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let path = obj
                .get("path")
                .or_else(|| obj.get("local_path"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if let Some(slug) = gh {
                out.push((slug, path));
            } else if let Some(k) = key_hint {
                if k.contains('/') {
                    out.push((k.to_string(), path));
                }
            }
        }
        _ => {}
    }
}

pub async fn get_git_status(repo_path: &Path) -> anyhow::Result<GitStatusInfo> {
    let branch_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .await?;
    let branch = String::from_utf8_lossy(&branch_out.stdout)
        .trim()
        .to_string();

    let status_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["status", "--porcelain"])
        .output()
        .await?;
    let dirty_count = String::from_utf8_lossy(&status_out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();

    let wt_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["worktree", "list", "--porcelain"])
        .output()
        .await?;
    let wt_str = String::from_utf8_lossy(&wt_out.stdout);
    let mut worktrees = Vec::new();
    let mut current: Option<WorktreeEntry> = None;

    for line in wt_str.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            if let Some(prev) = current.take() {
                worktrees.push(prev);
            }
            current = Some(WorktreeEntry {
                path: p.to_string(),
                head: None,
                branch: None,
            });
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            if let Some(wt) = current.as_mut() {
                wt.head = Some(h.to_string());
            }
        } else if let Some(b) = line.strip_prefix("branch ") {
            if let Some(wt) = current.as_mut() {
                wt.branch = Some(b.trim_start_matches("refs/heads/").to_string());
            }
        }
    }
    if let Some(last) = current {
        worktrees.push(last);
    }

    Ok(GitStatusInfo {
        branch,
        dirty_count,
        worktrees,
    })
}

/// One entry of a product's `.blubird/repos.json`, resolved against the Documentation Repo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MapEntry {
    pub name: String,
    pub role: Option<String>,
    pub repo: Option<String>,
    /// Path as written in the map (relative to the Documentation Repo).
    pub rel_path: String,
    /// Absolute, normalised path on this machine.
    pub abs_path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrdFile {
    /// Path relative to the repo root, as the skills take it (`docs/prds/<module>/<feature>.md`).
    pub path: String,
    pub module: Option<String>,
    pub title: Option<String>,
    pub status: Option<String>,
    pub slug: Option<String>,
    pub modified: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowContext {
    pub map: Vec<MapEntry>,
    /// The map lists only the Documentation Repo itself (`"path": "."`), or there is no map.
    pub monorepo: bool,
    pub prds: Vec<PrdFile>,
    /// Module names from docs/business and docs/prds.
    pub modules: Vec<String>,
}

fn normalise(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn read_repo_map(docs_path: &Path, repos_json: Option<&str>) -> Vec<MapEntry> {
    let Some(val) = repos_json.and_then(|r| serde_json::from_str::<Value>(r).ok()) else {
        return Vec::new();
    };
    let items = match &val {
        Value::Array(a) => a.clone(),
        Value::Object(m) => m.get("repos").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
        _ => Vec::new(),
    };
    items
        .iter()
        .filter_map(|it| {
            let o = it.as_object()?;
            let s = |k: &str| o.get(k).and_then(|v| v.as_str()).map(str::to_string);
            let repo = s("repo").or_else(|| s("github")).or_else(|| s("github_repo"));
            let rel = s("path").or_else(|| s("local_path")).unwrap_or_else(|| ".".into());
            let name = s("name").or_else(|| repo.as_ref().and_then(|r| r.rsplit('/').next().map(str::to_string)))?;
            let abs = normalise(&docs_path.join(&rel));
            Some(MapEntry {
                name,
                role: s("role"),
                repo,
                rel_path: rel,
                exists: abs.is_dir(),
                abs_path: abs.canonicalize().unwrap_or(abs).to_string_lossy().to_string(),
            })
        })
        .collect()
}

fn prd_header(text: &str) -> (Option<String>, Option<String>, Option<String>) {
    let title = text
        .lines()
        .find(|l| l.starts_with("# "))
        .map(|l| l.trim_start_matches("# ").trim_start_matches("PRD — ").trim_start_matches("PRD - ").trim().to_string());
    let field = |key: &str| -> Option<String> {
        let line = text.lines().take(15).find(|l| l.contains(key))?;
        let after = &line[line.find(key)? + key.len()..];
        let v = after.split('·').next()?.trim().trim_matches('`').trim().to_string();
        (!v.is_empty() && !v.starts_with('<')).then_some(v)
    };
    (title, field("**Status:**"), field("**Slug:**"))
}

pub fn flow_context(docs_path: &Path, repos_json: Option<&str>) -> FlowContext {
    let map = read_repo_map(docs_path, repos_json);
    let docs_abs = docs_path.canonicalize().unwrap_or_else(|_| docs_path.to_path_buf());
    let monorepo = map.is_empty()
        || map.iter().all(|e| Path::new(&e.abs_path) == docs_abs.as_path());

    let mut prds = Vec::new();
    let prd_root = docs_path.join("docs/prds");
    for entry in WalkDir::new(&prd_root).max_depth(3).into_iter().flatten() {
        let p = entry.path();
        if !p.is_file() || p.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if fname.eq_ignore_ascii_case("README.md") || fname.starts_with('_') {
            continue;
        }
        let rel = p.strip_prefix(docs_path).unwrap_or(p).to_string_lossy().to_string();
        let module = p
            .parent()
            .filter(|d| *d != prd_root.as_path())
            .and_then(|d| d.file_name())
            .map(|n| n.to_string_lossy().to_string());
        let text = std::fs::read_to_string(p).unwrap_or_default();
        let (title, status, slug) = prd_header(&text);
        // Notes kept beside PRDs (open questions, indexes) carry no PRD header.
        if status.is_none() && slug.is_none() {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        prds.push(PrdFile { path: rel, module, title, status, slug, modified });
    }
    prds.sort_by(|a, b| b.modified.cmp(&a.modified));

    let mut modules: Vec<String> = Vec::new();
    for dir in ["docs/business", "docs/prds"] {
        if let Ok(rd) = std::fs::read_dir(docs_path.join(dir)) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if e.path().is_dir() && !n.starts_with('.') && n != "checklists" && !modules.contains(&n) {
                    modules.push(n);
                }
            }
        }
    }
    modules.sort();
    FlowContext { map, monorepo, prds, modules }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_https_and_ssh_github_remotes() {
        assert_eq!(
            parse_github_slug("git@github.com:blubird-interactiveltd/bop-bd.git"),
            Some("blubird-interactiveltd/bop-bd".to_string())
        );
        assert_eq!(
            parse_github_slug("ssh://git@ssh.github.com:443/masnun-siam/setu.git"),
            Some("masnun-siam/setu".to_string())
        );
        assert_eq!(
            parse_github_slug("https://github.com/masnun-siam/workbench.git"),
            Some("masnun-siam/workbench".to_string())
        );
    }

    #[test]
    fn scans_repos_and_product_docs() {
        let tmp = TempDir::new().unwrap();
        let repo_dir = tmp.path().join("my-repo");
        std::fs::create_dir_all(repo_dir.join(".git")).unwrap();

        let docs_dir = tmp.path().join("my-product-docs");
        std::fs::create_dir_all(docs_dir.join(".blubird")).unwrap();
        std::fs::write(
            docs_dir.join(".blubird/repos.json"),
            r#"{"repos":[{"github":"org/api","path":"../api"}]}"#,
        )
        .unwrap();

        let found = scan_workspace_roots(&[tmp.path().to_string_lossy().to_string()]);
        assert_eq!(found.len(), 2);
        assert!(found.iter().any(|p| p.name == "my-repo" && p.kind == "repo"));
        assert!(found
            .iter()
            .any(|p| p.name == "my-product-docs" && p.kind == "product_docs"));
    }

    #[tokio::test]
    async fn removed_folder_drops_out_of_projects_list() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        let root = tmp.path().join("ws");
        let gone = root.join("gone-repo");
        std::fs::create_dir_all(gone.join(".git")).unwrap();
        std::fs::create_dir_all(root.join("kept-repo/.git")).unwrap();
        let roots = vec![root.to_string_lossy().to_string()];

        upsert_discovered_projects(&pool, scan_workspace_roots(&roots)).await.unwrap();
        std::fs::remove_dir_all(&gone).unwrap();

        let rescanned = upsert_discovered_projects(&pool, scan_workspace_roots(&roots)).await.unwrap();
        let names: Vec<_> = rescanned.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["kept-repo"], "rescan after folder removal");

        let listed = list_projects(&pool).await.unwrap();
        let names: Vec<_> = listed.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["kept-repo"], "plain list after folder removal");

        // Parent folder deleted too: still pruned.
        let backup = root.join("backup");
        std::fs::create_dir_all(backup.join("nested-repo/.git")).unwrap();
        let backup_roots = vec![backup.to_string_lossy().to_string()];
        upsert_discovered_projects(&pool, scan_workspace_roots(&backup_roots)).await.unwrap();
        std::fs::remove_dir_all(&backup).unwrap();

        // Unmounted volume (nearest existing ancestor is "/"): kept.
        let offline = DiscoveredProject {
            name: "offline-repo".into(),
            path: "/workbench-test-unmounted-volume/repo".into(),
            kind: "repo".into(),
            github_repo: None,
            repos_json: None,
        };
        upsert_discovered_projects(&pool, vec![offline]).await.unwrap();

        let listed = list_projects(&pool).await.unwrap();
        let names: Vec<_> = listed.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["kept-repo", "offline-repo"], "parent removed vs unmounted");
    }

    #[test]
    fn flow_context_reads_map_prds_and_modules() {
        let tmp = TempDir::new().unwrap();
        let docs = tmp.path().join("docs-repo");
        std::fs::create_dir_all(docs.join("docs/prds/billing")).unwrap();
        std::fs::create_dir_all(docs.join("docs/business/billing")).unwrap();
        std::fs::create_dir_all(tmp.path().join("api")).unwrap();
        std::fs::write(
            docs.join("docs/prds/billing/export.md"),
            "# PRD — Invoice export\n\n**Status:** Approved · **Date:** 2026-01-01 · **Slug:** `invoice-export` · **Owner:** x\n",
        )
        .unwrap();
        let mono = flow_context(&docs, Some(r#"{"repos":[{"name":"docs","path":"."}]}"#));
        assert!(mono.monorepo);
        assert_eq!(mono.prds.len(), 1);
        assert_eq!(mono.prds[0].path, "docs/prds/billing/export.md");
        assert_eq!(mono.prds[0].slug.as_deref(), Some("invoice-export"));
        assert_eq!(mono.prds[0].status.as_deref(), Some("Approved"));
        assert_eq!(mono.prds[0].title.as_deref(), Some("Invoice export"));
        assert_eq!(mono.modules, vec!["billing".to_string()]);

        let multi = flow_context(
            &docs,
            Some(r#"{"repos":[{"name":"docs","path":"."},{"name":"api","repo":"o/api","path":"../api"},{"name":"web","path":"../web"}]}"#),
        );
        assert!(!multi.monorepo);
        let api = multi.map.iter().find(|e| e.name == "api").unwrap();
        assert!(api.exists && api.abs_path.ends_with("/api"));
        assert!(!multi.map.iter().find(|e| e.name == "web").unwrap().exists);
    }

    #[test]
    fn normalize_repo_compares_case_and_git_suffix_insensitively() {
        assert_eq!(normalize_repo("Org/Repo").as_deref(), Some("org/repo"));
        assert_eq!(normalize_repo(" org/repo.git ").as_deref(), Some("org/repo"));
        assert_eq!(normalize_repo("org/repo/").as_deref(), Some("org/repo"));
        assert_eq!(normalize_repo("  "), None);
    }

    #[test]
    fn duplicate_map_points_members_to_earliest_and_earliest_to_next() {
        let p = |id: &str, repo: Option<&str>, created: &str| ProjectRecord {
            id: id.into(),
            name: id.into(),
            path: format!("/tmp/{id}"),
            kind: "repo".into(),
            github_repo: repo.map(str::to_string),
            parent_product_id: None,
            repos_json: None,
            discovered_auto: 0,
            pinned: 0,
            created_at: created.into(),
            vibexp_team_id: None,
            vibexp_project_id: None,
            cleanup_config_json: None,
            default_host_id: None,
        };
        let list = vec![
            p("c", Some("org/repo"), "2026-03-01"),
            p("a", Some("Org/Repo"), "2026-01-01"),
            p("b2", Some("org/repo.git"), "2026-02-01"),
            p("b1", Some("org/repo.git"), "2026-02-01"),
            p("x", None, "2026-01-01"),
            p("y", Some(""), "2026-01-01"),
            p("z", Some(""), "2026-01-02"),
            p("solo", Some("org/solo"), "2026-01-01"),
        ];
        let m = duplicate_map(&list);
        assert_eq!(m.get("a").map(String::as_str), Some("b1"), "ties broken by id");
        assert_eq!(m.get("b1").map(String::as_str), Some("a"));
        assert_eq!(m.get("b2").map(String::as_str), Some("a"));
        assert_eq!(m.get("c").map(String::as_str), Some("a"));
        for none in ["x", "y", "z", "solo"] {
            assert!(!m.contains_key(none), "{none}");
        }
    }
}
