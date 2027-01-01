use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use walkdir::WalkDir;

use crate::{
    models::{ProjectRecord, RunRecord},
    services::{
        coordinator_monitor::{self, CoordinatorRunSummary},
        github,
        projects::{self, GitStatusInfo},
        pty::PtySessionInfo,
    },
};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectCleanupConfig {
    #[serde(default)]
    pub allow_library_cleanup: bool,
    #[serde(default = "default_true")]
    pub clean_node: bool,
    #[serde(default = "default_true")]
    pub clean_flutter: bool,
    #[serde(default = "default_true")]
    pub clean_rust: bool,
    #[serde(default = "default_true")]
    pub clean_gradle: bool,
    #[serde(default = "default_true")]
    pub clean_php: bool,
    #[serde(default = "default_true")]
    pub clean_python: bool,
}

impl Default for ProjectCleanupConfig {
    fn default() -> Self {
        Self {
            allow_library_cleanup: false,
            clean_node: true,
            clean_flutter: true,
            clean_rust: true,
            clean_gradle: true,
            clean_php: true,
            clean_python: true,
        }
    }
}

impl ProjectCleanupConfig {
    pub fn from_json(raw: Option<&str>) -> Self {
        raw.and_then(|s| serde_json::from_str::<Self>(s).ok())
            .unwrap_or_default()
    }

    pub fn allows_ecosystem(&self, ecosystem: &str) -> bool {
        if !self.allow_library_cleanup {
            return false;
        }
        match ecosystem {
            "node" => self.clean_node,
            "flutter" => self.clean_flutter,
            "rust" => self.clean_rust,
            "gradle" => self.clean_gradle,
            "php" => self.clean_php,
            "python" => self.clean_python,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseReadiness {
    pub head_branch: String,
    pub base_branch: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoSummaryInfo {
    pub name: String,
    pub role: Option<String>,
    pub github_repo: Option<String>,
    pub path: String,
    pub exists: bool,
    pub is_docs_repo: bool,
    pub git: Option<GitStatusInfo>,
    pub branches: Vec<String>,
    pub release_readiness: Option<ReleaseReadiness>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectSummaryResponse {
    pub project_id: String,
    pub repos: Vec<RepoSummaryInfo>,
    pub coordinators: Vec<CoordinatorRunSummary>,
    pub active_runs: Vec<RunRecord>,
    pub active_pty_sessions: Vec<PtySessionInfo>,
    pub cleanup_config: ProjectCleanupConfig,
    /// Recent branch-sync outcomes and epic-closing runs (in memory, since the daemon started).
    #[serde(default)]
    pub maintenance: crate::services::git_maintenance::MaintenanceStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectGitActionResult {
    pub ok: bool,
    pub action: String,
    pub repo_path: String,
    pub output: String,
    pub git: Option<GitStatusInfo>,
    pub branches: Vec<String>,
    pub release_readiness: Option<ReleaseReadiness>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupWorktreeCandidate {
    pub repo_path: String,
    pub repo_name: String,
    pub worktree_path: String,
    pub branch: Option<String>,
    pub reason: String, // "git_merged" | "pr_merged"
    pub pr_number: Option<i64>,
    pub dirty_count: usize,
    pub coordinator_active: bool,
    pub safe_to_remove: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupIssueCandidate {
    pub github_repo: String,
    pub issue_number: i64,
    pub issue_title: String,
    pub pr_number: i64,
    pub pr_title: String,
    pub pr_base_branch: String,
    pub pr_merged_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupCacheCandidate {
    pub id: String,
    pub repo_path: String,
    pub repo_name: String,
    pub ecosystem: String, // "node" | "flutter" | "rust" | "gradle" | "php" | "python"
    pub label: String,
    pub paths: Vec<String>,
    pub use_flutter_clean: bool,
    pub size_bytes: u64,
    pub allowed_by_config: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupPreviewResponse {
    pub project_id: String,
    pub config: ProjectCleanupConfig,
    pub worktrees: Vec<CleanupWorktreeCandidate>,
    pub issues: Vec<CleanupIssueCandidate>,
    pub caches: Vec<CleanupCacheCandidate>,
    pub total_reclaimable_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CleanupWorktreeTarget {
    pub repo_path: String,
    pub worktree_path: String,
    pub branch: Option<String>,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CleanupIssueTarget {
    pub github_repo: String,
    pub issue_number: i64,
    pub pr_number: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CleanupRunReq {
    #[serde(default)]
    pub worktrees: Vec<CleanupWorktreeTarget>,
    #[serde(default)]
    pub issues: Vec<CleanupIssueTarget>,
    #[serde(default)]
    pub cache_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanupRunResult {
    pub removed_worktrees: Vec<String>,
    pub closed_issues: Vec<String>,
    pub cleaned_caches: Vec<String>,
    pub reclaimed_bytes: u64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedRepo {
    pub name: String,
    pub role: Option<String>,
    pub github_repo: Option<String>,
    pub path: String,
    pub exists: bool,
    pub is_docs_repo: bool,
}

pub fn resolve_project_repos(proj: &ProjectRecord) -> Vec<ResolvedRepo> {
    let docs_path = PathBuf::from(&proj.path);
    let docs_abs = docs_path
        .canonicalize()
        .unwrap_or_else(|_| docs_path.clone())
        .to_string_lossy()
        .to_string();

    let live_repos_json = std::fs::read_to_string(docs_path.join(".blubird/repos.json")).ok();
    let effective_json = live_repos_json.as_deref().or(proj.repos_json.as_deref());
    let map = projects::read_repo_map(&docs_path, effective_json);

    let mut out: Vec<ResolvedRepo> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();

    if proj.kind == "product_docs" && !map.is_empty() {
        for entry in map {
            let is_docs = entry.abs_path == docs_abs
                || entry
                    .role
                    .as_deref()
                    .map(|r| r.eq_ignore_ascii_case("docs"))
                    .unwrap_or(false);
            if seen_paths.insert(entry.abs_path.clone()) {
                out.push(ResolvedRepo {
                    name: entry.name,
                    role: entry.role,
                    github_repo: entry.repo.or_else(|| {
                        if entry.exists {
                            projects::read_github_repo_from_git(Path::new(&entry.abs_path))
                        } else {
                            None
                        }
                    }),
                    path: entry.abs_path,
                    exists: entry.exists,
                    is_docs_repo: is_docs,
                });
            }
        }
        if seen_paths.insert(docs_abs.clone()) {
            out.push(ResolvedRepo {
                name: proj.name.clone(),
                role: Some("docs".to_string()),
                github_repo: proj.github_repo.clone(),
                path: docs_abs,
                exists: docs_path.is_dir(),
                is_docs_repo: true,
            });
        }
    } else {
        out.push(ResolvedRepo {
            name: proj.name.clone(),
            role: None,
            github_repo: proj.github_repo.clone(),
            path: docs_abs,
            exists: docs_path.is_dir(),
            is_docs_repo: proj.kind == "product_docs",
        });
    }

    out
}

pub fn validate_repo_path(proj: &ProjectRecord, requested: Option<&str>) -> anyhow::Result<PathBuf> {
    let allowed = resolve_project_repos(proj);
    let target = match requested.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => PathBuf::from(&proj.path),
    };
    let canonical = target
        .canonicalize()
        .unwrap_or_else(|_| target.clone())
        .to_string_lossy()
        .to_string();

    if allowed.iter().any(|r| r.path == canonical) {
        if !Path::new(&canonical).is_dir() {
            anyhow::bail!("Repository directory does not exist: {canonical}");
        }
        Ok(PathBuf::from(canonical))
    } else {
        anyhow::bail!("Repository path is not part of this project: {canonical}");
    }
}

pub async fn list_git_branches(repo_path: &Path) -> Vec<String> {
    let out = match Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["branch", "-a", "--format=%(refname:short)"])
        .output()
        .await
    {
        Ok(o) if o.status.success() => o,
        _ => return Vec::new(),
    };

    let raw = String::from_utf8_lossy(&out.stdout);
    normalize_branch_list(raw.lines())
}

fn normalize_branch_list<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut locals: Vec<String> = Vec::new();
    let mut local_set: HashSet<String> = HashSet::new();
    let mut remotes: Vec<String> = Vec::new();

    for line in lines {
        let b = line.trim();
        if b.is_empty() || b == "origin" || b == "origin/HEAD" || b.contains("->") {
            continue;
        }
        if let Some(rest) = b.strip_prefix("origin/") {
            if !rest.is_empty() && rest != "HEAD" {
                remotes.push(b.to_string());
            }
        } else if local_set.insert(b.to_string()) {
            locals.push(b.to_string());
        }
    }

    let mut out = locals;
    for r in remotes {
        let short = r.trim_start_matches("origin/");
        if !local_set.contains(short) && !out.contains(&r) {
            out.push(r);
        }
    }
    out
}

async fn git_ref_exists(repo_path: &Path, git_ref: &str) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--verify", "--quiet", git_ref])
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub async fn get_release_readiness(repo_path: &Path) -> Option<ReleaseReadiness> {
    let head_ref = if git_ref_exists(repo_path, "refs/remotes/origin/staging").await {
        ("origin/staging", "staging")
    } else if git_ref_exists(repo_path, "refs/heads/staging").await {
        ("staging", "staging")
    } else {
        return None;
    };

    let base_ref = if git_ref_exists(repo_path, "refs/remotes/origin/master").await {
        ("origin/master", "master")
    } else if git_ref_exists(repo_path, "refs/remotes/origin/main").await {
        ("origin/main", "main")
    } else if git_ref_exists(repo_path, "refs/heads/master").await {
        ("master", "master")
    } else if git_ref_exists(repo_path, "refs/heads/main").await {
        ("main", "main")
    } else {
        return None;
    };

    let out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args([
            "rev-list",
            "--left-right",
            "--count",
            &format!("{}...{}", base_ref.0, head_ref.0),
        ])
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let mut nums = text.split_whitespace();
    let behind = nums.next()?.parse::<usize>().ok()?;
    let ahead = nums.next()?.parse::<usize>().ok()?;

    Some(ReleaseReadiness {
        head_branch: head_ref.1.to_string(),
        base_branch: base_ref.1.to_string(),
        ahead,
        behind,
    })
}

pub async fn build_repo_summary(repo: ResolvedRepo) -> RepoSummaryInfo {
    if !repo.exists {
        return RepoSummaryInfo {
            name: repo.name,
            role: repo.role,
            github_repo: repo.github_repo,
            path: repo.path,
            exists: false,
            is_docs_repo: repo.is_docs_repo,
            git: None,
            branches: Vec::new(),
            release_readiness: None,
        };
    }

    let p = PathBuf::from(&repo.path);
    let (git, branches, release_readiness) = tokio::join!(
        projects::get_git_status(&p),
        list_git_branches(&p),
        get_release_readiness(&p)
    );

    RepoSummaryInfo {
        name: repo.name,
        role: repo.role,
        github_repo: repo.github_repo,
        path: repo.path,
        exists: true,
        is_docs_repo: repo.is_docs_repo,
        git: git.ok(),
        branches,
        release_readiness,
    }
}

pub async fn run_git_action(
    repo_path: &Path,
    action: &str,
    branch: Option<&str>,
) -> anyhow::Result<ProjectGitActionResult> {
    let output_str = match action {
        "fetch" => {
            let out = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["fetch", "--prune"])
                .output()
                .await?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                anyhow::bail!("git fetch failed: {err}");
            }
            let combined = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            if combined.trim().is_empty() {
                "Fetched latest refs from origin.".to_string()
            } else {
                combined.trim().to_string()
            }
        }
        "pull" => {
            let out = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["pull", "--ff-only"])
                .output()
                .await?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                anyhow::bail!("git pull --ff-only failed: {err}");
            }
            let combined = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            combined.trim().to_string()
        }
        "checkout" => {
            let target = branch
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow::anyhow!("branch is required for checkout"))?;
            if target.starts_with('-') {
                anyhow::bail!("Invalid branch name: {target}");
            }
            let status = projects::get_git_status(repo_path).await?;
            if status.dirty_count > 0 {
                anyhow::bail!(
                    "Working tree has {} uncommitted changes — commit or stash before switching branches",
                    status.dirty_count
                );
            }
            let checkout_arg = target.strip_prefix("origin/").unwrap_or(target);
            let out = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["checkout", checkout_arg])
                .output()
                .await?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                anyhow::bail!("git checkout failed: {err}");
            }
            format!("Switched to branch '{checkout_arg}'")
        }
        "prune_worktrees" => {
            let out = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["worktree", "prune", "-v"])
                .output()
                .await?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                anyhow::bail!("git worktree prune failed: {err}");
            }
            let combined = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            if combined.trim().is_empty() {
                "No stale worktrees to prune.".to_string()
            } else {
                combined.trim().to_string()
            }
        }
        other => anyhow::bail!("Unsupported git action: {other}"),
    };

    let (git, branches, release_readiness) = tokio::join!(
        projects::get_git_status(repo_path),
        list_git_branches(repo_path),
        get_release_readiness(repo_path)
    );

    Ok(ProjectGitActionResult {
        ok: true,
        action: action.to_string(),
        repo_path: repo_path.to_string_lossy().to_string(),
        output: output_str,
        git: git.ok(),
        branches,
        release_readiness,
    })
}

pub fn filter_project_coordinators(
    all_runs: Vec<CoordinatorRunSummary>,
    repos: &[ResolvedRepo],
) -> Vec<CoordinatorRunSummary> {
    let repo_slugs: HashSet<String> = repos
        .iter()
        .filter_map(|r| r.github_repo.as_ref().map(|s| s.to_ascii_lowercase()))
        .collect();
    let repo_paths: Vec<String> = repos.iter().map(|r| r.path.clone()).collect();

    let mut matched: Vec<CoordinatorRunSummary> = all_runs
        .into_iter()
        .filter(|run| {
            let repo_match = run
                .repo
                .as_deref()
                .map(|r| repo_slugs.contains(&r.to_ascii_lowercase()))
                .unwrap_or(false);
            let path_match = run
                .launch_path
                .as_deref()
                .map(|lp| {
                    repo_paths
                        .iter()
                        .any(|rp| lp == rp || lp.starts_with(&format!("{rp}/")))
                })
                .unwrap_or(false);
            let child_match = run
                .children
                .iter()
                .filter_map(|c| c.repo.as_deref())
                .any(|r| repo_slugs.contains(&r.to_ascii_lowercase()));
            repo_match || path_match || child_match
        })
        .collect();

    // Live / paused runs first, then most recent
    matched.sort_by(|a, b| {
        b.is_live
            .cmp(&a.is_live)
            .then_with(|| b.started.cmp(&a.started))
    });
    matched
}

// ---------------------------------------------------------------------------
// Project Cleanup (Preview + Execution)
// ---------------------------------------------------------------------------

async fn git_merged_branches(repo_path: &Path) -> HashSet<String> {
    let mut merged = HashSet::new();
    for target in [
        "origin/master",
        "origin/main",
        "origin/staging",
        "master",
        "main",
        "staging",
    ] {
        if !git_ref_exists(repo_path, target).await {
            continue;
        }
        if let Ok(out) = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["branch", "--merged", target, "--format=%(refname:short)"])
            .output()
            .await
        {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let b = line.trim();
                    if !b.is_empty()
                        && !matches!(b, "master" | "main" | "staging" | "develop" | "HEAD")
                    {
                        merged.insert(b.to_string());
                    }
                }
            }
        }
    }
    merged
}

fn dir_size_bytes(path: &Path) -> u64 {
    if !path.exists() {
        return 0;
    }
    let mut total = 0u64;
    for entry in WalkDir::new(path).follow_links(false).into_iter().flatten() {
        if entry.file_type().is_file() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn detect_caches_in_dir(
    repo_path: &str,
    repo_name: &str,
    dir: &Path,
    rel_prefix: &str,
    config: &ProjectCleanupConfig,
    out: &mut Vec<CleanupCacheCandidate>,
) {
    let fmt_label = |base: &str| {
        if rel_prefix.is_empty() {
            base.to_string()
        } else {
            format!("{rel_prefix}/{base}")
        }
    };
    let make_id = |eco: &str, key: &str| {
        if rel_prefix.is_empty() {
            format!("{repo_path}::{eco}::{key}")
        } else {
            format!("{repo_path}::{eco}::{rel_prefix}/{key}")
        }
    };

    // Node
    if dir.join("package.json").is_file() {
        for folder in ["node_modules", ".next", "dist", ".turbo"] {
            let target = dir.join(folder);
            if target.is_dir() {
                let size = dir_size_bytes(&target);
                if size > 0 {
                    out.push(CleanupCacheCandidate {
                        id: make_id("node", folder),
                        repo_path: repo_path.to_string(),
                        repo_name: repo_name.to_string(),
                        ecosystem: "node".to_string(),
                        label: fmt_label(folder),
                        paths: vec![target.to_string_lossy().to_string()],
                        use_flutter_clean: false,
                        size_bytes: size,
                        allowed_by_config: config.allows_ecosystem("node"),
                    });
                }
            }
        }
    }

    // Flutter / Dart
    if dir.join("pubspec.yaml").is_file() {
        let mut paths = Vec::new();
        let mut size = 0u64;
        for folder in ["build", ".dart_tool"] {
            let target = dir.join(folder);
            if target.is_dir() {
                size = size.saturating_add(dir_size_bytes(&target));
                paths.push(target.to_string_lossy().to_string());
            }
        }
        if !paths.is_empty() && size > 0 {
            out.push(CleanupCacheCandidate {
                id: make_id("flutter", "flutter_clean"),
                repo_path: dir.to_string_lossy().to_string(),
                repo_name: repo_name.to_string(),
                ecosystem: "flutter".to_string(),
                label: fmt_label("flutter clean (build, .dart_tool)"),
                paths,
                use_flutter_clean: true,
                size_bytes: size,
                allowed_by_config: config.allows_ecosystem("flutter"),
            });
        }
    }

    // Rust
    if dir.join("Cargo.toml").is_file() {
        let target = dir.join("target");
        if target.is_dir() {
            let size = dir_size_bytes(&target);
            if size > 0 {
                out.push(CleanupCacheCandidate {
                    id: make_id("rust", "target"),
                    repo_path: repo_path.to_string(),
                    repo_name: repo_name.to_string(),
                    ecosystem: "rust".to_string(),
                    label: fmt_label("target/"),
                    paths: vec![target.to_string_lossy().to_string()],
                    use_flutter_clean: false,
                    size_bytes: size,
                    allowed_by_config: config.allows_ecosystem("rust"),
                });
            }
        }
    }

    // Gradle / Android
    if dir.join("build.gradle").is_file()
        || dir.join("build.gradle.kts").is_file()
        || dir.join("gradlew").is_file()
    {
        for folder in [".gradle", "build", "app/build"] {
            let target = dir.join(folder);
            if target.is_dir() {
                let size = dir_size_bytes(&target);
                if size > 0 {
                    out.push(CleanupCacheCandidate {
                        id: make_id("gradle", folder),
                        repo_path: repo_path.to_string(),
                        repo_name: repo_name.to_string(),
                        ecosystem: "gradle".to_string(),
                        label: fmt_label(folder),
                        paths: vec![target.to_string_lossy().to_string()],
                        use_flutter_clean: false,
                        size_bytes: size,
                        allowed_by_config: config.allows_ecosystem("gradle"),
                    });
                }
            }
        }
    }

    // PHP / Composer
    if dir.join("composer.json").is_file() {
        let target = dir.join("vendor");
        if target.is_dir() {
            let size = dir_size_bytes(&target);
            if size > 0 {
                out.push(CleanupCacheCandidate {
                    id: make_id("php", "vendor"),
                    repo_path: repo_path.to_string(),
                    repo_name: repo_name.to_string(),
                    ecosystem: "php".to_string(),
                    label: fmt_label("vendor/"),
                    paths: vec![target.to_string_lossy().to_string()],
                    use_flutter_clean: false,
                    size_bytes: size,
                    allowed_by_config: config.allows_ecosystem("php"),
                });
            }
        }
    }

    // Python
    if dir.join("pyproject.toml").is_file() || dir.join("requirements.txt").is_file() {
        for folder in [".venv", "venv"] {
            let target = dir.join(folder);
            if target.is_dir() {
                let size = dir_size_bytes(&target);
                if size > 0 {
                    out.push(CleanupCacheCandidate {
                        id: make_id("python", folder),
                        repo_path: repo_path.to_string(),
                        repo_name: repo_name.to_string(),
                        ecosystem: "python".to_string(),
                        label: fmt_label(folder),
                        paths: vec![target.to_string_lossy().to_string()],
                        use_flutter_clean: false,
                        size_bytes: size,
                        allowed_by_config: config.allows_ecosystem("python"),
                    });
                }
            }
        }
    }
}

fn scan_repo_caches(
    repos: &[ResolvedRepo],
    config: &ProjectCleanupConfig,
) -> Vec<CleanupCacheCandidate> {
    let mut out = Vec::new();
    for repo in repos {
        if !repo.exists {
            continue;
        }
        let root = PathBuf::from(&repo.path);
        detect_caches_in_dir(&repo.path, &repo.name, &root, "", config, &mut out);

        // Also scan 1-level-deep subdirectories for monorepos (e.g. web/, server/, android/)
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                let sub = entry.path();
                if !sub.is_dir() {
                    continue;
                }
                let Some(name) = sub.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if name.starts_with('.')
                    || matches!(
                        name,
                        "node_modules" | "target" | "vendor" | "build" | "dist" | "worktrees"
                    )
                {
                    continue;
                }
                detect_caches_in_dir(&repo.path, &repo.name, &sub, name, config, &mut out);
            }
        }
    }
    out.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    out
}

pub async fn preview_cleanup(proj: &ProjectRecord) -> CleanupPreviewResponse {
    let config = ProjectCleanupConfig::from_json(proj.cleanup_config_json.as_deref());
    let repos = resolve_project_repos(proj);
    let claimed_issues = coordinator_monitor::active_claimed_issues(None);

    // 1. Fetch recent merged PRs + open issues per unique GitHub repo
    let mut unique_slugs: Vec<String> = Vec::new();
    for r in &repos {
        if let Some(slug) = &r.github_repo {
            if !unique_slugs.contains(slug) {
                unique_slugs.push(slug.clone());
            }
        }
    }

    let mut merged_prs_by_repo: HashMap<String, Vec<github::MergedPrInfo>> = HashMap::new();
    let mut issue_candidates: Vec<CleanupIssueCandidate> = Vec::new();
    let mut seen_issue_keys: HashSet<(String, i64)> = HashSet::new();

    for slug in unique_slugs.into_iter().take(6) {
        let (merged_res, open_issues_res) = tokio::join!(
            github::list_recent_merged_prs(&slug, 60),
            github::list_issues(&slug, "open", None, None, 100)
        );
        let merged_prs = merged_res.unwrap_or_default();
        if let Ok(open_issues) = open_issues_res {
            let open_map: HashMap<i64, String> = open_issues
                .into_iter()
                .map(|i| (i.number, i.title))
                .collect();
            for pr in &merged_prs {
                for &inum in &pr.closing_issue_numbers {
                    if let Some(title) = open_map.get(&inum) {
                        if seen_issue_keys.insert((slug.clone(), inum)) {
                            issue_candidates.push(CleanupIssueCandidate {
                                github_repo: slug.clone(),
                                issue_number: inum,
                                issue_title: title.clone(),
                                pr_number: pr.number,
                                pr_title: pr.title.clone(),
                                pr_base_branch: pr.base_ref_name.clone(),
                                pr_merged_at: pr.merged_at.clone(),
                            });
                        }
                    }
                }
            }
        }
        merged_prs_by_repo.insert(slug, merged_prs);
    }

    // 2. Scan secondary worktrees per repo
    let mut worktree_candidates: Vec<CleanupWorktreeCandidate> = Vec::new();
    for repo in &repos {
        if !repo.exists {
            continue;
        }
        let repo_root = PathBuf::from(&repo.path);
        let Ok(status) = projects::get_git_status(&repo_root).await else {
            continue;
        };
        if status.worktrees.len() <= 1 {
            continue;
        }
        let git_merged = git_merged_branches(&repo_root).await;
        let merged_prs = repo
            .github_repo
            .as_ref()
            .and_then(|s| merged_prs_by_repo.get(s));

        for wt in status.worktrees.iter().skip(1) {
            let wt_path = PathBuf::from(&wt.path);
            let wt_canon = wt_path
                .canonicalize()
                .unwrap_or_else(|_| wt_path.clone())
                .to_string_lossy()
                .to_string();
            if wt_canon == repo.path {
                continue;
            }
            let Some(branch) = wt.branch.as_deref() else {
                continue;
            };

            let pr_match = merged_prs.and_then(|prs| {
                prs.iter()
                    .find(|p| p.head_ref_name == branch)
                    .map(|p| p.number)
            });
            let is_git_merged = git_merged.contains(branch);

            if pr_match.is_none() && !is_git_merged {
                continue;
            }

            let dirty_count = if wt_path.is_dir() {
                projects::get_git_status(&wt_path)
                    .await
                    .map(|s| s.dirty_count)
                    .unwrap_or(0)
            } else {
                0
            };

            // Check if any claimed coordinator issue number appears in branch/path
            let coordinator_active = repo
                .github_repo
                .as_ref()
                .map(|slug| {
                    claimed_issues.iter().any(|(s, num)| {
                        s.eq_ignore_ascii_case(slug)
                            && (branch.contains(&num.to_string())
                                || wt.path.contains(&num.to_string()))
                    })
                })
                .unwrap_or(false);

            let wt_path_clone = wt_path.clone();
            let size_bytes = tokio::task::spawn_blocking(move || dir_size_bytes(&wt_path_clone))
                .await
                .unwrap_or(0);

            let reason = if pr_match.is_some() {
                "pr_merged"
            } else {
                "git_merged"
            };

            worktree_candidates.push(CleanupWorktreeCandidate {
                repo_path: repo.path.clone(),
                repo_name: repo.name.clone(),
                worktree_path: wt.path.clone(),
                branch: Some(branch.to_string()),
                reason: reason.to_string(),
                pr_number: pr_match,
                dirty_count,
                coordinator_active,
                safe_to_remove: dirty_count == 0 && !coordinator_active,
                size_bytes,
            });
        }
    }

    // 3. Scan project-local caches in blocking thread
    let repos_clone = repos.clone();
    let cfg_clone = config.clone();
    let caches = tokio::task::spawn_blocking(move || scan_repo_caches(&repos_clone, &cfg_clone))
        .await
        .unwrap_or_default();

    let wt_bytes: u64 = worktree_candidates
        .iter()
        .filter(|w| w.safe_to_remove)
        .map(|w| w.size_bytes)
        .sum();
    let cache_bytes: u64 = caches
        .iter()
        .filter(|c| c.allowed_by_config)
        .map(|c| c.size_bytes)
        .sum();

    CleanupPreviewResponse {
        project_id: proj.id.clone(),
        config,
        worktrees: worktree_candidates,
        issues: issue_candidates,
        caches,
        total_reclaimable_bytes: wt_bytes.saturating_add(cache_bytes),
    }
}

pub async fn run_cleanup(proj: &ProjectRecord, req: CleanupRunReq) -> CleanupRunResult {
    let config = ProjectCleanupConfig::from_json(proj.cleanup_config_json.as_deref());
    let repos = resolve_project_repos(proj);
    let allowed_repo_paths: HashSet<String> = repos.iter().map(|r| r.path.clone()).collect();
    let allowed_gh_repos: HashSet<String> = repos
        .iter()
        .filter_map(|r| r.github_repo.as_ref().map(|s| s.to_ascii_lowercase()))
        .collect();

    let mut result = CleanupRunResult::default();

    // 1. Remove selected worktrees
    for wt in req.worktrees {
        let repo_canon = PathBuf::from(&wt.repo_path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(&wt.repo_path))
            .to_string_lossy()
            .to_string();
        if !allowed_repo_paths.contains(&repo_canon) {
            result
                .errors
                .push(format!("Rejected worktree repo outside project: {}", wt.repo_path));
            continue;
        }
        let wt_path = PathBuf::from(&wt.worktree_path);
        let wt_canon = wt_path
            .canonicalize()
            .unwrap_or_else(|_| wt_path.clone())
            .to_string_lossy()
            .to_string();
        if wt_canon == repo_canon {
            result
                .errors
                .push("Refused to remove main repository worktree".to_string());
            continue;
        }

        let wt_clone = wt_path.clone();
        let size = tokio::task::spawn_blocking(move || dir_size_bytes(&wt_clone))
            .await
            .unwrap_or(0);

        let mut args = vec!["worktree", "remove"];
        if wt.force {
            args.push("--force");
        }
        args.push(&wt.worktree_path);

        match Command::new("git")
            .arg("-C")
            .arg(&repo_canon)
            .args(&args)
            .output()
            .await
        {
            Ok(out) if out.status.success() => {
                result.removed_worktrees.push(wt.worktree_path.clone());
                result.reclaimed_bytes = result.reclaimed_bytes.saturating_add(size);
                if let Some(branch) = wt.branch.as_deref().filter(|b| !b.is_empty()) {
                    let _ = Command::new("git")
                        .arg("-C")
                        .arg(&repo_canon)
                        .args(["branch", "-D", branch])
                        .output()
                        .await;
                }
                let _ = Command::new("git")
                    .arg("-C")
                    .arg(&repo_canon)
                    .args(["worktree", "prune"])
                    .output()
                    .await;
            }
            Ok(out) => {
                result.errors.push(format!(
                    "Failed to remove worktree {}: {}",
                    wt.worktree_path,
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Err(e) => {
                result.errors.push(format!(
                    "Failed to remove worktree {}: {e}",
                    wt.worktree_path
                ));
            }
        }
    }

    // 2. Close selected issues
    for issue in req.issues {
        if !allowed_gh_repos.contains(&issue.github_repo.to_ascii_lowercase()) {
            result.errors.push(format!(
                "Rejected issue repo outside project: {}",
                issue.github_repo
            ));
            continue;
        }
        let comment = issue
            .pr_number
            .map(|pr| format!("Closed via Workbench cleanup (merged in PR #{pr})."));
        match github::close_issue(&issue.github_repo, issue.issue_number, comment.as_deref()).await {
            Ok(()) => {
                result
                    .closed_issues
                    .push(format!("{}#{}", issue.github_repo, issue.issue_number));
            }
            Err(e) => {
                result.errors.push(format!(
                    "Failed to close {}#{}: {e}",
                    issue.github_repo, issue.issue_number
                ));
            }
        }
    }

    // 3. Clean selected caches (strictly validated against freshly scanned caches + config!)
    if !req.cache_ids.is_empty() {
        if !config.allow_library_cleanup {
            result.errors.push(
                "Library & cache cleanup is disabled for this project — enable permission first."
                    .to_string(),
            );
        } else {
            let repos_clone = repos.clone();
            let cfg_clone = config.clone();
            let scanned = tokio::task::spawn_blocking(move || scan_repo_caches(&repos_clone, &cfg_clone))
                .await
                .unwrap_or_default();
            let by_id: HashMap<String, CleanupCacheCandidate> =
                scanned.into_iter().map(|c| (c.id.clone(), c)).collect();

            for cid in req.cache_ids {
                let Some(cand) = by_id.get(&cid) else {
                    continue;
                };
                if !cand.allowed_by_config {
                    result.errors.push(format!(
                        "Cache '{}' ({}) is disabled in project cleanup permissions.",
                        cand.label, cand.ecosystem
                    ));
                    continue;
                }

                let mut ok = false;
                if cand.use_flutter_clean {
                    if let Ok(out) = Command::new("flutter")
                        .arg("clean")
                        .current_dir(&cand.repo_path)
                        .output()
                        .await
                    {
                        if out.status.success() {
                            ok = true;
                        }
                    }
                }
                if !ok {
                    let paths = cand.paths.clone();
                    let rm_res = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                        for p in paths {
                            let pb = PathBuf::from(&p);
                            if pb.is_dir() {
                                std::fs::remove_dir_all(&pb)?;
                            }
                        }
                        Ok(())
                    })
                    .await;
                    match rm_res {
                        Ok(Ok(())) => ok = true,
                        Ok(Err(e)) => result
                            .errors
                            .push(format!("Failed to clean {}: {e}", cand.label)),
                        Err(e) => result
                            .errors
                            .push(format!("Failed to clean {}: {e}", cand.label)),
                    }
                }
                if ok {
                    result
                        .cleaned_caches
                        .push(format!("{}: {}", cand.repo_name, cand.label));
                    result.reclaimed_bytes = result.reclaimed_bytes.saturating_add(cand.size_bytes);
                }
            }
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_local_and_remote_branches_without_duplicates() {
        let lines = vec![
            "main",
            "staging",
            "feature/a",
            "origin/HEAD",
            "origin",
            "origin/main",
            "origin/staging",
            "origin/feature/b",
        ];
        let out = normalize_branch_list(lines.into_iter());
        assert_eq!(out, vec!["main", "staging", "feature/a", "origin/feature/b"]);
    }

    #[test]
    fn cleanup_config_defaults_to_library_cleanup_disabled() {
        let cfg = ProjectCleanupConfig::from_json(None);
        assert!(!cfg.allow_library_cleanup);
        assert!(!cfg.allows_ecosystem("node"));
        let mut enabled = cfg.clone();
        enabled.allow_library_cleanup = true;
        assert!(enabled.allows_ecosystem("node"));
        assert!(enabled.allows_ecosystem("flutter"));
        enabled.clean_node = false;
        assert!(!enabled.allows_ecosystem("node"));
    }
}
