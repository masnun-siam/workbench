//! Everyday git for the Git panel: status, branches, stashes, log, diffs and the
//! operations you'd otherwise open a terminal for (switch, merge, pull, push, commit…).
//!
//! Every command runs non-interactively (no credential prompt, no editor), with
//! `:(literal)` pathspecs and a timeout. A git failure (a merge conflict, a rejected
//! push) is a normal result: the op returns `ok: false` with git's own output and
//! a fresh overview, so the panel can show the conflict. Only bad input is an error.

use std::{path::Path, time::Duration};

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::services::projects::{self, WorktreeEntry};

const LOCAL_TIMEOUT: Duration = Duration::from_secs(60);
const NETWORK_TIMEOUT: Duration = Duration::from_secs(180);
const LOG_LIMIT: usize = 40;
const DIFF_CAP: usize = 400 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileChange {
    pub path: String,
    /// The old path of a rename or copy.
    pub orig_path: Option<String>,
    /// Index (staged) status letter, `.` for none: M A D R C T U, `?` untracked.
    pub index: String,
    /// Work-tree status letter, `.` for none.
    pub worktree: String,
    pub conflicted: bool,
    pub untracked: bool,
}

#[cfg(test)]
impl FileChange {
    pub fn staged(&self) -> bool {
        !self.untracked && !self.conflicted && self.index != "."
    }
    pub fn unstaged(&self) -> bool {
        self.untracked || self.conflicted || self.worktree != "."
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BranchInfo {
    /// Short name: `feat/x` or `origin/feat/x`.
    pub name: String,
    pub is_remote: bool,
    pub is_current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream was deleted on the remote.
    pub gone: bool,
    pub sha: String,
    pub date: String,
    pub author: String,
    pub subject: String,
    /// Fully merged into the current HEAD (local branches only).
    pub merged: bool,
    /// Checked out in another worktree (git refuses to switch to it here).
    pub worktree_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StashEntry {
    pub index: u32,
    pub name: String,
    pub date: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CommitInfo {
    pub sha: String,
    pub short: String,
    pub author: String,
    pub date: String,
    pub refs: String,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GitOverview {
    pub repo_path: String,
    /// None when HEAD is detached.
    pub branch: Option<String>,
    pub head: String,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// `merge`, `rebase`, `cherry-pick` or `revert` while one is in progress.
    pub operation: Option<String>,
    /// `origin/HEAD`'s branch, e.g. `main`.
    pub default_branch: Option<String>,
    pub remotes: Vec<String>,
    pub files: Vec<FileChange>,
    pub branches: Vec<BranchInfo>,
    pub stashes: Vec<StashEntry>,
    pub commits: Vec<CommitInfo>,
    pub worktrees: Vec<WorktreeEntry>,
    /// An agent run or a terminal is working in this checkout right now.
    #[serde(default)]
    pub busy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitOpResult {
    pub ok: bool,
    pub op: String,
    pub output: String,
    pub overview: Option<GitOverview>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct GitOpReq {
    pub repo_path: Option<String>,
    pub op: String,
    pub branch: Option<String>,
    /// Start point for `create_branch`.
    pub from: Option<String>,
    pub paths: Option<Vec<String>>,
    pub message: Option<String>,
    pub index: Option<u32>,
    /// `create_branch`: switch to it. `delete_branch`: `-D`. `push`: `--force-with-lease`.
    pub force: Option<bool>,
    pub checkout: Option<bool>,
    /// `merge`: `ff` (default), `no-ff`, `ff-only`, `squash`. `pull`: `ff-only` (default), `rebase`, `merge`.
    pub mode: Option<String>,
    pub amend: Option<bool>,
    pub include_untracked: Option<bool>,
}

pub struct GitOut {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

impl GitOut {
    fn text(&self) -> String {
        let s = format!("{}\n{}", self.stdout.trim_end(), self.stderr.trim_end());
        s.trim().to_string()
    }
}

/// Runs git in `repo` non-interactively.
pub async fn git(repo: &Path, args: &[&str], timeout: Duration) -> anyhow::Result<GitOut> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes")
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| anyhow::anyhow!("git {} timed out after {}s", args.first().unwrap_or(&""), timeout.as_secs()))??;
    Ok(GitOut {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

async fn git_ok(repo: &Path, args: &[&str]) -> String {
    match git(repo, args, LOCAL_TIMEOUT).await {
        Ok(o) if o.ok => o.stdout,
        _ => String::new(),
    }
}

// ---------- parsing ----------

#[derive(Debug, Default, PartialEq)]
pub struct StatusHeader {
    pub head: String,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

/// Parses `git status --porcelain=v2 --branch -z --untracked-files=all`.
pub fn parse_status_v2(raw: &str) -> (StatusHeader, Vec<FileChange>) {
    let mut h = StatusHeader::default();
    let mut files = Vec::new();
    let mut parts = raw.split('\0');
    while let Some(entry) = parts.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(rest) = entry.strip_prefix("# ") {
            if let Some(v) = rest.strip_prefix("branch.oid ") {
                h.head = if v == "(initial)" { String::new() } else { v.chars().take(7).collect() };
            } else if let Some(v) = rest.strip_prefix("branch.head ") {
                h.branch = (v != "(detached)").then(|| v.to_string());
            } else if let Some(v) = rest.strip_prefix("branch.upstream ") {
                h.upstream = Some(v.to_string());
            } else if let Some(v) = rest.strip_prefix("branch.ab ") {
                for tok in v.split_whitespace() {
                    if let Some(n) = tok.strip_prefix('+') {
                        h.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = tok.strip_prefix('-') {
                        h.behind = n.parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        let kind = entry.as_bytes()[0];
        match kind {
            b'1' | b'2' | b'u' => {
                // Fields before the path: 1 → 8, 2 → 9, u → 10.
                let n = match kind {
                    b'1' => 8,
                    b'2' => 9,
                    _ => 10,
                };
                let fields: Vec<&str> = entry.splitn(n + 1, ' ').collect();
                if fields.len() < n + 1 {
                    continue;
                }
                let xy = fields[1].as_bytes();
                let path = fields[n].to_string();
                let orig_path = if kind == b'2' { parts.next().map(str::to_string) } else { None };
                files.push(FileChange {
                    path,
                    orig_path,
                    index: (xy.first().copied().unwrap_or(b'.') as char).to_string(),
                    worktree: (xy.get(1).copied().unwrap_or(b'.') as char).to_string(),
                    conflicted: kind == b'u',
                    untracked: false,
                });
            }
            b'?' => files.push(FileChange {
                path: entry[2..].to_string(),
                orig_path: None,
                index: "?".into(),
                worktree: "?".into(),
                conflicted: false,
                untracked: true,
            }),
            _ => {}
        }
    }
    (h, files)
}

pub const BRANCH_FORMAT: &str = "%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(objectname:short)%1f%(committerdate:iso-strict)%1f%(authorname)%1f%(HEAD)%1f%(worktreepath)%1f%(subject)";

/// Parses `git for-each-ref --format=BRANCH_FORMAT refs/heads refs/remotes`.
pub fn parse_branches(raw: &str, merged: &[String], this_worktree: &str) -> Vec<BranchInfo> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let f: Vec<&str> = line.splitn(10, '\u{1f}').collect();
        if f.len() < 10 {
            continue;
        }
        let refname = f[0];
        let is_remote = refname.starts_with("refs/remotes/");
        if is_remote && refname.ends_with("/HEAD") {
            continue;
        }
        let track = f[3];
        let (mut ahead, mut behind) = (0, 0);
        for part in track.split(',') {
            let part = part.trim();
            if let Some(n) = part.strip_prefix("ahead ") {
                ahead = n.parse().unwrap_or(0);
            } else if let Some(n) = part.strip_prefix("behind ") {
                behind = n.parse().unwrap_or(0);
            }
        }
        let name = f[1].to_string();
        let wt = f[8].trim();
        out.push(BranchInfo {
            merged: !is_remote && merged.iter().any(|m| m == &name),
            is_current: f[7] == "*",
            worktree_path: (!wt.is_empty() && wt != this_worktree && f[7] != "*").then(|| wt.to_string()),
            name,
            is_remote,
            upstream: (!f[2].is_empty()).then(|| f[2].to_string()),
            ahead,
            behind,
            gone: track == "gone",
            sha: f[4].to_string(),
            date: f[5].to_string(),
            author: f[6].to_string(),
            subject: f[9].to_string(),
        });
    }
    out
}

pub fn parse_stashes(raw: &str) -> Vec<StashEntry> {
    raw.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.splitn(3, '\u{1f}').collect();
            if f.len() < 3 {
                return None;
            }
            let index = f[0].trim_start_matches("stash@{").trim_end_matches('}').parse().ok()?;
            Some(StashEntry { index, name: f[0].to_string(), date: f[1].to_string(), message: f[2].to_string() })
        })
        .collect()
}

pub fn parse_log(raw: &str) -> Vec<CommitInfo> {
    raw.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.splitn(6, '\u{1f}').collect();
            (f.len() == 6).then(|| CommitInfo {
                sha: f[0].into(),
                short: f[1].into(),
                author: f[2].into(),
                date: f[3].into(),
                refs: f[4].into(),
                subject: f[5].into(),
            })
        })
        .collect()
}

// ---------- overview ----------

async fn operation_in_progress(repo: &Path) -> Option<String> {
    let dir = git_ok(repo, &["rev-parse", "--absolute-git-dir"]).await;
    let dir = Path::new(dir.trim());
    if dir.as_os_str().is_empty() {
        return None;
    }
    if dir.join("rebase-merge").exists() || dir.join("rebase-apply").exists() {
        Some("rebase".into())
    } else if dir.join("MERGE_HEAD").exists() {
        Some("merge".into())
    } else if dir.join("CHERRY_PICK_HEAD").exists() {
        Some("cherry-pick".into())
    } else if dir.join("REVERT_HEAD").exists() {
        Some("revert".into())
    } else {
        None
    }
}

pub async fn overview(repo: &Path) -> anyhow::Result<GitOverview> {
    let status = git(repo, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], LOCAL_TIMEOUT).await?;
    if !status.ok {
        anyhow::bail!("git status failed: {}", status.stderr.trim());
    }
    let (h, files) = parse_status_v2(&status.stdout);
    let fmt = format!("--format={BRANCH_FORMAT}");
    let log_n = format!("-n{LOG_LIMIT}");
    let refs_args = ["for-each-ref", fmt.as_str(), "--sort=-committerdate", "refs/heads", "refs/remotes"];
    let log_args = ["log", log_n.as_str(), "--format=%H%x1f%h%x1f%an%x1f%cI%x1f%D%x1f%s"];
    let (refs, merged, stashes, log, op, default_branch, remotes, wt) = tokio::join!(
        git_ok(repo, &refs_args),
        git_ok(repo, &["branch", "--merged", "HEAD", "--format=%(refname:short)"]),
        git_ok(repo, &["stash", "list", "--format=%gd%x1f%cI%x1f%gs"]),
        git_ok(repo, &log_args),
        operation_in_progress(repo),
        git_ok(repo, &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]),
        git_ok(repo, &["remote"]),
        projects::get_git_status(repo),
    );
    let merged: Vec<String> = merged.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    let canon = repo.canonicalize().unwrap_or_else(|_| repo.to_path_buf()).to_string_lossy().to_string();
    Ok(GitOverview {
        repo_path: canon.clone(),
        branch: h.branch,
        head: h.head,
        upstream: h.upstream,
        ahead: h.ahead,
        behind: h.behind,
        operation: op,
        default_branch: default_branch.trim().strip_prefix("origin/").map(str::to_string),
        remotes: remotes.lines().map(str::to_string).filter(|s| !s.is_empty()).collect(),
        files,
        branches: parse_branches(&refs, &merged, &canon),
        stashes: parse_stashes(&stashes),
        commits: parse_log(&log),
        worktrees: wt.map(|w| w.worktrees).unwrap_or_default(),
        busy: false,
    })
}

// ---------- diff ----------

#[derive(Debug, Clone, Deserialize, Default)]
pub struct DiffQuery {
    pub repo_path: Option<String>,
    pub path: Option<String>,
    pub staged: Option<bool>,
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiffResult {
    pub diff: String,
    pub truncated: bool,
}

pub async fn diff(repo: &Path, q: &DiffQuery) -> anyhow::Result<DiffResult> {
    let out = if let Some(c) = q.commit.as_deref().filter(|s| !s.is_empty()) {
        let c = check_ref(repo, c).await?;
        git(repo, &["show", "--no-color", "--no-ext-diff", "--stat", "--patch", "--format=fuller", &c], LOCAL_TIMEOUT).await?
    } else {
        let path = q.path.as_deref().filter(|s| !s.is_empty()).ok_or_else(|| anyhow::anyhow!("path or commit is required"))?;
        check_path(repo, path)?;
        let spec = lit(path);
        let tracked = git(repo, &["ls-files", "--error-unmatch", "--", &spec], LOCAL_TIMEOUT).await?.ok;
        if !tracked && !q.staged.unwrap_or(false) {
            // Untracked: show the whole file as added. Exit 1 means "differs".
            git(repo, &["diff", "--no-color", "--no-index", "--", "/dev/null", path], LOCAL_TIMEOUT).await?
        } else if q.staged.unwrap_or(false) {
            git(repo, &["diff", "--no-color", "--no-ext-diff", "--cached", "--", &spec], LOCAL_TIMEOUT).await?
        } else {
            git(repo, &["diff", "--no-color", "--no-ext-diff", "--", &spec], LOCAL_TIMEOUT).await?
        }
    };
    let mut diff = out.stdout;
    if diff.is_empty() && !out.ok {
        anyhow::bail!("{}", out.stderr.trim());
    }
    let truncated = diff.len() > DIFF_CAP;
    if truncated {
        let mut cut = DIFF_CAP;
        while !diff.is_char_boundary(cut) {
            cut -= 1;
        }
        diff.truncate(cut);
    }
    Ok(DiffResult { diff, truncated })
}

// ---------- validation ----------

/// A ref we pass to git: never an option, and it must name a commit.
async fn check_ref(repo: &Path, r: &str) -> anyhow::Result<String> {
    let r = r.trim();
    if r.is_empty() || r.starts_with('-') || r.contains("..") || r.chars().any(|c| c.is_whitespace() || c.is_control()) {
        anyhow::bail!("Invalid ref: {r}");
    }
    let spec = format!("{r}^{{commit}}");
    if !git(repo, &["rev-parse", "--verify", "--quiet", &spec], LOCAL_TIMEOUT).await?.ok {
        anyhow::bail!("No such branch or commit: {r}");
    }
    Ok(r.to_string())
}

async fn check_new_branch(repo: &Path, name: &str) -> anyhow::Result<String> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('-') {
        anyhow::bail!("Invalid branch name: {name}");
    }
    if !git(repo, &["check-ref-format", "--branch", name], LOCAL_TIMEOUT).await?.ok {
        anyhow::bail!("Invalid branch name: {name}");
    }
    Ok(name.to_string())
}

/// A repo-relative path that stays inside the repo.
fn check_path(_repo: &Path, p: &str) -> anyhow::Result<()> {
    let path = Path::new(p);
    if p.is_empty()
        || path.is_absolute()
        || path.components().any(|c| matches!(c, std::path::Component::ParentDir))
        || p.contains('\0')
    {
        anyhow::bail!("Invalid path: {p}");
    }
    Ok(())
}

/// A pathspec that matches this one path only (no globs, no magic).
fn lit(p: &str) -> String {
    format!(":(literal){p}")
}

fn need<'a>(v: &'a Option<String>, what: &str) -> anyhow::Result<&'a str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| anyhow::anyhow!("{what} is required"))
}

fn need_paths(req: &GitOpReq, repo: &Path) -> anyhow::Result<Vec<String>> {
    let paths = req.paths.clone().unwrap_or_default();
    if paths.is_empty() {
        anyhow::bail!("paths is required");
    }
    for p in &paths {
        check_path(repo, p)?;
    }
    Ok(paths)
}

fn lits(paths: &[String]) -> Vec<String> {
    paths.iter().map(|p| lit(p)).collect()
}

// ---------- operations ----------

/// Runs one panel operation. `Err` = bad request; `Ok(ok: false)` = git said no.
pub async fn run_op(repo: &Path, req: &GitOpReq) -> anyhow::Result<GitOpResult> {
    let op = req.op.as_str();
    let mut steps: Vec<GitOut> = Vec::new();
    macro_rules! run {
        (net, $args:expr) => {{
            steps.push(git(repo, $args, NETWORK_TIMEOUT).await?);
            steps.last().unwrap().ok
        }};
        ($args:expr) => {{
            steps.push(git(repo, $args, LOCAL_TIMEOUT).await?);
            steps.last().unwrap().ok
        }};
    }

    let current = git_ok(repo, &["symbolic-ref", "--short", "-q", "HEAD"]).await.trim().to_string();

    match op {
        "fetch" => {
            run!(net, &["fetch", "--all", "--prune"]);
        }
        "pull" => {
            let mode = match req.mode.as_deref().unwrap_or("ff-only") {
                "ff-only" => "--ff-only",
                "rebase" => "--rebase",
                "merge" => "--no-rebase",
                m => anyhow::bail!("Unknown pull mode: {m}"),
            };
            run!(net, &["pull", mode]);
        }
        "push" => {
            if current.is_empty() {
                anyhow::bail!("HEAD is detached: switch to a branch before pushing");
            }
            let has_upstream = git(repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], LOCAL_TIMEOUT).await?.ok;
            let mut args: Vec<&str> = vec!["push"];
            if req.force.unwrap_or(false) {
                args.push("--force-with-lease");
            }
            if !has_upstream {
                args.extend(["-u", "origin", current.as_str()]);
            }
            run!(net, &args);
        }
        "checkout" => {
            let b = need(&req.branch, "branch")?;
            check_ref(repo, b).await?;
            let is_remote = git(repo, &["show-ref", "--verify", "--quiet", &format!("refs/remotes/{b}")], LOCAL_TIMEOUT).await?.ok;
            let is_local = git(repo, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{b}")], LOCAL_TIMEOUT).await?.ok;
            if is_local {
                run!(&["switch", b]);
            } else if is_remote {
                // origin/feat → a local `feat` tracking it (or the existing local one).
                let local = b.split_once('/').map(|(_, rest)| rest).unwrap_or(b);
                let exists = git(repo, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{local}")], LOCAL_TIMEOUT).await?.ok;
                if exists {
                    run!(&["switch", local]);
                } else {
                    run!(&["switch", "-c", local, "--track", b]);
                }
            } else {
                run!(&["switch", "--detach", b]);
            }
        }
        "create_branch" => {
            let name = check_new_branch(repo, need(&req.branch, "branch")?).await?;
            let from = match req.from.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(f) => check_ref(repo, f).await?,
                None => "HEAD".to_string(),
            };
            if req.checkout.unwrap_or(true) {
                run!(&["switch", "-c", &name, &from]);
            } else {
                run!(&["branch", &name, &from]);
            }
        }
        "delete_branch" => {
            let b = need(&req.branch, "branch")?;
            if b == current {
                anyhow::bail!("Can't delete the branch you're on: switch first");
            }
            check_ref(repo, b).await?;
            run!(&["branch", if req.force.unwrap_or(false) { "-D" } else { "-d" }, b]);
        }
        "delete_remote_branch" => {
            let b = need(&req.branch, "branch")?;
            check_ref(repo, b).await?;
            let (remote, name) = b.split_once('/').ok_or_else(|| anyhow::anyhow!("Expected remote/branch, got {b}"))?;
            run!(net, &["push", remote, "--delete", name]);
        }
        "merge" => {
            let b = check_ref(repo, need(&req.branch, "branch")?).await?;
            let flag = match req.mode.as_deref().unwrap_or("ff") {
                "ff" => None,
                "no-ff" => Some("--no-ff"),
                "ff-only" => Some("--ff-only"),
                "squash" => Some("--squash"),
                m => anyhow::bail!("Unknown merge mode: {m}"),
            };
            let mut args = vec!["merge", "--no-edit"];
            args.extend(flag);
            args.push(&b);
            run!(&args);
        }
        "rebase" => {
            let b = check_ref(repo, need(&req.branch, "branch")?).await?;
            run!(&["rebase", &b]);
        }
        "abort" | "continue" => {
            let what = operation_in_progress(repo)
                .await
                .ok_or_else(|| anyhow::anyhow!("No merge, rebase or cherry-pick in progress"))?;
            if op == "abort" {
                run!(&[what.as_str(), "--abort"]);
            } else if what == "merge" {
                run!(&["commit", "--no-edit"]);
            } else {
                run!(&[what.as_str(), "--continue"]);
            }
        }
        "stage" => {
            let paths = lits(&need_paths(req, repo)?);
            let mut args = vec!["add", "-A", "--"];
            args.extend(paths.iter().map(String::as_str));
            run!(&args);
        }
        "stage_all" => {
            run!(&["add", "-A"]);
        }
        "unstage" => {
            let paths = lits(&need_paths(req, repo)?);
            let has_head = git(repo, &["rev-parse", "--verify", "--quiet", "HEAD"], LOCAL_TIMEOUT).await?.ok;
            let mut args = if has_head { vec!["restore", "--staged", "--"] } else { vec!["rm", "--cached", "-r", "-q", "--"] };
            args.extend(paths.iter().map(String::as_str));
            run!(&args);
        }
        "unstage_all" => {
            run!(&["reset", "-q"]);
        }
        "discard" => {
            let paths = need_paths(req, repo)?;
            let status = git(repo, &["status", "--porcelain=v2", "-z", "--untracked-files=all"], LOCAL_TIMEOUT).await?;
            let (_, files) = parse_status_v2(&status.stdout);
            for p in &paths {
                let f = files.iter().find(|f| &f.path == p);
                let spec = lit(p);
                let p = &spec;
                let ok = match f {
                    None => true,
                    Some(f) if f.untracked => run!(&["clean", "-f", "-q", "--", p]),
                    Some(f) if f.index == "A" => {
                        // New in the index, not in HEAD: drop it from the index and the disk.
                        run!(&["rm", "-f", "-q", "--", p])
                    }
                    Some(f) if matches!(f.index.as_str(), "R" | "C") => {
                        // A staged rename: drop the new path, bring the old one back.
                        let gone = run!(&["rm", "-f", "-q", "--", p]);
                        match (gone, f.orig_path.as_deref()) {
                            (true, Some(o)) if f.index == "R" => {
                                run!(&["restore", "--source=HEAD", "--staged", "--worktree", "--", &lit(o)])
                            }
                            (g, _) => g,
                        }
                    }
                    Some(_) => run!(&["restore", "--source=HEAD", "--staged", "--worktree", "--", p]),
                };
                if !ok {
                    break;
                }
            }
        }
        "commit" => {
            let msg = need(&req.message, "message")?;
            let mut args = vec!["commit", "-m", msg];
            if req.amend.unwrap_or(false) {
                args.push("--amend");
            }
            run!(&args);
        }
        "stash" => {
            let mut args = vec!["stash", "push"];
            if req.include_untracked.unwrap_or(true) {
                args.push("--include-untracked");
            }
            let msg = req.message.as_deref().map(str::trim).filter(|s| !s.is_empty());
            if let Some(m) = msg {
                args.extend(["-m", m]);
            }
            run!(&args);
        }
        "stash_pop" | "stash_apply" | "stash_drop" => {
            let i = req.index.ok_or_else(|| anyhow::anyhow!("index is required"))?;
            let name = format!("stash@{{{i}}}");
            let verb = op.trim_start_matches("stash_");
            run!(&["stash", verb, &name]);
        }
        "prune_worktrees" => {
            run!(&["worktree", "prune", "-v"]);
        }
        other => anyhow::bail!("Unsupported git op: {other}"),
    }

    let ok = steps.iter().all(|s| s.ok);
    let mut output = steps.iter().map(GitOut::text).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    if output.is_empty() {
        output = if ok { format!("{op}: done") } else { format!("{op} failed") };
    }
    Ok(GitOpResult { ok, op: op.to_string(), output, overview: overview(repo).await.ok() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_status_v2() {
        let raw = "# branch.oid 1234567890abcdef\0# branch.head feat/x\0# branch.upstream origin/feat/x\0# branch.ab +2 -3\0\
1 .M N... 100644 100644 100644 aaa bbb src/a b.rs\0\
2 R. N... 100644 100644 100644 aaa bbb R100 new.rs\0old.rs\0\
u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.rs\0\
? notes.txt\0";
        let (h, files) = parse_status_v2(raw);
        assert_eq!(h, StatusHeader { head: "1234567".into(), branch: Some("feat/x".into()), upstream: Some("origin/feat/x".into()), ahead: 2, behind: 3 });
        assert_eq!(files.len(), 4);
        assert_eq!(files[0].path, "src/a b.rs");
        assert!(files[0].unstaged() && !files[0].staged());
        assert_eq!((files[1].path.as_str(), files[1].orig_path.as_deref()), ("new.rs", Some("old.rs")));
        assert!(files[1].staged());
        assert!(files[2].conflicted);
        assert!(files[3].untracked);
    }

    #[test]
    fn parses_detached_head_and_branches() {
        let (h, _) = parse_status_v2("# branch.oid abcdef0123\0# branch.head (detached)\0");
        assert_eq!(h.branch, None);
        let us = '\u{1f}';
        let raw = [
            format!("refs/heads/main{us}main{us}origin/main{us}ahead 1, behind 2{us}abc{us}2026-12-01T00:00:00Z{us}Me{us}*{us}/r{us}Init"),
            format!("refs/heads/old{us}old{us}origin/old{us}gone{us}def{us}2026-11-01T00:00:00Z{us}Me{us} {us}/r/.worktrees/old{us}Old work"),
            format!("refs/remotes/origin/HEAD{us}origin{us}{us}{us}abc{us}x{us}Me{us} {us}{us}x"),
            format!("refs/remotes/origin/main{us}origin/main{us}{us}{us}abc{us}x{us}Me{us} {us}{us}Init"),
        ]
        .join("\n");
        let b = parse_branches(&raw, &["old".to_string()], "/r");
        assert_eq!(b.len(), 3);
        assert!(b[0].is_current && b[0].ahead == 1 && b[0].behind == 2 && b[0].worktree_path.is_none());
        assert!(b[1].gone && b[1].merged && b[1].worktree_path.as_deref() == Some("/r/.worktrees/old"));
        assert!(b[2].is_remote && !b[2].merged);
    }

    async fn sh(dir: &Path, args: &[&str]) {
        let o = git(dir, args, LOCAL_TIMEOUT).await.unwrap();
        assert!(o.ok, "git {args:?}: {}", o.stderr);
    }

    async fn repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wb-gitops-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]).await;
        for (k, v) in [("user.email", "t@t"), ("user.name", "t"), ("commit.gpgsign", "false")] {
            sh(&dir, &["config", k, v]).await;
        }
        std::fs::write(dir.join("a.txt"), "base\n").unwrap();
        sh(&dir, &["add", "."]).await;
        sh(&dir, &["commit", "-qm", "base"]).await;
        dir
    }

    fn req(op: &str) -> GitOpReq {
        GitOpReq { op: op.into(), ..Default::default() }
    }

    #[tokio::test]
    async fn branch_stage_commit_merge_and_conflict_flow() {
        let dir = repo().await;
        let r = run_op(&dir, &GitOpReq { branch: Some("feat".into()), ..req("create_branch") }).await.unwrap();
        assert!(r.ok, "{}", r.output);
        assert_eq!(r.overview.unwrap().branch.as_deref(), Some("feat"));

        std::fs::write(dir.join("a.txt"), "feat\n").unwrap();
        std::fs::write(dir.join("new.txt"), "n\n").unwrap();
        let ov = overview(&dir).await.unwrap();
        assert_eq!(ov.files.len(), 2);
        let r = run_op(&dir, &req("stage_all")).await.unwrap();
        assert!(r.overview.unwrap().files.iter().all(|f| f.staged()));
        let r = run_op(&dir, &GitOpReq { message: Some("feat work".into()), ..req("commit") }).await.unwrap();
        assert!(r.ok && r.overview.as_ref().unwrap().files.is_empty(), "{}", r.output);

        run_op(&dir, &GitOpReq { branch: Some("main".into()), ..req("checkout") }).await.unwrap();
        std::fs::write(dir.join("a.txt"), "main\n").unwrap();
        run_op(&dir, &req("stage_all")).await.unwrap();
        run_op(&dir, &GitOpReq { message: Some("main work".into()), ..req("commit") }).await.unwrap();

        // feat is not merged into main yet.
        let ov = overview(&dir).await.unwrap();
        assert!(!ov.branches.iter().find(|b| b.name == "feat").unwrap().merged);

        let r = run_op(&dir, &GitOpReq { branch: Some("feat".into()), ..req("merge") }).await.unwrap();
        assert!(!r.ok, "conflict expected");
        let ov = r.overview.unwrap();
        assert_eq!(ov.operation.as_deref(), Some("merge"));
        assert!(ov.files.iter().any(|f| f.conflicted && f.path == "a.txt"));

        let r = run_op(&dir, &req("abort")).await.unwrap();
        assert!(r.ok, "{}", r.output);
        assert_eq!(r.overview.unwrap().operation, None);

        // Deleting an unmerged branch needs force.
        let r = run_op(&dir, &GitOpReq { branch: Some("feat".into()), ..req("delete_branch") }).await.unwrap();
        assert!(!r.ok);
        let r = run_op(&dir, &GitOpReq { branch: Some("feat".into()), force: Some(true), ..req("delete_branch") }).await.unwrap();
        assert!(r.ok, "{}", r.output);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn discard_stash_and_bad_input() {
        let dir = repo().await;
        std::fs::write(dir.join("a.txt"), "changed\n").unwrap();
        std::fs::write(dir.join("u.txt"), "u\n").unwrap();
        std::fs::write(dir.join("added.txt"), "x\n").unwrap();
        sh(&dir, &["add", "added.txt"]).await;

        let d = diff(&dir, &DiffQuery { path: Some("u.txt".into()), ..Default::default() }).await.unwrap();
        assert!(d.diff.contains("+u"));

        let r = run_op(&dir, &GitOpReq { message: Some("wip".into()), ..req("stash") }).await.unwrap();
        assert!(r.ok, "{}", r.output);
        let ov = r.overview.unwrap();
        assert!(ov.files.is_empty(), "{:?} / {}", ov.files, r.output);
        assert_eq!(ov.stashes.len(), 1);
        let r = run_op(&dir, &GitOpReq { index: Some(0), ..req("stash_pop") }).await.unwrap();
        assert!(r.ok, "{}", r.output);
        assert_eq!(r.overview.unwrap().files.len(), 3);

        let paths = Some(vec!["a.txt".into(), "u.txt".into(), "added.txt".into()]);
        let r = run_op(&dir, &GitOpReq { paths, ..req("discard") }).await.unwrap();
        assert!(r.ok, "{}", r.output);
        assert!(r.overview.unwrap().files.is_empty());
        assert!(!dir.join("u.txt").exists() && !dir.join("added.txt").exists());

        assert!(run_op(&dir, &GitOpReq { paths: Some(vec!["../x".into()]), ..req("stage") }).await.is_err());
        assert!(run_op(&dir, &GitOpReq { branch: Some("--upload-pack=x".into()), ..req("merge") }).await.is_err());
        assert!(run_op(&dir, &GitOpReq { branch: Some("main".into()), ..req("delete_branch") }).await.is_err());
        assert!(run_op(&dir, &req("explode")).await.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
