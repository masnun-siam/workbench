//! Git maintenance for the project summary page: keep feature branches in step with their base,
//! keep staging in step with main, and close epics whose sub-issues are all done.
//!
//! Plain git first; an agent run is started only where judgement is needed (a merge/rebase
//! conflict, an epic's closing summary). Nothing here force-pushes.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{
    models::ProjectRecord,
    services::{
        github::{self, GitHubPr, ProjectEpicSummary},
        project_summary::{self, ResolvedRepo},
        projects,
    },
};

const LONG_LIVED: &[&str] = &["main", "master", "staging", "develop", "HEAD"];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchSyncCandidate {
    pub repo_path: String,
    pub repo_name: String,
    pub github_repo: Option<String>,
    pub branch: String,
    /// Short base name, e.g. `staging`.
    pub base: String,
    /// The ref compared against, e.g. `origin/staging`.
    pub base_ref: String,
    /// Commits on the branch not in the base.
    pub ahead: usize,
    /// Commits on the base not in the branch.
    pub behind: usize,
    pub has_local: bool,
    /// The branch exists on origin; it gets the base merged in (never rebased + force-pushed).
    pub pushed: bool,
    /// "merge" | "rebase"
    pub strategy: String,
    pub worktree_path: Option<String>,
    pub dirty_count: usize,
    pub pr_number: Option<i64>,
    pub pr_conflicting: bool,
    /// None when it can be synced; otherwise "dirty" | "main_checkout" | "busy" | "up_to_date".
    pub skip_reason: Option<String>,
    pub last_outcome: Option<BranchSyncOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StagingSyncInfo {
    pub repo_path: String,
    pub repo_name: String,
    pub github_repo: Option<String>,
    pub head_branch: String,
    pub base_branch: String,
    /// Commits on the base (main/master) that staging doesn't have.
    pub behind: usize,
    pub open_pr: Option<i64>,
    pub open_pr_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenancePreview {
    pub project_id: String,
    pub branches: Vec<BranchSyncCandidate>,
    pub staging: Vec<StagingSyncInfo>,
    pub completed_epics: Vec<ProjectEpicSummary>,
    pub epic_runs: Vec<EpicCloseRun>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchSyncOutcome {
    /// False for requests that were rejected (not a candidate / not this project): not remembered.
    #[serde(skip)]
    pub remember: bool,
    pub repo_path: String,
    pub branch: String,
    /// "synced" | "pushed" | "up_to_date" | "conflict" | "skipped" | "failed"
    pub outcome: String,
    pub message: String,
    pub run_id: Option<String>,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpicCloseRun {
    pub github_repo: String,
    pub number: i64,
    pub run_id: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MaintenanceStatus {
    pub branches: Vec<BranchSyncOutcome>,
    pub epic_runs: Vec<EpicCloseRun>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BranchSyncTarget {
    pub repo_path: String,
    pub branch: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BranchSyncReq {
    pub targets: Vec<BranchSyncTarget>,
    /// Push branches that already exist on origin after a clean sync.
    #[serde(default)]
    pub push: bool,
    pub engine: Option<String>,
    pub permission_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchSyncResult {
    pub outcomes: Vec<BranchSyncOutcome>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BackmergeReq {
    pub repo_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackmergeResult {
    pub created: bool,
    pub pr_number: Option<i64>,
    pub url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EpicTarget {
    pub github_repo: String,
    pub number: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CloseEpicsReq {
    pub epics: Vec<EpicTarget>,
    pub engine: Option<String>,
    pub permission_mode: Option<String>,
}

/// A conflict that needs an agent: what the route turns into a queued run.
#[derive(Debug, Clone)]
pub struct ConflictJob {
    pub repo_path: String,
    pub repo_name: String,
    pub github_repo: Option<String>,
    pub worktree_path: String,
    pub branch: String,
    pub base_ref: String,
    pub strategy: String,
    pub pr_number: Option<i64>,
    pub conflicted_files: Vec<String>,
}

// ---------------------------------------------------------------------------
// In-memory status (lost on restart by design: it is a convenience, not a record)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct StatusStore {
    branches: HashMap<String, BranchSyncOutcome>,
    epics: HashMap<String, EpicCloseRun>,
}

fn store() -> &'static Mutex<StatusStore> {
    static STORE: OnceLock<Mutex<StatusStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(StatusStore::default()))
}

fn branch_key(repo_path: &str, branch: &str) -> String {
    format!("{repo_path}::{branch}")
}

pub fn record_outcome(o: BranchSyncOutcome) {
    if let Ok(mut s) = store().lock() {
        s.branches.insert(branch_key(&o.repo_path, &o.branch), o);
    }
}

pub fn record_epic_run(r: EpicCloseRun) {
    if let Ok(mut s) = store().lock() {
        s.epics
            .insert(format!("{}#{}", r.github_repo.to_ascii_lowercase(), r.number), r);
    }
}

fn last_outcome(repo_path: &str, branch: &str) -> Option<BranchSyncOutcome> {
    store()
        .lock()
        .ok()
        .and_then(|s| s.branches.get(&branch_key(repo_path, branch)).cloned())
}

/// The sync outcomes and epic-closing runs for this project's repos.
pub fn status_for(repos: &[ResolvedRepo]) -> MaintenanceStatus {
    let paths: HashSet<&str> = repos.iter().map(|r| r.path.as_str()).collect();
    let slugs: HashSet<String> = repos
        .iter()
        .filter_map(|r| r.github_repo.as_ref().map(|s| s.to_ascii_lowercase()))
        .collect();
    let Ok(s) = store().lock() else {
        return MaintenanceStatus::default();
    };
    let mut branches: Vec<BranchSyncOutcome> = s
        .branches
        .values()
        .filter(|o| paths.contains(o.repo_path.as_str()))
        .cloned()
        .collect();
    branches.sort_by(|a, b| b.at.cmp(&a.at));
    let mut epic_runs: Vec<EpicCloseRun> = s
        .epics
        .values()
        .filter(|e| slugs.contains(&e.github_repo.to_ascii_lowercase()))
        .cloned()
        .collect();
    epic_runs.sort_by(|a, b| b.at.cmp(&a.at));
    MaintenanceStatus { branches, epic_runs }
}

// ---------------------------------------------------------------------------
// git helpers
// ---------------------------------------------------------------------------

struct GitOut {
    ok: bool,
    stdout: String,
    stderr: String,
}

async fn git(dir: &Path, args: &[&str]) -> GitOut {
    match Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .output()
        .await
    {
        Ok(o) => GitOut {
            ok: o.status.success(),
            stdout: String::from_utf8_lossy(&o.stdout).trim().to_string(),
            stderr: String::from_utf8_lossy(&o.stderr).trim().to_string(),
        },
        Err(e) => GitOut {
            ok: false,
            stdout: String::new(),
            stderr: e.to_string(),
        },
    }
}

async fn ref_exists(dir: &Path, r: &str) -> bool {
    git(dir, &["rev-parse", "--verify", "--quiet", r]).await.ok
}

/// `(behind, ahead)` of `head` relative to `base`.
async fn ahead_behind(dir: &Path, base: &str, head: &str) -> Option<(usize, usize)> {
    let out = git(dir, &["rev-list", "--left-right", "--count", &format!("{base}...{head}")]).await;
    if !out.ok {
        return None;
    }
    let mut it = out.stdout.split_whitespace();
    let behind = it.next()?.parse().ok()?;
    let ahead = it.next()?.parse().ok()?;
    Some((behind, ahead))
}

/// The repo's default branch on origin (`origin/HEAD`), falling back to main/master.
async fn default_base(dir: &Path) -> Option<String> {
    let out = git(dir, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).await;
    if out.ok {
        if let Some(b) = out.stdout.strip_prefix("origin/") {
            if !b.is_empty() {
                return Some(b.to_string());
            }
        }
    }
    for b in ["main", "master"] {
        if ref_exists(dir, &format!("refs/remotes/origin/{b}")).await {
            return Some(b.to_string());
        }
    }
    None
}

fn canon(p: &str) -> String {
    PathBuf::from(p)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(p))
        .to_string_lossy()
        .to_string()
}

pub fn sanitize_branch_dir(branch: &str) -> String {
    let s: String = branch
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' })
        .collect();
    format!("sync-{}", s.trim_matches('-'))
}

fn is_safe_branch_name(b: &str) -> bool {
    !b.is_empty() && !b.starts_with('-') && !b.contains("..") && !b.chars().any(|c| c.is_whitespace() || c == '\0')
}

fn path_is_busy(path: &str, busy_paths: &HashSet<String>) -> bool {
    busy_paths
        .iter()
        .any(|b| b == path || b.starts_with(&format!("{path}/")))
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

/// Branches of one repo worth syncing: those with a worktree, an open PR, or unmerged commits.
pub async fn branch_candidates(
    repo: &ResolvedRepo,
    open_prs: &[GitHubPr],
    busy_paths: &HashSet<String>,
) -> Vec<BranchSyncCandidate> {
    let dir = PathBuf::from(&repo.path);
    let Some(default) = default_base(&dir).await else {
        return Vec::new();
    };
    let Ok(status) = projects::get_git_status(&dir).await else {
        return Vec::new();
    };

    let locals: Vec<String> = git(&dir, &["for-each-ref", "--format=%(refname:short)", "refs/heads"])
        .await
        .stdout
        .lines()
        .map(str::trim)
        .filter(|b| !b.is_empty() && !LONG_LIVED.contains(b))
        .map(str::to_string)
        .collect();

    // Worktree checkouts by branch (excluding the main checkout).
    let mut wt_by_branch: HashMap<String, String> = HashMap::new();
    let mut main_branch: Option<String> = None;
    for (i, wt) in status.worktrees.iter().enumerate() {
        if let Some(b) = &wt.branch {
            if i == 0 {
                main_branch = Some(b.clone());
            } else {
                wt_by_branch.insert(b.clone(), wt.path.clone());
            }
        }
    }

    let prs_by_head: HashMap<&str, &GitHubPr> = open_prs
        .iter()
        .map(|p| (p.head_ref_name.as_str(), p))
        .collect();

    let mut names: Vec<String> = locals.clone();
    for pr in open_prs {
        if !names.contains(&pr.head_ref_name) && !LONG_LIVED.contains(&pr.head_ref_name.as_str()) {
            names.push(pr.head_ref_name.clone());
        }
    }

    let local_set: HashSet<&String> = locals.iter().collect();
    let mut out = Vec::new();
    for name in names {
        if !is_safe_branch_name(&name) {
            continue;
        }
        let has_local = local_set.contains(&name);
        let pushed = ref_exists(&dir, &format!("refs/remotes/origin/{name}")).await;
        if !has_local && !pushed {
            continue; // fork PR or deleted branch
        }
        let pr = prs_by_head.get(name.as_str()).copied();
        let base = pr
            .map(|p| p.base_ref_name.clone())
            .unwrap_or_else(|| default.clone());
        let base_ref = format!("origin/{base}");
        if !ref_exists(&dir, &base_ref).await {
            continue;
        }
        let head_ref = if has_local { name.clone() } else { format!("origin/{name}") };
        let Some((behind, ahead)) = ahead_behind(&dir, &base_ref, &head_ref).await else {
            continue;
        };
        let worktree_path = wt_by_branch.get(&name).cloned();
        // Merged with nothing new and no PR/worktree: Cleanup's business, not ours.
        if ahead == 0 && pr.is_none() && worktree_path.is_none() {
            continue;
        }

        let dirty_count = match &worktree_path {
            Some(p) if Path::new(p).is_dir() => projects::get_git_status(Path::new(p))
                .await
                .map(|s| s.dirty_count)
                .unwrap_or(0),
            _ => 0,
        };
        let in_main = main_branch.as_deref() == Some(name.as_str());
        let busy = worktree_path
            .as_deref()
            .map(|p| path_is_busy(&canon(p), busy_paths) || path_is_busy(p, busy_paths))
            .unwrap_or(false);

        let skip_reason = if in_main {
            Some("main_checkout")
        } else if dirty_count > 0 {
            Some("dirty")
        } else if busy {
            Some("busy")
        } else if behind == 0 {
            Some("up_to_date")
        } else {
            None
        };

        out.push(BranchSyncCandidate {
            repo_path: repo.path.clone(),
            repo_name: repo.name.clone(),
            github_repo: repo.github_repo.clone(),
            last_outcome: last_outcome(&repo.path, &name),
            branch: name,
            base,
            base_ref,
            ahead,
            behind,
            has_local,
            pushed,
            strategy: if pushed { "merge" } else { "rebase" }.to_string(),
            worktree_path,
            dirty_count,
            pr_number: pr.map(|p| p.number),
            pr_conflicting: pr
                .and_then(|p| p.mergeable.as_deref())
                .map(|m| m.eq_ignore_ascii_case("CONFLICTING"))
                .unwrap_or(false),
            skip_reason: skip_reason.map(str::to_string),
        });
    }
    // Behind first, most behind first.
    out.sort_by(|a, b| {
        a.skip_reason
            .is_some()
            .cmp(&b.skip_reason.is_some())
            .then_with(|| b.behind.cmp(&a.behind))
    });
    out
}

async fn staging_info(repo: &ResolvedRepo, open_prs: &[GitHubPr]) -> Option<StagingSyncInfo> {
    let dir = PathBuf::from(&repo.path);
    let rr = project_summary::get_release_readiness(&dir).await?;
    if rr.behind == 0 {
        return None;
    }
    let pr = open_prs
        .iter()
        .find(|p| p.head_ref_name == rr.base_branch && p.base_ref_name == rr.head_branch);
    Some(StagingSyncInfo {
        repo_path: repo.path.clone(),
        repo_name: repo.name.clone(),
        github_repo: repo.github_repo.clone(),
        head_branch: rr.head_branch,
        base_branch: rr.base_branch,
        behind: rr.behind,
        open_pr: pr.map(|p| p.number),
        open_pr_url: pr.map(|p| p.url.clone()),
    })
}

pub fn is_completed_epic(e: &ProjectEpicSummary) -> bool {
    e.total_children > 0 && e.open_children == 0
}

/// Fetch every repo, then list the branches to sync, staging gaps and completed epics.
/// `repo_filter` limits it to one repo path.
pub async fn preview(
    proj: &ProjectRecord,
    repo_filter: Option<&str>,
    busy_paths: &HashSet<String>,
) -> MaintenancePreview {
    let repos: Vec<ResolvedRepo> = project_summary::resolve_project_repos(proj)
        .into_iter()
        .filter(|r| r.exists)
        .filter(|r| repo_filter.map(|f| canon(f) == r.path).unwrap_or(true))
        .collect();
    let mut errors = Vec::new();

    // 1. Fresh refs.
    let fetches = repos.iter().map(|r| {
        let p = PathBuf::from(&r.path);
        async move { (r.name.clone(), git(&p, &["fetch", "--prune", "origin"]).await) }
    });
    for (name, out) in futures::future::join_all(fetches).await {
        if !out.ok {
            errors.push(format!("{name}: git fetch failed: {}", out.stderr));
        }
    }

    // 2. Open PRs per GitHub repo.
    let mut slugs: Vec<String> = Vec::new();
    for r in &repos {
        if let Some(s) = &r.github_repo {
            if !slugs.iter().any(|x| x.eq_ignore_ascii_case(s)) {
                slugs.push(s.clone());
            }
        }
    }
    slugs.truncate(6);
    let pr_futs = slugs.iter().map(|s| async move { (s.clone(), github::list_prs(s, "open").await) });
    let epic_futs = slugs.iter().map(|s| async move { (s.clone(), github::list_open_epics(s).await) });
    let (pr_res, epic_res) = tokio::join!(
        futures::future::join_all(pr_futs),
        futures::future::join_all(epic_futs)
    );
    let mut prs_by_slug: HashMap<String, Vec<GitHubPr>> = HashMap::new();
    for (slug, res) in pr_res {
        match res {
            Ok(prs) => {
                prs_by_slug.insert(slug.to_ascii_lowercase(), prs);
            }
            Err(e) => errors.push(format!("{slug}: {e}")),
        }
    }
    let mut completed_epics = Vec::new();
    for (slug, res) in epic_res {
        match res {
            Ok(epics) => completed_epics.extend(epics.into_iter().filter(is_completed_epic)),
            Err(e) => errors.push(format!("{slug} epics: {e}")),
        }
    }

    // 3. Branches + staging per repo.
    let empty: Vec<GitHubPr> = Vec::new();
    let mut branches = Vec::new();
    let mut staging = Vec::new();
    for repo in &repos {
        let prs = repo
            .github_repo
            .as_ref()
            .and_then(|s| prs_by_slug.get(&s.to_ascii_lowercase()))
            .unwrap_or(&empty);
        branches.extend(branch_candidates(repo, prs, busy_paths).await);
        if let Some(s) = staging_info(repo, prs).await {
            staging.push(s);
        }
    }

    let all_repos = project_summary::resolve_project_repos(proj);
    MaintenancePreview {
        project_id: proj.id.clone(),
        branches,
        staging,
        completed_epics,
        epic_runs: status_for(&all_repos).epic_runs,
        errors,
    }
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

fn outcome(repo_path: &str, branch: &str, kind: &str, message: impl Into<String>) -> BranchSyncOutcome {
    BranchSyncOutcome {
        remember: true,
        repo_path: repo_path.to_string(),
        branch: branch.to_string(),
        outcome: kind.to_string(),
        message: message.into(),
        run_id: None,
        at: Utc::now().to_rfc3339(),
    }
}

async fn conflicted_files(dir: &Path) -> Vec<String> {
    git(dir, &["diff", "--name-only", "--diff-filter=U"])
        .await
        .stdout
        .lines()
        .map(str::to_string)
        .filter(|l| !l.is_empty())
        .collect()
}

/// Sync one branch. Returns the outcome and, on a conflict, the job an agent should take.
pub async fn sync_one(
    c: &BranchSyncCandidate,
    push: bool,
) -> (BranchSyncOutcome, Option<ConflictJob>) {
    let repo = PathBuf::from(&c.repo_path);
    let branch = c.branch.as_str();

    if let Some(reason) = &c.skip_reason {
        let msg = match reason.as_str() {
            "dirty" => format!("{} uncommitted changes in its worktree", c.dirty_count),
            "main_checkout" => "checked out in the main checkout, which is never touched".to_string(),
            "busy" => "a run or terminal is working in its worktree".to_string(),
            "up_to_date" => format!("already contains {}", c.base_ref),
            other => other.to_string(),
        };
        let kind = if reason == "up_to_date" { "up_to_date" } else { "skipped" };
        return (outcome(&c.repo_path, branch, kind, msg), None);
    }

    // Where to work: its own worktree, or a temporary one under .worktrees/.
    let (wt, temp) = match &c.worktree_path {
        Some(p) => (PathBuf::from(p), false),
        None => {
            let path = repo.join(".worktrees").join(sanitize_branch_dir(branch));
            if path.exists() {
                return (
                    outcome(&c.repo_path, branch, "failed", format!("{} already exists", path.display())),
                    None,
                );
            }
            let path_s = path.to_string_lossy().to_string();
            let add = if c.has_local {
                git(&repo, &["worktree", "add", &path_s, branch]).await
            } else {
                git(
                    &repo,
                    &["worktree", "add", "--track", "-b", branch, &path_s, &format!("origin/{branch}")],
                )
                .await
            };
            if !add.ok {
                return (
                    outcome(&c.repo_path, branch, "failed", format!("git worktree add failed: {}", add.stderr)),
                    None,
                );
            }
            (path, true)
        }
    };

    let remove_temp = |wt: PathBuf| {
        let repo = repo.clone();
        async move {
            let p = wt.to_string_lossy().to_string();
            let _ = git(&repo, &["worktree", "remove", &p]).await;
            let _ = git(&repo, &["worktree", "prune"]).await;
        }
    };

    // Catch up with origin's copy first so the push stays a fast-forward.
    if c.pushed {
        let ff = git(&wt, &["merge", "--ff-only", &format!("origin/{branch}")]).await;
        if !ff.ok {
            if temp {
                remove_temp(wt.clone()).await;
            }
            return (
                outcome(
                    &c.repo_path,
                    branch,
                    "failed",
                    "local branch has diverged from origin; reconcile it by hand first",
                ),
                None,
            );
        }
    }

    let step = if c.strategy == "rebase" {
        git(&wt, &["rebase", &c.base_ref]).await
    } else {
        git(&wt, &["merge", "--no-edit", &c.base_ref]).await
    };

    if !step.ok {
        let files = conflicted_files(&wt).await;
        // Leave the tree clean: the agent redoes the merge/rebase and resolves it.
        if c.strategy == "rebase" {
            let _ = git(&wt, &["rebase", "--abort"]).await;
        } else {
            let _ = git(&wt, &["merge", "--abort"]).await;
        }
        if files.is_empty() {
            if temp {
                remove_temp(wt.clone()).await;
            }
            let err = if step.stderr.is_empty() { step.stdout } else { step.stderr };
            return (
                outcome(&c.repo_path, branch, "failed", format!("git {} failed: {err}", c.strategy)),
                None,
            );
        }
        let job = ConflictJob {
            repo_path: c.repo_path.clone(),
            repo_name: c.repo_name.clone(),
            github_repo: c.github_repo.clone(),
            worktree_path: wt.to_string_lossy().to_string(),
            branch: branch.to_string(),
            base_ref: c.base_ref.clone(),
            strategy: c.strategy.clone(),
            pr_number: c.pr_number,
            conflicted_files: files.clone(),
        };
        // A conflicted temp worktree stays for the agent; Cleanup removes it after merge.
        return (
            outcome(
                &c.repo_path,
                branch,
                "conflict",
                format!("{} conflicted file(s): {}", files.len(), files.join(", ")),
            ),
            Some(job),
        );
    }

    let mut result = outcome(
        &c.repo_path,
        branch,
        "synced",
        format!("{} {} ({} commit(s))", if c.strategy == "rebase" { "rebased onto" } else { "merged" }, c.base_ref, c.behind),
    );

    if push && c.pushed {
        let p = git(&wt, &["push", "origin", &format!("HEAD:refs/heads/{branch}")]).await;
        if p.ok {
            result.outcome = "pushed".to_string();
            result.message = format!("{}; pushed", result.message);
        } else {
            result.outcome = "failed".to_string();
            result.message = format!("{}; push failed: {}", result.message, p.stderr);
        }
    }

    if temp {
        remove_temp(wt).await;
    }
    (result, None)
}

/// Re-derive candidates (never trust the client's view) and sync each requested branch.
pub async fn sync_branches(
    proj: &ProjectRecord,
    targets: &[BranchSyncTarget],
    push: bool,
    busy_paths: &HashSet<String>,
) -> (Vec<BranchSyncOutcome>, Vec<ConflictJob>) {
    let repos = project_summary::resolve_project_repos(proj);
    let mut by_repo: HashMap<String, Vec<&BranchSyncTarget>> = HashMap::new();
    let mut outcomes = Vec::new();
    for t in targets {
        let p = canon(&t.repo_path);
        if repos.iter().any(|r| r.path == p && r.exists) {
            by_repo.entry(p).or_default().push(t);
        } else {
            let mut o = outcome(&t.repo_path, &t.branch, "failed", "repository is not part of this project");
            o.remember = false;
            outcomes.push(o);
        }
    }

    let mut jobs = Vec::new();
    for (path, ts) in by_repo {
        let repo = repos.iter().find(|r| r.path == path).expect("checked above");
        let dir = PathBuf::from(&repo.path);
        let _ = git(&dir, &["fetch", "--prune", "origin"]).await;
        let prs = match &repo.github_repo {
            Some(s) => github::list_prs(s, "open").await.unwrap_or_default(),
            None => Vec::new(),
        };
        let cands = branch_candidates(repo, &prs, busy_paths).await;
        for t in ts {
            match cands.iter().find(|c| c.branch == t.branch) {
                Some(c) => {
                    let (o, job) = sync_one(c, push).await;
                    outcomes.push(o);
                    jobs.extend(job);
                }
                None => {
                    let mut o = outcome(
                        &repo.path,
                        &t.branch,
                        "failed",
                        "branch is not a sync candidate (merged, unknown or a long-lived branch)",
                    );
                    o.remember = false;
                    outcomes.push(o);
                }
            }
        }
    }
    (outcomes, jobs)
}

// ---------------------------------------------------------------------------
// Staging back-merge
// ---------------------------------------------------------------------------

pub async fn open_backmerge_pr(repo: &ResolvedRepo) -> anyhow::Result<BackmergeResult> {
    let slug = repo
        .github_repo
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("{} has no GitHub remote", repo.name))?;
    let dir = PathBuf::from(&repo.path);
    let _ = git(&dir, &["fetch", "--prune", "origin"]).await;
    let rr = project_summary::get_release_readiness(&dir)
        .await
        .ok_or_else(|| anyhow::anyhow!("{} has no staging and main/master pair", repo.name))?;
    if rr.behind == 0 {
        anyhow::bail!("{} already contains {}", rr.head_branch, rr.base_branch);
    }

    let prs = github::list_prs(slug, "open").await?;
    if let Some(p) = prs
        .iter()
        .find(|p| p.head_ref_name == rr.base_branch && p.base_ref_name == rr.head_branch)
    {
        return Ok(BackmergeResult { created: false, pr_number: Some(p.number), url: p.url.clone() });
    }

    let title = format!("Back-merge {} into {}", rr.base_branch, rr.head_branch);
    let body = format!(
        "Brings {n} commit(s) from `{base}` that `{head}` doesn't have (hotfixes, release merges) back into `{head}`.\n\nOpened from Workbench's project maintenance.",
        n = rr.behind,
        base = rr.base_branch,
        head = rr.head_branch
    );
    let out = Command::new("gh")
        .args([
            "pr", "create", "--repo", slug, "--base", &rr.head_branch, "--head", &rr.base_branch,
            "--title", &title, "--body", &body,
        ])
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!("gh pr create failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().lines().last().unwrap_or("").to_string();
    let pr_number = url.rsplit('/').next().and_then(|n| n.parse().ok());
    Ok(BackmergeResult { created: true, pr_number, url })
}

// ---------------------------------------------------------------------------
// Prompts (server-side templates)
// ---------------------------------------------------------------------------

pub fn conflict_prompt(job: &ConflictJob) -> String {
    let (verb, cont) = if job.strategy == "rebase" {
        (format!("git rebase {}", job.base_ref), "git rebase --continue")
    } else {
        (format!("git merge --no-edit {}", job.base_ref), "git commit --no-edit")
    };
    let pr = job
        .pr_number
        .map(|n| format!(" It is the head of PR #{n}{}.", job.github_repo.as_deref().map(|s| format!(" in {s}")).unwrap_or_default()))
        .unwrap_or_default();
    format!(
        "Bring branch `{branch}` up to date with `{base}` in this worktree ({wt}).{pr}\n\n\
Workbench's automatic sync stopped on conflicts in: {files}. The {strategy} was aborted, so the tree is clean.\n\n\
Steps:\n\
1. `git fetch origin`, then `{verb}`.\n\
2. Resolve every conflict. Read both sides' history (`git log -p` on the conflicted paths) and keep the intent of both; never drop the base's change silently.\n\
3. Run the project's local checks — use /blubird:verifier-locally if it is available, otherwise the repo's own build/test/lint commands — and fix what the merge broke.\n\
4. Finish with `{cont}`.\n\n\
Rules: do NOT push and never force-push; the user pushes from Workbench after reviewing. Don't touch other branches. If a conflict needs a product decision, stop and ask me.\n\n\
End with a short summary: each conflicted file, how it was resolved, and the check results.",
        branch = job.branch,
        base = job.base_ref,
        wt = job.worktree_path,
        files = job.conflicted_files.join(", "),
        strategy = job.strategy,
    )
}

pub fn close_epics_prompt(epics: &[ProjectEpicSummary]) -> String {
    let list = epics
        .iter()
        .map(|e| format!("- {}#{} — {}", e.github_repo, e.number, e.title))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Close these completed epics on GitHub. Every sub-issue of each is closed:\n\n{list}\n\n\
For each epic, one at a time:\n\
1. Re-check it: list its sub-issues with their state and stateReason, e.g. \
`gh api graphql -H 'GraphQL-Features: sub_issues' -f query='query($o:String!,$n:String!,$i:Int!){{repository(owner:$o,name:$n){{issue(number:$i){{state subIssues(first:100){{nodes{{number title state stateReason}}}}}}}}}}' -F o=OWNER -F n=REPO -F i=NUMBER`. \
If any sub-issue is open (or the epic is already closed), skip the epic and say why.\n\
2. Find the merged PRs that closed each sub-issue (`gh issue view <n> --repo <repo> --json closedByPullRequestsReferences` or the timeline).\n\
3. Draft a closing comment: a one-line summary of what the epic delivered, the delivered sub-issues with their PRs, and — in a separate \"Closed as not planned\" list — any sub-issue whose stateReason is NOT_PLANNED or DUPLICATE.\n\
4. Show me the draft and ask for approval (AskUserQuestion: Post and close / Edit / Skip). Do nothing on GitHub before I approve.\n\
5. On approval: `gh issue close <number> --repo <repo> --reason completed --comment \"<draft>\"`.\n\n\
Don't change code, labels or other issues. End with a list of the epics closed and skipped."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_branch_names_for_worktree_dirs() {
        assert_eq!(sanitize_branch_dir("issue-12-login"), "sync-issue-12-login");
        assert_eq!(sanitize_branch_dir("feat/a b"), "sync-feat-a-b");
    }

    #[test]
    fn rejects_unsafe_branch_names() {
        assert!(is_safe_branch_name("feature/x"));
        assert!(!is_safe_branch_name("-x"));
        assert!(!is_safe_branch_name("a..b"));
        assert!(!is_safe_branch_name("a b"));
    }

    fn epic(total: i64, open: i64) -> ProjectEpicSummary {
        ProjectEpicSummary {
            number: 1,
            title: "E".into(),
            url: String::new(),
            github_repo: "o/r".into(),
            updated_at: String::new(),
            labels: vec![],
            total_children: total,
            completed_children: total - open,
            open_children: open,
            child_numbers: vec![],
            source: "sub_issues".into(),
        }
    }

    #[test]
    fn completed_epic_needs_children_and_none_open() {
        assert!(is_completed_epic(&epic(3, 0)));
        assert!(!is_completed_epic(&epic(3, 1)));
        assert!(!is_completed_epic(&epic(0, 0)));
    }

    #[test]
    fn conflict_prompt_forbids_push_and_names_files() {
        let p = conflict_prompt(&ConflictJob {
            repo_path: "/r".into(),
            repo_name: "r".into(),
            github_repo: Some("o/r".into()),
            worktree_path: "/r/.worktrees/x".into(),
            branch: "x".into(),
            base_ref: "origin/main".into(),
            strategy: "merge".into(),
            pr_number: Some(7),
            conflicted_files: vec!["a.rs".into()],
        });
        assert!(p.contains("do NOT push"));
        assert!(p.contains("a.rs"));
        assert!(p.contains("PR #7"));
    }

    async fn sh(dir: &Path, args: &[&str]) {
        let o = git(dir, args).await;
        assert!(o.ok, "git {args:?}: {}", o.stderr);
    }

    /// End to end against real repos: a clone behind origin/main gets merged and pushed.
    #[tokio::test]
    async fn syncs_a_pushed_branch_with_merge_and_push() {
        let tmp = std::env::temp_dir().join(format!("wb-sync-{}", uuid::Uuid::new_v4()));
        let origin = tmp.join("origin.git");
        let work = tmp.join("work");
        std::fs::create_dir_all(&tmp).unwrap();
        sh(&tmp, &["init", "--bare", "-b", "main", origin.to_str().unwrap()]).await;
        sh(&tmp, &["clone", origin.to_str().unwrap(), work.to_str().unwrap()]).await;
        for (k, v) in [("user.email", "t@t"), ("user.name", "t"), ("commit.gpgsign", "false")] {
            sh(&work, &["config", k, v]).await;
        }
        std::fs::write(work.join("a.txt"), "a\n").unwrap();
        sh(&work, &["add", "."]).await;
        sh(&work, &["commit", "-m", "a"]).await;
        sh(&work, &["push", "origin", "main"]).await;
        sh(&work, &["remote", "set-head", "origin", "main"]).await;
        sh(&work, &["checkout", "-b", "feat"]).await;
        std::fs::write(work.join("b.txt"), "b\n").unwrap();
        sh(&work, &["add", "."]).await;
        sh(&work, &["commit", "-m", "b"]).await;
        sh(&work, &["push", "-u", "origin", "feat"]).await;
        sh(&work, &["checkout", "main"]).await;
        std::fs::write(work.join("c.txt"), "c\n").unwrap();
        sh(&work, &["add", "."]).await;
        sh(&work, &["commit", "-m", "c"]).await;
        sh(&work, &["push", "origin", "main"]).await;

        let repo = ResolvedRepo {
            name: "work".into(),
            role: None,
            github_repo: None,
            path: canon(work.to_str().unwrap()),
            exists: true,
            is_docs_repo: false,
        };
        let cands = branch_candidates(&repo, &[], &HashSet::new()).await;
        let c = cands.iter().find(|c| c.branch == "feat").expect("feat listed");
        assert_eq!((c.behind, c.ahead), (1, 1));
        assert_eq!(c.strategy, "merge");
        assert!(c.skip_reason.is_none());

        let (o, job) = sync_one(c, true).await;
        assert!(job.is_none());
        assert_eq!(o.outcome, "pushed", "{}", o.message);
        // Temp worktree removed, origin/feat now contains main.
        assert!(!work.join(".worktrees").join("sync-feat").exists());
        sh(&work, &["fetch", "origin"]).await;
        let (behind, _) = ahead_behind(&work, "origin/main", "origin/feat").await.unwrap();
        assert_eq!(behind, 0);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn conflicting_branch_yields_a_job_and_clean_tree() {
        let tmp = std::env::temp_dir().join(format!("wb-sync-{}", uuid::Uuid::new_v4()));
        let origin = tmp.join("origin.git");
        let work = tmp.join("work");
        std::fs::create_dir_all(&tmp).unwrap();
        sh(&tmp, &["init", "--bare", "-b", "main", origin.to_str().unwrap()]).await;
        sh(&tmp, &["clone", origin.to_str().unwrap(), work.to_str().unwrap()]).await;
        for (k, v) in [("user.email", "t@t"), ("user.name", "t"), ("commit.gpgsign", "false")] {
            sh(&work, &["config", k, v]).await;
        }
        std::fs::write(work.join("a.txt"), "base\n").unwrap();
        sh(&work, &["add", "."]).await;
        sh(&work, &["commit", "-m", "a"]).await;
        sh(&work, &["push", "origin", "main"]).await;
        sh(&work, &["remote", "set-head", "origin", "main"]).await;
        sh(&work, &["checkout", "-b", "local-only"]).await;
        std::fs::write(work.join("a.txt"), "branch\n").unwrap();
        sh(&work, &["commit", "-am", "branch"]).await;
        sh(&work, &["checkout", "main"]).await;
        std::fs::write(work.join("a.txt"), "main\n").unwrap();
        sh(&work, &["commit", "-am", "main"]).await;
        sh(&work, &["push", "origin", "main"]).await;

        let repo = ResolvedRepo {
            name: "work".into(),
            role: None,
            github_repo: None,
            path: canon(work.to_str().unwrap()),
            exists: true,
            is_docs_repo: false,
        };
        let cands = branch_candidates(&repo, &[], &HashSet::new()).await;
        let c = cands.iter().find(|c| c.branch == "local-only").unwrap();
        assert_eq!(c.strategy, "rebase");
        let (o, job) = sync_one(c, true).await;
        assert_eq!(o.outcome, "conflict");
        let job = job.unwrap();
        assert_eq!(job.conflicted_files, vec!["a.txt".to_string()]);
        // Temp worktree kept for the agent, with no rebase in progress.
        let wt = PathBuf::from(&job.worktree_path);
        assert!(wt.is_dir());
        assert_eq!(projects::get_git_status(&wt).await.unwrap().dirty_count, 0);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
