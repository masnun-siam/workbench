//! Project transfer: copy or move a project's checkout to another machine (docs/multi-host.md,
//! "Project transfer"). Bulk bytes go over ssh to a machine's hc `target` as tar streams (hub-local
//! ends run tar locally); the transfer is a background task whose steps and log live in
//! `project_transfers`.
//!
//! Method: `git clone` from the project's remote on the destination, check out the same commit
//! and branch, then carry local work (unpushed commits as a git bundle, uncommitted changes as a
//! binary diff, untracked and ignored files as tar). No usable remote, or a failed clone: full copy.

use std::{
    collections::HashSet,
    path::PathBuf,
    process::Stdio,
    time::Duration,
};

use chrono::Utc;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::{io::AsyncWriteExt, process::Command};

use crate::models::{ProjectRecord, TransferRecord};

use super::hosts::{self, ExecOutput, LOCAL_ID};

/// Generated folders, skipped anywhere in the tree when ignored files are carried over.
pub const GENERATED_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
    ".parcel-cache", "coverage", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".gradle",
    ".dart_tool", ".expo", "Pods", "DerivedData", ".worktrees",
];

const STEP_TIMEOUT: u64 = 120;
const CLONE_TIMEOUT: u64 = 30 * 60;
const STREAM_TIMEOUT: u64 = 4 * 3600;

// ------------------------------------------------------------------ pure helpers --------

/// Whether a path (relative, `/`-separated) passes through a generated folder.
pub fn is_generated_path(rel: &str) -> bool {
    rel.split('/').any(|c| GENERATED_DIRS.contains(&c))
}

/// Drops the entries that pass through a generated folder.
pub fn filter_generated(list: Vec<String>) -> Vec<String> {
    list.into_iter().filter(|p| !is_generated_path(p)).collect()
}

/// Entries of a NUL-separated list (`git ls-files -z`).
pub fn parse_nul_list(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned())
        .collect()
}

pub fn nul_join(list: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for p in list {
        out.extend_from_slice(p.as_bytes());
        out.push(0);
    }
    out
}

/// POSIX single-quote quoting.
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Default destination: the source path relative to the source machine's matching workspace
/// root, placed under the target's first workspace root; without target roots
/// `<target home>/<folder name>`.
pub fn derive_dest(source_path: &str, source_roots: &[String], target_roots: &[String], target_home: &str) -> String {
    let src = source_path.trim_end_matches('/');
    let folder = src.rsplit('/').find(|s| !s.is_empty()).unwrap_or("project");
    let Some(root0) = target_roots.iter().map(|r| r.trim_end_matches('/')).find(|r| !r.is_empty()) else {
        return format!("{}/{folder}", target_home.trim_end_matches('/'));
    };
    let rel = source_roots
        .iter()
        .map(|r| r.trim_end_matches('/'))
        .filter(|r| !r.is_empty() && src.starts_with(&format!("{r}/")))
        .max_by_key(|r| r.len())
        .map(|r| src[r.len() + 1..].to_string())
        .filter(|r| !r.is_empty())
        .unwrap_or_else(|| folder.to_string());
    format!("{root0}/{rel}")
}

/// A remote another machine can clone (not a path on the source machine).
pub fn usable_remote_url(url: &str) -> Option<String> {
    let u = url.trim();
    if u.is_empty() {
        return None;
    }
    if cfg!(test) && u.starts_with("file://") {
        return Some(u.to_string());
    }
    if u.starts_with('/') || u.starts_with('.') || u.starts_with('~') || u.starts_with("file:") {
        return None;
    }
    Some(u.to_string())
}

/// A destination must be an absolute path without `..`, and not the root.
pub fn validate_dest(path: &str) -> Result<String, String> {
    let p = path.trim().trim_end_matches('/');
    if !p.starts_with('/') {
        return Err("The destination must be an absolute path".to_string());
    }
    if p.split('/').any(|c| c == "..") {
        return Err("The destination must not contain '..'".to_string());
    }
    if p.split('/').filter(|c| !c.is_empty()).count() < 2 {
        return Err("The destination is too close to the root of the machine".to_string());
    }
    Ok(p.to_string())
}

/// Delete safety (docs: "Delete safety"): the path is exactly a recorded location of the project,
/// absolute, not `/`, not a home dir, not a workspace root, and holds `.git` or `.blubird/repos.json`.
pub fn check_delete_safety(
    path: &str,
    recorded: &[String],
    homes: &[String],
    workspace_roots: &[String],
    has_marker: bool,
) -> Result<(), String> {
    let norm = |s: &str| -> String {
        let t = s.trim_end_matches('/');
        if t.is_empty() { "/".to_string() } else { t.to_string() }
    };
    let p = norm(path);
    if !p.starts_with('/') {
        return Err("The path is not absolute".to_string());
    }
    if p == "/" {
        return Err("Refusing to delete the root of the machine".to_string());
    }
    if p.split('/').any(|c| c == ".." || c == ".") {
        return Err("The path is not canonical".to_string());
    }
    if !recorded.iter().any(|r| norm(r) == p) {
        return Err("The path is not a recorded location of this project".to_string());
    }
    if homes.iter().any(|h| !h.is_empty() && norm(h) == p) {
        return Err("Refusing to delete a home folder".to_string());
    }
    if workspace_roots.iter().any(|r| !r.is_empty() && norm(r) == p) {
        return Err("Refusing to delete a workspace root".to_string());
    }
    if !has_marker {
        return Err("The folder has no .git or .blubird/repos.json, so it does not look like the project".to_string());
    }
    Ok(())
}

/// What the original looked like before the copy.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct SourceInfo {
    pub exists: bool,
    pub is_git: bool,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub remote_url: Option<String>,
    pub dirty_files: i64,
    pub untracked_files: i64,
    pub unpushed_commits: i64,
    pub has_marker: bool,
}

impl SourceInfo {
    pub fn status_count(&self) -> i64 {
        self.dirty_files + self.untracked_files
    }
}

const INSPECT_SCRIPT: &str = r#"[ -d "$1" ] || { echo EXISTS=0; exit 0; }
echo EXISTS=1
cd "$1" || exit 1
if [ -f .blubird/repos.json ]; then echo MARKER=1; fi
if [ -e .git ]; then
  echo MARKER=1
  echo GIT=1
  echo "HEAD=$(git rev-parse HEAD 2>/dev/null)"
  echo "BRANCH=$(git symbolic-ref -q --short HEAD 2>/dev/null)"
  r=$(git remote get-url origin 2>/dev/null)
  if [ -z "$r" ]; then r=$(git remote get-url "$(git remote | head -n 1)" 2>/dev/null); fi
  echo "REMOTE=$r"
  st=$(git status --porcelain 2>/dev/null)
  echo "DIRTY=$(printf '%s\n' "$st" | grep -v '^??' | grep -c .)"
  echo "UNTRACKED=$(printf '%s\n' "$st" | grep '^??' | grep -c .)"
  echo "UNPUSHED=$(git rev-list HEAD --not --remotes 2>/dev/null | grep -c .)"
else
  echo GIT=0
fi
exit 0"#;

pub fn parse_inspect(stdout: &str) -> SourceInfo {
    let mut i = SourceInfo::default();
    let num = |v: &str| v.trim().parse::<i64>().unwrap_or(0);
    for line in stdout.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let v = v.trim();
        let opt = || (!v.is_empty()).then(|| v.to_string());
        match k {
            "EXISTS" => i.exists = v == "1",
            "MARKER" => i.has_marker = v == "1",
            "GIT" => i.is_git = v == "1",
            "HEAD" => i.head = opt(),
            "BRANCH" => i.branch = opt(),
            "REMOTE" => i.remote_url = opt(),
            "DIRTY" => i.dirty_files = num(v),
            "UNTRACKED" => i.untracked_files = num(v),
            "UNPUSHED" => i.unpushed_commits = num(v),
            _ => {}
        }
    }
    i
}

// ------------------------------------------------------------------ endpoints -----------

#[cfg(test)]
thread_local! {
    /// A stub ssh for the current test thread (see `services::hc_stub`).
    pub(crate) static TEST_SSH: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

fn ssh_bin() -> PathBuf {
    #[cfg(test)]
    if let Some(p) = TEST_SSH.with(|c| c.borrow().clone()) {
        return p;
    }
    if let Some(p) = std::env::var_os("WORKBENCH_SSH_BIN").filter(|p| !p.is_empty()) {
        return PathBuf::from(p);
    }
    PathBuf::from("ssh")
}

/// One end of a transfer: the hub, or a machine reached with ssh.
#[derive(Debug, Clone)]
pub struct Endpoint {
    pub label: String,
    pub target: Option<String>,
    pub home: String,
    pub roots: Vec<String>,
}

impl Endpoint {
    /// `sh -c script sh args...` here, or over ssh on the machine.
    fn command(&self, script: &str, args: &[&str]) -> Command {
        match &self.target {
            None => {
                let mut c = Command::new("sh");
                c.arg("-c").arg(script).arg("sh").args(args);
                c
            }
            Some(t) => {
                let mut remote = format!("sh -c {} sh", sh_quote(script));
                for a in args {
                    remote.push(' ');
                    remote.push_str(&sh_quote(a));
                }
                let mut c = Command::new(ssh_bin());
                c.args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", t, &remote]);
                c
            }
        }
    }

    async fn capture(&self, script: &str, args: &[&str], stdin: Option<&[u8]>, secs: u64) -> Result<ExecOutput, String> {
        let mut cmd = self.command(script, args);
        cmd.kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::piped());
        cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
        let mut child = cmd.spawn().map_err(|e| format!("cannot run on {}: {e}", self.label))?;
        let mut si = child.stdin.take();
        let write = async {
            if let (Some(bytes), Some(si)) = (stdin, si.as_mut()) {
                let _ = si.write_all(bytes).await;
            }
            drop(si.take());
        };
        let wait = child.wait_with_output();
        let (_, out) = tokio::time::timeout(Duration::from_secs(secs), async { tokio::join!(write, wait) })
            .await
            .map_err(|_| format!("timed out after {secs}s on {}", self.label))?;
        let out = out.map_err(|e| format!("cannot run on {}: {e}", self.label))?;
        Ok(ExecOutput { code: out.status.code().unwrap_or(-1), stdout: out.stdout, stderr: String::from_utf8_lossy(&out.stderr).into_owned() })
    }

    /// Runs a script and returns stdout; a non-zero exit is an error carrying stderr.
    async fn run(&self, script: &str, args: &[&str], secs: u64) -> Result<String, String> {
        let o = self.capture(script, args, None, secs).await?;
        if o.ok() {
            Ok(o.text())
        } else {
            Err(format!("{}: {}", self.label, short(&o.stderr, &o.text())))
        }
    }
}

fn short(stderr: &str, stdout: &str) -> String {
    let s = if stderr.trim().is_empty() { stdout } else { stderr };
    let s = s.trim();
    let tail: String = s.chars().rev().take(400).collect::<Vec<_>>().into_iter().rev().collect();
    if tail.is_empty() { "failed".to_string() } else { tail }
}

/// Runs `src | dst` (stdout of one into stdin of the other); `list` is fed to the source's stdin.
async fn pipe(src: Command, list: Option<Vec<u8>>, dst: Command, secs: u64) -> Result<(), String> {
    let mut src = src;
    src.kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::piped());
    src.stdin(if list.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut s = src.spawn().map_err(|e| format!("cannot start the sending side: {e}"))?;
    let out: Stdio = s
        .stdout
        .take()
        .ok_or_else(|| "no output from the sending side".to_string())?
        .try_into()
        .map_err(|e: std::io::Error| format!("cannot pipe: {e}"))?;
    let mut dst = dst;
    dst.kill_on_drop(true).stdin(out).stdout(Stdio::null()).stderr(Stdio::piped());
    let d = dst.spawn().map_err(|e| format!("cannot start the receiving side: {e}"))?;
    let mut sin = s.stdin.take();
    let write = async move {
        if let (Some(bytes), Some(si)) = (list, sin.as_mut()) {
            let _ = si.write_all(&bytes).await;
        }
        drop(sin.take());
    };
    let (_, so, dout) = tokio::time::timeout(Duration::from_secs(secs), async { tokio::join!(write, s.wait_with_output(), d.wait_with_output()) })
        .await
        .map_err(|_| format!("the copy timed out after {secs}s"))?;
    let so = so.map_err(|e| e.to_string())?;
    let dout = dout.map_err(|e| e.to_string())?;
    if so.status.success() && dout.status.success() {
        return Ok(());
    }
    Err(format!(
        "sending side: {}; receiving side: {}",
        if so.status.success() { "ok".to_string() } else { short(&String::from_utf8_lossy(&so.stderr), "") },
        if dout.status.success() { "ok".to_string() } else { short(&String::from_utf8_lossy(&dout.stderr), "") },
    ))
}

/// The tar of `list` (NUL-separated, relative to `dir`) on `src`, extracted into `dest_dir` on `dst`.
async fn ship_tar(src: &Endpoint, dir: &str, list: Vec<u8>, excludes: bool, dst: &Endpoint, dest_dir: &str) -> Result<(), String> {
    const CREATE: &str = r#"if [ "$(uname -s)" = Darwin ]; then export COPYFILE_DISABLE=1; XA=--no-xattrs; else XA=; fi
d="$1"; shift
exec tar $XA --null -C "$d" -T - -czf - "$@""#;
    let ex: Vec<String> = if excludes { GENERATED_DIRS.iter().map(|d| format!("--exclude={d}")).collect() } else { Vec::new() };
    let mut args: Vec<&str> = vec![dir];
    args.extend(ex.iter().map(String::as_str));
    let s = src.command(CREATE, &args);
    let d = dst.command("mkdir -p \"$1\" && exec tar -xzf - -C \"$1\"", &[dest_dir]);
    pipe(s, Some(list), d, STREAM_TIMEOUT).await
}

// ------------------------------------------------------------------ database ------------

fn warnings_of(t: &TransferRecord) -> Vec<String> {
    serde_json::from_str(&t.warnings_json).unwrap_or_default()
}

pub async fn get_transfer(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<TransferRecord>> {
    Ok(sqlx::query_as("SELECT * FROM project_transfers WHERE id = ?").bind(id).fetch_optional(pool).await?)
}

pub async fn list_transfers(pool: &SqlitePool, project_id: &str) -> anyhow::Result<Vec<TransferRecord>> {
    Ok(sqlx::query_as("SELECT * FROM project_transfers WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50")
        .bind(project_id)
        .fetch_all(pool)
        .await?)
}

/// API view of a transfer.
pub fn transfer_json(t: &TransferRecord) -> Value {
    let name = |id: &Option<String>| id.as_deref().and_then(|i| hosts::host_view(Some(i)).0);
    json!({
        "id": t.id,
        "project_id": t.project_id,
        "from_host_id": t.from_host_id,
        "from_host_name": name(&t.from_host_id),
        "to_host_id": t.to_host_id,
        "to_host_name": name(&t.to_host_id),
        "source_path": t.source_path,
        "dest_path": t.dest_path,
        "mode": t.mode,
        "status": t.status,
        "step": t.step,
        "log": t.log,
        "warnings": warnings_of(t),
        "error": t.error,
        "source_head": t.source_head,
        "source_deletable": t.source_deletable != 0,
        "delete_blocker": t.delete_blocker,
        "source_deleted": t.source_deleted != 0,
        "created_at": t.created_at,
        "finished_at": t.finished_at,
    })
}

async fn note(pool: &SqlitePool, id: &str, step: Option<&str>, msg: &str) {
    let line = format!("{} {msg}\n", Utc::now().format("%H:%M:%S"));
    let _ = sqlx::query("UPDATE project_transfers SET log = log || ?, step = COALESCE(?, step) WHERE id = ?")
        .bind(line)
        .bind(step)
        .bind(id)
        .execute(pool)
        .await;
}

async fn warn(pool: &SqlitePool, id: &str, msg: &str) {
    note(pool, id, None, &format!("warning: {msg}")).await;
    let cur: Option<(String,)> = sqlx::query_as("SELECT warnings_json FROM project_transfers WHERE id = ?").bind(id).fetch_optional(pool).await.ok().flatten();
    let mut list: Vec<String> = cur.and_then(|c| serde_json::from_str(&c.0).ok()).unwrap_or_default();
    list.push(msg.to_string());
    let _ = sqlx::query("UPDATE project_transfers SET warnings_json = ? WHERE id = ?")
        .bind(serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()))
        .bind(id)
        .execute(pool)
        .await;
}

/// Transfers a restart interrupted cannot continue.
pub async fn fail_interrupted(pool: &SqlitePool) {
    let _ = sqlx::query(
        "UPDATE project_transfers SET status = 'failed', error = 'Interrupted by a server restart', finished_at = ? WHERE status IN ('queued', 'running')",
    )
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await;
}

// ------------------------------------------------------------------ planning ------------

/// The hub or a machine as a transfer end. Errors say why it cannot be used.
pub async fn resolve_endpoint(pool: &SqlitePool, host_id: Option<&str>) -> Result<Endpoint, String> {
    let Some(id) = host_id else {
        let settings = crate::db::get_settings(pool).await.map_err(|e| e.to_string())?;
        let home = dirs::home_dir().map(|h| h.to_string_lossy().into_owned()).unwrap_or_default();
        // Project paths are canonical, so a root behind a symlink (/tmp on macOS) matches as well.
        let mut roots = settings.workspace_roots.clone();
        roots.extend(settings.workspace_roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).map(|p| p.to_string_lossy().into_owned()));
        roots.dedup();
        return Ok(Endpoint { label: "this machine".into(), target: None, home, roots });
    };
    let host = hosts::get_host(pool, id).await.map_err(|e| e.to_string())?.ok_or_else(|| "Unknown machine".to_string())?;
    let name = host.name.clone();
    if host.enabled == 0 {
        return Err(format!("{name} is disabled"));
    }
    let entries = hosts::sync_machines(pool).await.map_err(|e| e.to_string())?;
    match entries.iter().find(|e| e.record.id == id).map(|e| e.state.as_str()) {
        Some("connected") => {}
        Some("removed") | None => return Err(format!("{name} was removed from hc")),
        Some(_) => return Err(format!("{name} is offline")),
    }
    let machine = hosts::hc_machines().await.into_iter().find(|m| m.id == id);
    let target = machine
        .as_ref()
        .filter(|m| !m.via_set())
        .and_then(|m| m.target.clone())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| format!("{name} is not reached over plain ssh, so projects cannot be transferred to or from it"))?;
    let mut ep = Endpoint { label: name.clone(), target: Some(target.clone()), home: String::new(), roots: host.workspace_roots() };
    let home = ep
        .run("printf %s \"$HOME\"", &[], 30)
        .await
        .map_err(|e| format!("Cannot reach {name} over ssh ({target}): {e}"))?;
    ep.home = home.trim().to_string();
    if ep.home.is_empty() {
        ep.home = host.home.unwrap_or_default();
    }
    Ok(ep)
}

pub async fn active_runs(pool: &SqlitePool, host_id: Option<&str>, path: &str) -> i64 {
    sqlx::query_as::<_, (i64,)>(
        "SELECT COUNT(*) FROM runs WHERE repo_path = ? AND COALESCE(host_id, '') = ?
         AND status IN ('running', 'interactive', 'handed_off') AND COALESCE(activity, 'working') NOT IN ('done', 'idle')",
    )
    .bind(path)
    .bind(host_id.unwrap_or(""))
    .fetch_one(pool)
    .await
    .map(|r| r.0)
    .unwrap_or(0)
}

async fn running_transfer(pool: &SqlitePool, project_id: &str) -> bool {
    sqlx::query_as::<_, (i64,)>("SELECT COUNT(*) FROM project_transfers WHERE project_id = ? AND status IN ('queued', 'running')")
        .bind(project_id)
        .fetch_one(pool)
        .await
        .map(|r| r.0 > 0)
        .unwrap_or(false)
}

/// A host key from the API (`local`, id or hc name) as a host id (None = the hub).
pub async fn host_key(pool: &SqlitePool, key: &str) -> Result<Option<String>, String> {
    Ok(hosts::find_host(pool, key).await?.map(|h| h.id))
}

/// Where the project lives on `host_id` (None = the hub).
pub async fn location_path(pool: &SqlitePool, project: &ProjectRecord, host_id: Option<&str>) -> Option<String> {
    match host_id {
        None => (!super::projects::is_remote_only(project)).then(|| project.path.clone()),
        Some(h) => hosts::project_locations(pool, &project.id).await.ok()?.into_iter().find(|l| l.host_id == h).map(|l| l.path),
    }
}

#[derive(Debug, Default)]
pub struct Plan {
    pub from: Option<String>,
    pub to: Option<String>,
    pub source_path: String,
    pub dest_path: String,
    pub info: SourceInfo,
    pub active_runs: i64,
    pub blockers: Vec<String>,
    pub move_blocker: Option<String>,
    pub src: Option<Endpoint>,
    pub dst: Option<Endpoint>,
}

/// Everything the preview shows and `start` enforces. Problems are collected as blockers.
pub async fn plan(pool: &SqlitePool, project: &ProjectRecord, from: Option<&str>, to: Option<&str>, dest: Option<&str>) -> Plan {
    let mut p = Plan { from: from.map(String::from), to: to.map(String::from), ..Default::default() };
    if from == to {
        p.blockers.push("The source and the destination are the same machine".to_string());
        return p;
    }
    match location_path(pool, project, from).await {
        Some(path) => p.source_path = path,
        None => p.blockers.push("The project has no checkout on the source machine".to_string()),
    }
    if location_path(pool, project, to).await.is_some() {
        p.blockers.push("The project already has a checkout on the destination machine".to_string());
    }
    if running_transfer(pool, &project.id).await {
        p.blockers.push("Another transfer of this project is still running".to_string());
    }
    match resolve_endpoint(pool, from).await {
        Ok(e) => p.src = Some(e),
        Err(e) => p.blockers.push(e),
    }
    match resolve_endpoint(pool, to).await {
        Ok(e) => p.dst = Some(e),
        Err(e) => p.blockers.push(e),
    }
    if let (Some(src), Some(dst)) = (&p.src, &p.dst) {
        let derived = derive_dest(&p.source_path, &src.roots, &dst.roots, &dst.home);
        match validate_dest(dest.filter(|d| !d.trim().is_empty()).unwrap_or(&derived)) {
            Ok(d) => p.dest_path = d,
            Err(e) => {
                p.dest_path = derived;
                p.blockers.push(e);
            }
        }
    }
    if let (Some(src), false) = (&p.src, p.source_path.is_empty()) {
        match src.run(INSPECT_SCRIPT, &[&p.source_path], STEP_TIMEOUT).await {
            Ok(out) => {
                p.info = parse_inspect(&out);
                if !p.info.exists {
                    p.blockers.push(format!("{} does not exist on the source machine", p.source_path));
                } else if p.info.is_git && p.info.head.is_none() {
                    p.blockers.push("The repository has no commits yet".to_string());
                }
            }
            Err(e) => p.blockers.push(format!("Cannot inspect the source: {e}")),
        }
        p.active_runs = active_runs(pool, from, &p.source_path).await;
        if p.active_runs > 0 {
            p.move_blocker = Some(format!("{} active run(s) use the original; end them before moving", p.active_runs));
        }
    }
    if let (Some(dst), false) = (&p.dst, p.dest_path.is_empty()) {
        if p.blockers.iter().all(|b| !b.starts_with("The destination")) {
            if dst.run(DEST_EMPTY, &[&p.dest_path], 30).await.is_err() {
                p.blockers.push(format!("The destination {} exists and is not empty on {}", p.dest_path, dst.label));
            }
        }
    }
    p
}

const DEST_EMPTY: &str = r#"if [ -e "$1" ]; then [ -d "$1" ] && [ -z "$(ls -A "$1")" ] || exit 3; fi; exit 0"#;

/// Inserts a queued transfer and spawns it. Blockers (and move-only blockers) refuse it.
pub async fn start(pool: &SqlitePool, project: &ProjectRecord, from: Option<&str>, to: Option<&str>, dest: Option<&str>, mode: &str) -> Result<TransferRecord, String> {
    if mode != "copy" && mode != "move" {
        return Err("mode must be 'copy' or 'move'".to_string());
    }
    static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _gate = GATE.lock().await;
    let p = plan(pool, project, from, to, dest).await;
    let mut blockers = p.blockers.clone();
    if mode == "move" {
        blockers.extend(p.move_blocker.clone());
    }
    if !blockers.is_empty() {
        return Err(blockers.join("; "));
    }
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO project_transfers (id, project_id, from_host_id, to_host_id, source_path, dest_path, mode, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)",
    )
    .bind(&id)
    .bind(&project.id)
    .bind(from)
    .bind(to)
    .bind(&p.source_path)
    .bind(&p.dest_path)
    .bind(mode)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    let rec = get_transfer(pool, &id).await.map_err(|e| e.to_string())?.ok_or("transfer vanished")?;
    let pool2 = pool.clone();
    let id2 = id.clone();
    tokio::spawn(async move { run_transfer(&pool2, &id2).await });
    Ok(rec)
}

// ------------------------------------------------------------------ the transfer --------

/// Runs one queued transfer to the end and records the outcome (never panics the caller).
pub async fn run_transfer(pool: &SqlitePool, id: &str) {
    let _ = sqlx::query("UPDATE project_transfers SET status = 'running', step = 'Starting' WHERE id = ?").bind(id).execute(pool).await;
    let res = execute(pool, id).await;
    let now = Utc::now().to_rfc3339();
    match res {
        Ok(()) => {
            let _ = sqlx::query("UPDATE project_transfers SET status = 'done', step = 'Done', finished_at = ? WHERE id = ?").bind(&now).bind(id).execute(pool).await;
            note(pool, id, None, "Transfer finished").await;
        }
        Err(e) => {
            note(pool, id, None, &format!("failed: {e}")).await;
            let _ = sqlx::query("UPDATE project_transfers SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").bind(&e).bind(&now).bind(id).execute(pool).await;
        }
    }
}

const CLONE_SCRIPT: &str = r#"mkdir -p "$(dirname "$2")" || exit 1
GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes' exec git clone --quiet "$1" "$2""#;

/// Args: dir, head, branch, bundle path (may be empty).
const FINALIZE_SCRIPT: &str = r#"cd "$1" || exit 1
head="$2"; branch="$3"; bundle="$4"
git checkout -q --detach 2>/dev/null
if [ -n "$bundle" ]; then
  git fetch -q "$bundle" '+refs/heads/*:refs/wbxfer/heads/*' || exit 4
  git fetch -q "$bundle" 'HEAD:refs/wbxfer/head' 2>/dev/null
  git for-each-ref --format='%(refname) %(objectname)' refs/wbxfer/heads | while read -r ref sha; do
    git update-ref "refs/heads/${ref#refs/wbxfer/heads/}" "$sha"
  done
  rm -f "$bundle"
fi
git cat-file -e "$head^{commit}" 2>/dev/null || { echo "commit $head is not in the clone" >&2; exit 3; }
if [ -n "$branch" ]; then
  git checkout -q -B "$branch" "$head" || exit 5
  if git rev-parse -q --verify "refs/remotes/origin/$branch" >/dev/null; then
    git branch -q --set-upstream-to="origin/$branch" "$branch" 2>/dev/null
  fi
else
  git checkout -q --detach "$head" || exit 5
fi
for r in $(git for-each-ref --format='%(refname)' refs/wbxfer); do git update-ref -d "$r"; done
exit 0"#;

const CLEAR_SCRIPT: &str = r#"[ -d "$1" ] && find "$1" -mindepth 1 -maxdepth 1 -exec rm -rf {} +; exit 0"#;

/// `git ls-files -z` with extra args, on the source.
async fn ls_files(src: &Endpoint, dir: &str, args: &str) -> Result<Vec<String>, String> {
    let script = format!("cd \"$1\" && git ls-files -z {args}");
    let o = src.capture(&script, &[dir], None, STEP_TIMEOUT).await?;
    if !o.ok() {
        return Err(format!("{}: git ls-files failed: {}", src.label, short(&o.stderr, "")));
    }
    Ok(parse_nul_list(&o.stdout))
}

/// Untracked files plus ignored files/folders, without the generated folders.
async fn others(src: &Endpoint, dir: &str) -> Result<Vec<String>, String> {
    let mut list = ls_files(src, dir, "--others --exclude-standard").await?;
    list.extend(ls_files(src, dir, "--others --ignored --exclude-standard --directory").await?);
    let mut seen = HashSet::new();
    Ok(filter_generated(list).into_iter().filter(|p| seen.insert(p.clone())).collect())
}

async fn execute(pool: &SqlitePool, id: &str) -> Result<(), String> {
    let t = get_transfer(pool, id).await.map_err(|e| e.to_string())?.ok_or("transfer not found")?;
    let project: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&t.project_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("project not found")?;
    note(pool, id, Some("Checking both machines"), &format!("{} {} -> {}", t.mode, t.source_path, t.dest_path)).await;
    let src = resolve_endpoint(pool, t.from_host_id.as_deref()).await?;
    let dst = resolve_endpoint(pool, t.to_host_id.as_deref()).await?;
    let info = parse_inspect(&src.run(INSPECT_SCRIPT, &[&t.source_path], STEP_TIMEOUT).await?);
    if !info.exists {
        return Err(format!("{} does not exist on {}", t.source_path, src.label));
    }
    if t.mode == "move" && active_runs(pool, t.from_host_id.as_deref(), &t.source_path).await > 0 {
        return Err("The original has active runs; end them before moving".to_string());
    }
    dst.run(DEST_EMPTY, &[&t.dest_path], 30)
        .await
        .map_err(|_| format!("The destination {} exists and is not empty on {}", t.dest_path, dst.label))?;
    let _ = sqlx::query("UPDATE project_transfers SET source_head = ? WHERE id = ?").bind(&info.head).bind(id).execute(pool).await;
    note(
        pool,
        id,
        None,
        &format!(
            "source: {}{} dirty={} untracked={} unpushed={}",
            if info.is_git { "git repo" } else { "plain folder" },
            info.branch.as_deref().map(|b| format!(" on {b}")).unwrap_or_default(),
            info.dirty_files,
            info.untracked_files,
            info.unpushed_commits
        ),
    )
    .await;

    let mut cloned = false;
    let url = info.remote_url.as_deref().and_then(usable_remote_url).filter(|_| info.is_git && info.head.is_some());
    if let Some(url) = url {
        note(pool, id, Some("Cloning from the remote"), &format!("git clone {url} on {}", dst.label)).await;
        match clone_path(pool, id, &src, &dst, &t, &info, &url).await {
            Ok(()) => cloned = true,
            Err(e) => {
                warn(pool, id, &format!("clone path failed ({e}); falling back to a full copy")).await;
                let _ = dst.run(CLEAR_SCRIPT, &[&t.dest_path], 60).await;
            }
        }
    } else if info.is_git {
        note(pool, id, None, "no remote another machine can clone: full copy").await;
    }
    if !cloned {
        full_copy(pool, id, &src, &dst, &t, &info).await?;
    }

    note(pool, id, Some("Verifying"), "comparing HEAD and status").await;
    let dest_canon = dst.run("cd \"$1\" && pwd -P", &[&t.dest_path], 30).await?.trim().to_string();
    let dest_canon = if dest_canon.is_empty() { t.dest_path.clone() } else { dest_canon };
    if info.is_git {
        let after = parse_inspect(&dst.run(INSPECT_SCRIPT, &[&t.dest_path], STEP_TIMEOUT).await?);
        if after.head != info.head {
            return Err(format!("Verification failed: HEAD is {:?} on the destination, {:?} on the source", after.head, info.head));
        }
        if after.status_count() != info.status_count() {
            warn(pool, id, &format!("changed files differ: {} on the source, {} on the destination", info.status_count(), after.status_count())).await;
        } else {
            note(pool, id, None, &format!("verified: HEAD matches, {} changed file(s) on both", after.status_count())).await;
        }
    } else {
        note(pool, id, None, "not a git repository: nothing to verify").await;
    }

    note(pool, id, Some("Registering"), "recording the new location").await;
    register(pool, id, &project, &t, &dest_canon).await?;

    let (deletable, blocker) = if t.mode != "move" {
        (false, None)
    } else if !info.is_git {
        (false, Some("The original is not a git repository, so the copy could not be verified".to_string()))
    } else if info.unpushed_commits > 0 {
        (false, Some(format!("The original has {} commit(s) that are on no remote", info.unpushed_commits)))
    } else {
        (true, None)
    };
    let _ = sqlx::query("UPDATE project_transfers SET source_deletable = ?, delete_blocker = ?, dest_path = ? WHERE id = ?")
        .bind(i64::from(deletable))
        .bind(blocker)
        .bind(&dest_canon)
        .bind(id)
        .execute(pool)
        .await;
    Ok(())
}

async fn clone_path(pool: &SqlitePool, id: &str, src: &Endpoint, dst: &Endpoint, t: &TransferRecord, info: &SourceInfo, url: &str) -> Result<(), String> {
    let head = info.head.clone().ok_or("no HEAD")?;
    let o = dst.capture(CLONE_SCRIPT, &[url, &t.dest_path], None, CLONE_TIMEOUT).await?;
    if !o.ok() {
        return Err(format!("git clone failed on {}: {}", dst.label, short(&o.stderr, "")));
    }
    // Commits that are on no remote travel as a bundle.
    let mut bundle = String::new();
    let all_unpushed = src
        .run("cd \"$1\" && git rev-list HEAD --branches --not --remotes 2>/dev/null | grep -c .; exit 0", &[&t.source_path], STEP_TIMEOUT)
        .await
        .ok()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(info.unpushed_commits);
    if all_unpushed > 0 {
        note(pool, id, Some("Sending unpushed commits"), &format!("{all_unpushed} commit(s) on no remote")).await;
        bundle = format!("/tmp/wb-xfer-{id}.bundle");
        let s = src.command("cd \"$1\" && exec git bundle create - HEAD --branches --not --remotes", &[&t.source_path]);
        let d = dst.command("cat > \"$1\"", &[&bundle]);
        pipe(s, None, d, STREAM_TIMEOUT).await?;
    }
    let branch = info.branch.clone().unwrap_or_default();
    dst.run(FINALIZE_SCRIPT, &[&t.dest_path, &head, &branch, &bundle], 120).await?;
    if info.dirty_files > 0 {
        note(pool, id, Some("Applying uncommitted changes"), &format!("{} file(s)", info.dirty_files)).await;
        let diff = src.capture("cd \"$1\" && git diff --binary HEAD", &[&t.source_path], None, STEP_TIMEOUT * 5).await?;
        if !diff.ok() {
            return Err(format!("git diff failed: {}", short(&diff.stderr, "")));
        }
        if !diff.stdout.is_empty() {
            let a = dst.capture("cd \"$1\" && git apply --binary --whitespace=nowarn -", &[&t.dest_path], Some(&diff.stdout), STEP_TIMEOUT * 5).await?;
            if !a.ok() {
                return Err(format!("git apply failed: {}", short(&a.stderr, "")));
            }
        }
    }
    // `.git/info/exclude` is the repo's own ignore list; a clone does not have it.
    let ex = src.capture("cd \"$1\" && [ -f .git/info/exclude ] && cat .git/info/exclude; exit 0", &[&t.source_path], None, STEP_TIMEOUT).await?;
    if !ex.stdout.is_empty() {
        let w = dst.capture("mkdir -p \"$1/.git/info\" && cat > \"$1/.git/info/exclude\"", &[&t.dest_path], Some(&ex.stdout), 60).await?;
        if !w.ok() {
            return Err(format!("cannot write .git/info/exclude: {}", short(&w.stderr, "")));
        }
    }
    carry_others(pool, id, src, dst, t).await
}

async fn carry_others(pool: &SqlitePool, id: &str, src: &Endpoint, dst: &Endpoint, t: &TransferRecord) -> Result<(), String> {
    note(pool, id, Some("Copying untracked and ignored files"), "looking for untracked and ignored files").await;
    let list = others(src, &t.source_path).await?;
    if list.is_empty() {
        note(pool, id, None, "nothing untracked or ignored to carry over").await;
        return Ok(());
    }
    note(pool, id, None, &format!("{} entries (generated folders skipped)", list.len())).await;
    ship_tar(src, &t.source_path, nul_join(&list), true, dst, &t.dest_path).await
}

async fn full_copy(pool: &SqlitePool, id: &str, src: &Endpoint, dst: &Endpoint, t: &TransferRecord, info: &SourceInfo) -> Result<(), String> {
    note(pool, id, Some("Copying the working tree"), "full copy including .git").await;
    if info.is_git {
        let mut tracked = ls_files(src, &t.source_path, "--cached").await?;
        let deleted: HashSet<String> = ls_files(src, &t.source_path, "--deleted").await?.into_iter().collect();
        tracked.retain(|p| !deleted.contains(p));
        tracked.push(".git".to_string());
        note(pool, id, None, &format!("{} tracked file(s) and .git", tracked.len() - 1)).await;
        ship_tar(src, &t.source_path, nul_join(&tracked), false, dst, &t.dest_path).await?;
        carry_others(pool, id, src, dst, t).await
    } else {
        ship_tar(src, &t.source_path, nul_join(&[".".to_string()]), true, dst, &t.dest_path).await
    }
}

/// Records the new location (docs: "Register").
async fn register(pool: &SqlitePool, id: &str, project: &ProjectRecord, t: &TransferRecord, dest: &str) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    match &t.to_host_id {
        Some(host) => {
            sqlx::query(
                "INSERT INTO project_locations (project_id, host_id, path, last_scanned_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT(project_id, host_id) DO UPDATE SET path = excluded.path, last_scanned_at = excluded.last_scanned_at",
            )
            .bind(&project.id)
            .bind(host)
            .bind(dest)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        }
        None => {
            if super::projects::is_remote_only(project) {
                let clash: Option<(String,)> =
                    sqlx::query_as("SELECT id FROM projects WHERE path = ? AND id != ?").bind(dest).bind(&project.id).fetch_optional(pool).await.map_err(|e| e.to_string())?;
                if clash.is_some() {
                    warn(pool, id, &format!("another project already uses {dest}; the project keeps its remote path")).await;
                } else {
                    sqlx::query("UPDATE projects SET path = ? WHERE id = ?").bind(dest).bind(&project.id).execute(pool).await.map_err(|e| e.to_string())?;
                }
            }
        }
    }
    if t.mode == "move" {
        sqlx::query("UPDATE projects SET default_host_id = ? WHERE id = ?").bind(&t.to_host_id).bind(&project.id).execute(pool).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------------ delete original -----

/// `POST /api/transfers/{id}/delete-source`: deletes the original after a verified move. Err is
/// the reason it was refused.
pub async fn delete_source(pool: &SqlitePool, id: &str) -> Result<TransferRecord, String> {
    let t = get_transfer(pool, id).await.map_err(|e| e.to_string())?.ok_or("Transfer not found")?;
    if t.status != "done" {
        return Err("The transfer has not finished".to_string());
    }
    if t.mode != "move" {
        return Err("Only a move can delete the original".to_string());
    }
    if t.source_deleted != 0 {
        return Err("The original was already deleted".to_string());
    }
    if t.source_deletable == 0 {
        return Err(t.delete_blocker.clone().unwrap_or_else(|| "The original cannot be deleted".to_string()));
    }
    let project: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&t.project_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("The project no longer exists")?;
    let from = t.from_host_id.as_deref();
    let src = resolve_endpoint(pool, from).await?;

    let recorded: Vec<String> = location_path(pool, &project, from).await.into_iter().collect();
    let homes = vec![src.home.clone()];
    let roots = src.roots.clone();
    let marker = src
        .run("[ -e \"$1/.git\" ] || [ -f \"$1/.blubird/repos.json\" ] && echo yes", &[&t.source_path], 30)
        .await
        .map(|o| o.trim() == "yes")
        .unwrap_or(false);
    check_delete_safety(&t.source_path, &recorded, &homes, &roots, marker)?;

    if active_runs(pool, from, &t.source_path).await > 0 {
        return Err("The original has active runs".to_string());
    }
    let info = parse_inspect(&src.run(INSPECT_SCRIPT, &[&t.source_path], STEP_TIMEOUT).await?);
    if info.unpushed_commits > 0 {
        return Err(format!("The original has {} commit(s) that are on no remote", info.unpushed_commits));
    }
    // The copy has to be there too.
    let dest_ep = resolve_endpoint(pool, t.to_host_id.as_deref()).await.map_err(|e| format!("Cannot check the copy: {e}"))?;
    let copy = parse_inspect(&dest_ep.run(INSPECT_SCRIPT, &[&t.dest_path], STEP_TIMEOUT).await?);
    if !copy.exists {
        return Err("The copy no longer exists at the destination".to_string());
    }

    // Registration first, so the project never points at a deleted folder.
    match from {
        None => {
            let locs = hosts::project_locations(pool, &project.id).await.map_err(|e| e.to_string())?;
            let pick = locs
                .iter()
                .find(|l| Some(l.host_id.as_str()) == project.default_host_id.as_deref())
                .or_else(|| locs.first())
                .ok_or("The project has no other location; refusing to delete its only checkout")?;
            sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
                .bind(hosts::remote_only_path(&pick.host_id, &pick.path))
                .bind(&project.id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
        }
        Some(h) => {
            let others = location_exists_elsewhere(pool, &project, h).await;
            if !others {
                return Err("The project has no other location; refusing to delete its only checkout".to_string());
            }
            sqlx::query("DELETE FROM project_locations WHERE project_id = ? AND host_id = ?").bind(&project.id).bind(h).execute(pool).await.map_err(|e| e.to_string())?;
            if super::projects::is_remote_only(&project) && project.path == hosts::remote_only_path(h, &t.source_path) {
                let locs = hosts::project_locations(pool, &project.id).await.map_err(|e| e.to_string())?;
                if let Some(pick) = locs.iter().find(|l| Some(l.host_id.as_str()) == project.default_host_id.as_deref()).or_else(|| locs.first()) {
                    let _ = sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
                        .bind(hosts::remote_only_path(&pick.host_id, &pick.path))
                        .bind(&project.id)
                        .execute(pool)
                        .await;
                }
            }
        }
    }
    let rm = src.run("rm -rf -- \"$1\"", &[&t.source_path], 600).await;
    if let Err(e) = rm {
        note(pool, id, None, &format!("deleting the original failed: {e}")).await;
        return Err(format!("Could not delete the original: {e}"));
    }
    let _ = sqlx::query("UPDATE project_transfers SET source_deleted = 1 WHERE id = ?").bind(id).execute(pool).await;
    note(pool, id, None, &format!("deleted the original at {} on {}", t.source_path, src.label)).await;
    get_transfer(pool, id).await.map_err(|e| e.to_string())?.ok_or_else(|| "Transfer not found".to_string())
}

/// Whether the project has a checkout other than `host_id`'s (the hub counts when it has a real path).
async fn location_exists_elsewhere(pool: &SqlitePool, project: &ProjectRecord, host_id: &str) -> bool {
    if !super::projects::is_remote_only(project) {
        return true;
    }
    hosts::project_locations(pool, &project.id).await.map(|l| l.iter().any(|x| x.host_id != host_id)).unwrap_or(false)
}

/// Hub id used in transfer endpoints of the API.
pub fn key_or_local(id: &Option<String>) -> &str {
    id.as_deref().unwrap_or(LOCAL_ID)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn dest_follows_the_workspace_root_layout() {
        let d = derive_dest("/Users/me/code/work/api", &s(&["/Users/me/code"]), &s(&["/srv/dev"]), "/home/me");
        assert_eq!(d, "/srv/dev/work/api");
        // the deepest matching root wins
        let d = derive_dest("/Users/me/code/work/api", &s(&["/Users/me/code", "/Users/me/code/work"]), &s(&["/srv/dev/"]), "/home/me");
        assert_eq!(d, "/srv/dev/api");
        // no matching source root: the folder name under the first target root
        assert_eq!(derive_dest("/opt/x/api", &s(&["/Users/me/code"]), &s(&["/srv/dev", "/srv/b"]), "/home/me"), "/srv/dev/api");
        // a target without roots: its home
        assert_eq!(derive_dest("/Users/me/code/api/", &s(&["/Users/me/code"]), &[], "/home/me/"), "/home/me/api");
        // a root that only shares a name prefix is not a match
        assert_eq!(derive_dest("/Users/me/codex/api", &s(&["/Users/me/code"]), &s(&["/srv"]), "/h"), "/srv/api");
    }

    #[test]
    fn generated_folders_are_skipped_anywhere() {
        assert!(is_generated_path("node_modules/"));
        assert!(is_generated_path("web/node_modules/react/index.js"));
        assert!(is_generated_path("a/b/.venv"));
        assert!(is_generated_path("server/target/"));
        assert!(!is_generated_path(".env"));
        assert!(!is_generated_path("src/targets/a.rs"));
        assert!(!is_generated_path("notes/build.md"));
        let kept = filter_generated(s(&[".env", "node_modules/", "pkg/dist/x.js", "config/local.json", ".worktrees/a/"]));
        assert_eq!(kept, s(&[".env", "config/local.json"]));
        assert_eq!(parse_nul_list(b"a\0b c\0\0d/\0"), s(&["a", "b c", "d/"]));
        assert_eq!(nul_join(&s(&["a", "b"])), b"a\0b\0");
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
    }

    #[test]
    fn delete_safety_guards() {
        let rec = s(&["/srv/dev/api"]);
        let homes = s(&["/home/me"]);
        let roots = s(&["/srv/dev"]);
        assert!(check_delete_safety("/srv/dev/api", &rec, &homes, &roots, true).is_ok());
        assert!(check_delete_safety("/srv/dev/api/", &rec, &homes, &roots, true).is_ok());
        assert!(check_delete_safety("/srv/dev/api", &rec, &homes, &roots, false).is_err());
        assert!(check_delete_safety("/srv/dev/other", &rec, &homes, &roots, true).is_err());
        assert!(check_delete_safety("/", &s(&["/"]), &homes, &roots, true).is_err());
        assert!(check_delete_safety("/home/me", &s(&["/home/me"]), &homes, &roots, true).is_err());
        assert!(check_delete_safety("/srv/dev", &s(&["/srv/dev"]), &homes, &roots, true).is_err());
        assert!(check_delete_safety("relative/api", &s(&["relative/api"]), &homes, &roots, true).is_err());
        assert!(check_delete_safety("/srv/dev/../etc", &s(&["/srv/dev/../etc"]), &homes, &roots, true).is_err());
    }

    #[test]
    fn dest_and_remote_validation() {
        assert_eq!(validate_dest("/srv/dev/api/").unwrap(), "/srv/dev/api");
        assert!(validate_dest("api").is_err());
        assert!(validate_dest("/srv/../etc/api").is_err());
        assert!(validate_dest("/").is_err());
        assert!(validate_dest("/home").is_err());
        assert_eq!(usable_remote_url("https://github.com/a/b.git").as_deref(), Some("https://github.com/a/b.git"));
        assert_eq!(usable_remote_url("git@github.com:a/b.git").as_deref(), Some("git@github.com:a/b.git"));
        assert!(usable_remote_url("/srv/git/b.git").is_none());
        assert!(usable_remote_url("../b.git").is_none());
        assert!(usable_remote_url("  ").is_none());
    }

    #[test]
    fn inspect_output_parses() {
        let i = parse_inspect("EXISTS=1\nMARKER=1\nGIT=1\nHEAD=abc\nBRANCH=main\nREMOTE=https://x/y.git\nDIRTY=  2\nUNTRACKED=1\nUNPUSHED=3\n");
        assert_eq!(
            i,
            SourceInfo {
                exists: true,
                is_git: true,
                head: Some("abc".into()),
                branch: Some("main".into()),
                remote_url: Some("https://x/y.git".into()),
                dirty_files: 2,
                untracked_files: 1,
                unpushed_commits: 3,
                has_marker: true
            }
        );
        assert_eq!(i.status_count(), 3);
        assert!(!parse_inspect("EXISTS=0\n").exists);
        let d = parse_inspect("EXISTS=1\nGIT=1\nHEAD=\nBRANCH=\nREMOTE=\n");
        assert!(d.head.is_none() && d.branch.is_none() && d.remote_url.is_none());
    }
}
