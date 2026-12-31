//! Multi-host runs: other machines are hc machines (`hc machine add <ssh-target>`). There is no
//! Workbench daemon on them; hc is the remote layer (SSH transport, terminals that outlive the
//! hub, `hc exec`, `hc file`). Every call to hc for a machine goes through this module so tests
//! can stub it (`WORKBENCH_HC_BIN`).

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{OnceLock, RwLock},
    time::Duration,
};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::{io::AsyncWriteExt, process::Command};

use crate::models::{HostRecord, ProjectRecord};

use super::pty::PtyManager;

/// Health older than this is re-checked when a machine is picked.
pub const HEALTH_MAX_AGE_SECS: i64 = 60;
/// Id of the hub in API responses.
pub const LOCAL_ID: &str = "local";

// ------------------------------------------------------------------ name/state view -----

/// `host id -> (name, raw hc state)`; read by `RunRecord`'s serializer so every run response
/// carries `host_name` / `host_state` without a lookup per call site.
fn view_table() -> &'static RwLock<HashMap<String, (String, String)>> {
    static T: OnceLock<RwLock<HashMap<String, (String, String)>>> = OnceLock::new();
    T.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn set_view(id: &str, name: &str, state: &str) {
    if let Ok(mut t) = view_table().write() {
        t.insert(id.to_string(), (name.to_string(), state.to_string()));
    }
}

/// `connected` or `offline` for the API: anything but a connected machine is offline.
pub fn api_state(raw: &str) -> &'static str {
    if raw == "connected" {
        "connected"
    } else {
        "offline"
    }
}

/// `(host_name, host_state)` of a run's machine; `(None, None)` for the hub.
pub fn host_view(host_id: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(id) = host_id.filter(|s| !s.is_empty()) else { return (None, None) };
    let t = view_table().read().ok();
    match t.as_ref().and_then(|t| t.get(id)) {
        Some((name, state)) => (Some(name.clone()), Some(api_state(state).to_string())),
        None => (None, Some("offline".to_string())),
    }
}

/// Seeds the view from the table (state unknown until the first `hc machine ls`).
pub async fn load_view(pool: &SqlitePool) {
    if let Ok(rows) = sqlx::query_as::<_, (String, String)>("SELECT id, name FROM hosts").fetch_all(pool).await {
        for (id, name) in rows {
            let already = view_table().read().ok().is_some_and(|t| t.contains_key(&id));
            if !already {
                set_view(&id, &name, "unknown");
            }
        }
    }
}

// ------------------------------------------------------------------ host context --------

/// What the adapters and the runner need to reach a run's machine.
#[derive(Debug, Clone)]
pub struct HostCtx {
    pub id: String,
    pub name: String,
    pub home: String,
}

pub async fn get_host(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<HostRecord>> {
    Ok(sqlx::query_as("SELECT * FROM hosts WHERE id = ?").bind(id).fetch_optional(pool).await?)
}

/// A host by id or (case-insensitive) hc name; `Ok(None)` for `local` / empty.
pub async fn find_host(pool: &SqlitePool, key: &str) -> Result<Option<HostRecord>, String> {
    let key = key.trim();
    if key.is_empty() || key.eq_ignore_ascii_case(LOCAL_ID) {
        return Ok(None);
    }
    let rows: Vec<HostRecord> = sqlx::query_as("SELECT * FROM hosts").fetch_all(pool).await.map_err(|e| e.to_string())?;
    rows.into_iter()
        .find(|h| h.id == key || h.name.eq_ignore_ascii_case(key))
        .map(Some)
        .ok_or_else(|| format!("Unknown machine '{key}'"))
}

/// The context of a run's machine (None for the hub or an unknown id). `home` may be empty
/// until the first health check.
pub async fn ctx_for(pool: &SqlitePool, host_id: Option<&str>) -> Option<HostCtx> {
    let id = host_id.filter(|s| !s.is_empty())?;
    let h = get_host(pool, id).await.ok().flatten()?;
    Some(HostCtx { id: h.id, name: h.name, home: h.home.unwrap_or_default() })
}

// ------------------------------------------------------------------ hc plumbing ---------

fn hc() -> anyhow::Result<PathBuf> {
    PtyManager::hc_bin().ok_or_else(|| anyhow::anyhow!("hc CLI not found"))
}

#[derive(Debug, Clone)]
pub struct ExecOutput {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

impl ExecOutput {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
    pub fn ok(&self) -> bool {
        self.code == 0
    }
}

async fn run_hc(args: &[String], stdin: Option<&[u8]>, timeout: Duration) -> anyhow::Result<ExecOutput> {
    let mut cmd = Command::new(hc()?);
    cmd.args(args).kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::piped());
    if stdin.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    let mut child = cmd.spawn()?;
    if let (Some(bytes), Some(mut si)) = (stdin, child.stdin.take()) {
        si.write_all(bytes).await?;
        drop(si);
    }
    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| anyhow::anyhow!("hc timed out after {}s", timeout.as_secs()))??;
    Ok(ExecOutput {
        code: out.status.code().unwrap_or(-1),
        stdout: out.stdout,
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// `hc exec --on <name> [--cwd P] [--timeout S] -- argv` (no shell: use `sh -c` for one).
pub async fn remote_exec(name: &str, cwd: Option<&str>, argv: &[&str], timeout_secs: u64) -> anyhow::Result<ExecOutput> {
    let mut args: Vec<String> = vec!["exec".into(), "--on".into(), name.into()];
    if let Some(c) = cwd {
        args.extend(["--cwd".into(), c.into()]);
    }
    args.extend(["--timeout".into(), timeout_secs.to_string(), "--".into()]);
    args.extend(argv.iter().map(|s| s.to_string()));
    // hc enforces `--timeout` on the remote command; ours leaves room for the SSH round trip.
    run_hc(&args, None, Duration::from_secs(timeout_secs + 15)).await
}

/// Writes `bytes` to `path` on the machine (missing folders are made) and sets `mode`.
pub async fn remote_write(name: &str, path: &str, bytes: &[u8], mode: u32) -> anyhow::Result<()> {
    let args: Vec<String> = vec!["file".into(), "write".into(), "--on".into(), name.into(), path.into()];
    let out = run_hc(&args, Some(bytes), Duration::from_secs(60)).await?;
    anyhow::ensure!(out.ok(), "hc file write {path} failed: {}", out.stderr.trim());
    let m = format!("{mode:o}");
    let out = remote_exec(name, None, &["chmod", &m, path], 20).await?;
    anyhow::ensure!(out.ok(), "chmod {path} failed: {}", out.stderr.trim());
    Ok(())
}

/// Up to `max` bytes of `path` starting at byte `offset` (`tail -c +N | head -c M`). A missing
/// file is an error.
pub async fn remote_read_bytes_from(name: &str, path: &str, offset: u64, max: usize) -> anyhow::Result<Vec<u8>> {
    let script = format!("tail -c +{} \"$1\" | head -c {}", offset + 1, max);
    let out = remote_exec(name, None, &["sh", "-c", &script, "sh", path], 30).await?;
    anyhow::ensure!(out.ok(), "cannot read {path}: {}", out.stderr.trim());
    Ok(out.stdout)
}

/// Up to `max` bytes of a text file on the machine, read with `hc file read`.
pub async fn remote_read_file(name: &str, path: &str, max: usize) -> anyhow::Result<Vec<u8>> {
    let args: Vec<String> = vec!["file".into(), "read".into(), "--on".into(), name.into(), path.into()];
    let out = run_hc(&args, None, Duration::from_secs(30)).await?;
    anyhow::ensure!(out.ok(), "hc file read {path} failed: {}", out.stderr.trim());
    let mut b = out.stdout;
    b.truncate(max);
    Ok(b)
}

/// Size in bytes of a remote file.
pub async fn remote_file_len(name: &str, path: &str) -> anyhow::Result<u64> {
    let out = remote_exec(name, None, &["sh", "-c", "wc -c < \"$1\"", "sh", path], 20).await?;
    anyhow::ensure!(out.ok(), "cannot stat {path}: {}", out.stderr.trim());
    out.text().trim().parse().map_err(|_| anyhow::anyhow!("unexpected size output: {}", out.text().trim()))
}

/// Whether `path` is a directory on the hub (`host` None) or the machine.
pub async fn dir_exists(host: Option<&HostCtx>, path: &str) -> bool {
    match host {
        None => Path::new(path).is_dir(),
        Some(h) => remote_exec(&h.name, None, &["test", "-d", path], 20).await.is_ok_and(|o| o.ok()),
    }
}

// ------------------------------------------------------------------ machines ------------

#[derive(Debug, Clone, Deserialize)]
pub struct HcMachine {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub state: String,
    /// ssh target (`user@host`) of a machine hc reaches directly.
    #[serde(default)]
    pub target: Option<String>,
    /// Set (true or a name) when the machine is reached through another machine, not plain ssh.
    #[serde(default)]
    pub via: Value,
}

impl HcMachine {
    pub fn via_set(&self) -> bool {
        match &self.via {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::String(s) => !s.is_empty(),
            _ => true,
        }
    }
}

/// `hc machine ls --json`, parsed (empty when hc is missing or fails).
pub async fn hc_machines() -> Vec<HcMachine> {
    match run_hc(&["machine".into(), "ls".into(), "--json".into()], None, Duration::from_secs(20)).await {
        Ok(o) if o.ok() => parse_machines(&o.text()),
        _ => Vec::new(),
    }
}

pub fn parse_machines(stdout: &str) -> Vec<HcMachine> {
    serde_json::from_str::<Value>(stdout.trim())
        .ok()
        .and_then(|v| v.get("machines").cloned())
        .and_then(|m| serde_json::from_value(m).ok())
        .unwrap_or_default()
}

/// A machine row with its live state.
#[derive(Debug, Clone)]
pub struct HostEntry {
    pub record: HostRecord,
    /// Raw hc state (`connected`, ...), or `removed` when hc no longer lists the machine.
    pub state: String,
}

impl HostEntry {
    pub fn removed(&self) -> bool {
        self.state == "removed"
    }
}

/// `hc machine ls --json`, upserts the rows (names refreshed) and returns every known machine
/// with its live state. Without hc, returns the stored rows as `removed`.
pub async fn sync_machines(pool: &SqlitePool) -> anyhow::Result<Vec<HostEntry>> {
    let listed: Option<Vec<HcMachine>> = match run_hc(&["machine".into(), "ls".into(), "--json".into()], None, Duration::from_secs(20)).await {
        Ok(o) if o.ok() => Some(parse_machines(&o.text())),
        _ => None,
    };
    let now = Utc::now().to_rfc3339();
    if let Some(list) = &listed {
        for m in list {
            let connected = m.state == "connected";
            sqlx::query(
                "INSERT INTO hosts (id, name, created_at, last_seen_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name,
                 last_seen_at = CASE WHEN ? THEN excluded.last_seen_at ELSE hosts.last_seen_at END",
            )
            .bind(&m.id)
            .bind(&m.name)
            .bind(&now)
            .bind(connected.then(|| now.clone()))
            .bind(connected)
            .execute(pool)
            .await?;
        }
    }
    let rows: Vec<HostRecord> = sqlx::query_as("SELECT * FROM hosts ORDER BY LOWER(name)").fetch_all(pool).await?;
    let live: HashMap<&str, &str> = listed
        .as_ref()
        .map(|l| l.iter().map(|m| (m.id.as_str(), m.state.as_str())).collect())
        .unwrap_or_default();
    let mut out = Vec::new();
    for r in rows {
        let state = match (&listed, live.get(r.id.as_str())) {
            (_, Some(s)) => (*s).to_string(),
            (Some(_), None) => "removed".to_string(),
            // hc could not be asked: keep what we knew, but never claim connected.
            (None, None) => "unknown".to_string(),
        };
        set_view(&r.id, &r.name, &state);
        out.push(HostEntry { record: r, state });
    }
    Ok(out)
}

// ------------------------------------------------------------------ health --------------

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct HostHealth {
    pub state: String,
    pub reachable: bool,
    pub home: Option<String>,
    pub os: Option<String>,
    pub tools: BTreeMap<String, bool>,
    pub claude_logged_in: bool,
    pub skills_dir: bool,
    pub checked_at: String,
}

const TOOLS: [&str; 7] = ["claude", "gh", "git", "opencode", "agy", "qwen", "hc"];

fn health_script() -> String {
    // `hc exec` runs a non-login shell that never sources ~/.bashrc, so its PATH misses
    // installer dirs such as ~/.opencode/bin (the official curl installer). Prepend the
    // common user-local dirs before probing with `which`.
    let mut s = String::from(
        "PATH=\"$HOME/.opencode/bin:$HOME/.local/bin:$HOME/bin:$PATH\"; export PATH; \
         echo \"HOME=$HOME\"; echo \"OS=$(uname -s)\"; ",
    );
    for t in TOOLS {
        s.push_str(&format!("if which {t} >/dev/null 2>&1; then echo tool.{t}=1; else echo tool.{t}=0; fi; "));
    }
    s.push_str(
        "if [ -f \"$HOME/.claude/.credentials.json\" ] || [ -n \"$ANTHROPIC_API_KEY\" ]; then echo claude_logged_in=1; else echo claude_logged_in=0; fi; \
         if [ -d \"$HOME/.claude/skills\" ] || [ -d \"$HOME/.claude/plugins\" ]; then echo skills_dir=1; else echo skills_dir=0; fi",
    );
    s
}

/// Parses the `KEY=VALUE` output of the health script.
pub fn parse_health(stdout: &str, state: &str) -> HostHealth {
    let mut h = HostHealth { state: state.to_string(), reachable: true, checked_at: Utc::now().to_rfc3339(), ..Default::default() };
    for line in stdout.lines() {
        let Some((k, v)) = line.trim().split_once('=') else { continue };
        match k {
            "HOME" if !v.is_empty() => h.home = Some(v.to_string()),
            "OS" if !v.is_empty() => h.os = Some(v.to_string()),
            "claude_logged_in" => h.claude_logged_in = v == "1",
            "skills_dir" => h.skills_dir = v == "1",
            _ => {
                if let Some(t) = k.strip_prefix("tool.") {
                    h.tools.insert(t.to_string(), v == "1");
                }
            }
        }
    }
    h
}

/// Runs the health probe on the machine and stores it (`health_json`, `home`, `os`).
pub async fn refresh_health(pool: &SqlitePool, host: &HostRecord, state: &str) -> HostHealth {
    let health = if state != "connected" {
        HostHealth { state: state.to_string(), reachable: false, checked_at: Utc::now().to_rfc3339(), ..Default::default() }
    } else {
        match remote_exec(&host.name, None, &["sh", "-c", &health_script()], 20).await {
            Ok(o) if o.ok() => parse_health(&o.text(), state),
            Ok(o) => {
                tracing::warn!(host = %host.name, stderr = %o.stderr.trim(), "machine health probe failed");
                HostHealth { state: state.to_string(), reachable: false, checked_at: Utc::now().to_rfc3339(), ..Default::default() }
            }
            Err(err) => {
                tracing::warn!(host = %host.name, error = ?err, "machine health probe failed");
                HostHealth { state: state.to_string(), reachable: false, checked_at: Utc::now().to_rfc3339(), ..Default::default() }
            }
        }
    };
    let json = serde_json::to_string(&health).ok();
    let _ = sqlx::query("UPDATE hosts SET health_json = ?, home = COALESCE(?, home), os = COALESCE(?, os) WHERE id = ?")
        .bind(json)
        .bind(&health.home)
        .bind(&health.os)
        .bind(&host.id)
        .execute(pool)
        .await;
    health
}

pub fn stored_health(host: &HostRecord) -> Option<HostHealth> {
    host.health_json.as_deref().and_then(|s| serde_json::from_str(s).ok())
}

fn health_is_fresh(h: &HostHealth) -> bool {
    chrono::DateTime::parse_from_rfc3339(&h.checked_at)
        .map(|t| (Utc::now() - t.with_timezone(&Utc)).num_seconds() < HEALTH_MAX_AGE_SECS)
        .unwrap_or(false)
}

/// Whether `engine` can launch on the machine; the error is the reason shown greyed out in the
/// picker and returned by `create_run`.
pub fn check_launchable(host: &HostRecord, state: &str, health: Option<&HostHealth>, engine: &str) -> Result<(), String> {
    let name = &host.name;
    if host.enabled == 0 {
        return Err(format!("{name} is disabled"));
    }
    match state {
        "connected" => {}
        "removed" => return Err(format!("{name} was removed from hc")),
        _ => return Err(format!("{name} is offline")),
    }
    let Some(h) = health else { return Err(format!("{name} has not been health-checked yet")) };
    if !h.reachable {
        return Err(format!("{name} is not reachable"));
    }
    if super::adapters::profiles::profile_of(engine).is_some() {
        return Err(format!("cc-profile accounts run on this machine only, not on {name}"));
    }
    let adapter = super::adapters::require(engine)?;
    let bin = adapter.binary();
    if h.tools.get(bin) == Some(&false) {
        return Err(format!("{bin} is not installed on {name}"));
    }
    if engine == "claude" && !h.claude_logged_in {
        return Err(format!("claude is not logged in on {name}"));
    }
    Ok(())
}

/// `check_launchable` with live state and a health no older than a minute (re-probed if older).
pub async fn launchable(pool: &SqlitePool, host: &HostRecord, engine: &str) -> Result<HostCtx, String> {
    let state = view_table()
        .read()
        .ok()
        .and_then(|t| t.get(&host.id).map(|(_, s)| s.clone()))
        .unwrap_or_else(|| "unknown".to_string());
    // The table can be stale (or empty in a fresh process): ask hc once when it is not connected.
    let state = if state == "connected" {
        state
    } else {
        sync_machines(pool)
            .await
            .ok()
            .and_then(|l| l.into_iter().find(|e| e.record.id == host.id).map(|e| e.state))
            .unwrap_or(state)
    };
    let current = get_host(pool, &host.id).await.ok().flatten().unwrap_or_else(|| host.clone());
    let mut health = stored_health(&current);
    if state == "connected" && !health.as_ref().is_some_and(health_is_fresh) {
        health = Some(refresh_health(pool, &current, &state).await);
    }
    check_launchable(&current, &state, health.as_ref(), engine)?;
    let home = health.and_then(|h| h.home).or(current.home.clone()).unwrap_or_default();
    Ok(HostCtx { id: current.id, name: current.name, home })
}

// ------------------------------------------------------------------ run dir mirror ------

/// Rewrites every occurrence of the hub's run dir in `s` to the machine's.
pub fn rewrite_run_dir(s: &str, local: &Path, remote: &str) -> String {
    let l = local.to_string_lossy();
    if l.is_empty() {
        return s.to_string();
    }
    s.replace(l.as_ref(), remote)
}

pub fn remote_run_dir(home: &str, run_id: &str) -> String {
    format!("{}/.workbench/runs/{run_id}", home.trim_end_matches('/'))
}

/// Copies every file of the hub's run dir to the machine (dir 0700, files keep their mode).
pub async fn mirror_run_dir(host: &HostCtx, local: &Path, remote: &str) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let out = remote_exec(&host.name, None, &["sh", "-c", "mkdir -p \"$1\" && chmod 700 \"$1\"", "sh", remote], 20).await?;
    anyhow::ensure!(out.ok(), "cannot create {remote} on {}: {}", host.name, out.stderr.trim());
    let mut files = Vec::new();
    for e in walkdir::WalkDir::new(local).into_iter().filter_map(Result::ok) {
        if e.file_type().is_file() {
            files.push(e.path().to_path_buf());
        }
    }
    for f in files {
        let rel = f.strip_prefix(local)?.to_string_lossy().replace('\\', "/");
        let mode = std::fs::metadata(&f)?.permissions().mode() & 0o777;
        let bytes = std::fs::read(&f)?;
        if let Some((dir, _)) = rel.rsplit_once('/') {
            let d = format!("{remote}/{dir}");
            let _ = remote_exec(&host.name, None, &["sh", "-c", "mkdir -p \"$1\" && chmod 700 \"$1\"", "sh", &d], 20).await;
        }
        remote_write(&host.name, &format!("{remote}/{rel}"), &bytes, if mode == 0 { 0o600 } else { mode }).await?;
    }
    Ok(())
}

/// Copies hub-local files a prompt refers to into `<home>/.workbench/runs/<run>/attachments/`
/// and returns their machine paths (same order). A file that cannot be copied keeps its hub
/// path (the agent then reports it missing) and a warning is logged.
#[allow(dead_code)] // no prompt carries hub-local files yet; the run dir is mirrored whole
pub async fn ship_files(host: &HostCtx, run_id: &str, files: &[PathBuf]) -> Vec<String> {
    let dir = format!("{}/attachments", remote_run_dir(&host.home, run_id));
    let mut used = HashSet::new();
    let mut out = Vec::new();
    for (i, f) in files.iter().enumerate() {
        let mut base = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| format!("file-{i}"));
        if !used.insert(base.clone()) {
            base = format!("{i}-{base}");
            used.insert(base.clone());
        }
        let dest = format!("{dir}/{base}");
        let res = match tokio::fs::read(f).await {
            Ok(bytes) => remote_write(&host.name, &dest, &bytes, 0o600).await,
            Err(e) => Err(e.into()),
        };
        match res {
            Ok(()) => out.push(dest),
            Err(err) => {
                tracing::warn!(host = %host.name, file = %f.display(), error = ?err, "could not ship attachment");
                out.push(f.to_string_lossy().into_owned());
            }
        }
    }
    out
}

/// Deletes the remote `launch.sh` (it holds env secrets) once the terminal has read it.
pub fn delete_remote_launch_script_later(host_name: String, path: String) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let _ = remote_exec(&host_name, None, &["rm", "-f", &path], 20).await;
    });
}

// ------------------------------------------------------------------ resolution ----------

/// Where a run launches. `explicit`: `None` = not asked; `Some(None)` = the hub; `Some(Some(id))`
/// = that machine. `locations`: machines the project exists on. `local_ok`: the project has a
/// real local checkout.
pub fn pick_host(
    explicit: Option<Option<&str>>,
    default_host_id: Option<&str>,
    locations: &[String],
    local_ok: bool,
) -> Result<Option<String>, String> {
    if let Some(e) = explicit {
        return Ok(e.map(String::from));
    }
    if let Some(d) = default_host_id.filter(|d| locations.iter().any(|l| l == d)) {
        return Ok(Some(d.to_string()));
    }
    if local_ok {
        return Ok(None);
    }
    match locations {
        [only] => Ok(Some(only.clone())),
        [] => Err("The project has no checkout on this machine or on any connected machine".to_string()),
        _ => Err("The project exists on several machines; pick one with `host`".to_string()),
    }
}

/// Worktree-creating launches (tsk, coordinator, proxy) stay on the hub: a machine other than
/// `local` is refused with `"<kind> runs are local-only for now"`.
pub fn ensure_local_only(host: Option<&str>, kind: &str) -> Result<(), String> {
    match host.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(()),
        Some(h) if h.eq_ignore_ascii_case(LOCAL_ID) => Ok(()),
        Some(_) => Err(format!("{kind} runs are local-only for now")),
    }
}

pub async fn project_locations(pool: &SqlitePool, project_id: &str) -> anyhow::Result<Vec<crate::models::ProjectLocation>> {
    Ok(sqlx::query_as("SELECT * FROM project_locations WHERE project_id = ? ORDER BY host_id")
        .bind(project_id)
        .fetch_all(pool)
        .await?)
}

/// A `locations` entry of the project responses.
#[derive(Debug, Clone, Serialize)]
pub struct LocationView {
    /// `local` for the hub.
    pub host_id: String,
    /// None for the hub.
    pub host_name: Option<String>,
    pub path: String,
    pub last_scanned_at: Option<String>,
}

/// Local first (`projects.path`, unless it is a remote-only `hc://` path), then each machine.
pub async fn locations_view(pool: &SqlitePool, project: &ProjectRecord) -> Vec<LocationView> {
    let mut out = Vec::new();
    if !super::projects::is_remote_only(project) {
        out.push(LocationView { host_id: LOCAL_ID.into(), host_name: None, path: project.path.clone(), last_scanned_at: None });
    }
    for l in project_locations(pool, &project.id).await.unwrap_or_default() {
        let name = host_view(Some(&l.host_id)).0;
        out.push(LocationView { host_id: l.host_id, host_name: name, path: l.path, last_scanned_at: Some(l.last_scanned_at) });
    }
    out
}

// ------------------------------------------------------------------ project scan --------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanHit {
    pub path: String,
    pub kind: String,
    pub github_repo: Option<String>,
    pub name: String,
}

const SCAN_SCRIPT: &str = r#"root="$1"
find "$root" -maxdepth 5 \( -name .git -print -prune \) -o \( \( -name node_modules -o -name target -o -name .worktrees -o -name dist -o -name build -o -name .venv -o -name vendor \) -prune \) -o \( -name repos.json -path '*/.blubird/repos.json' -print \) 2>/dev/null | while IFS= read -r p; do
  case "$p" in
    */.blubird/repos.json) d=${p%/.blubird/repos.json}; kind=product_docs;;
    */.git) d=${p%/.git}; kind=repo;;
    *) continue;;
  esac
  rel=${d#"$root"}
  n=$(printf %s "$rel" | tr -cd / | wc -c)
  [ "$n" -le 3 ] || continue
  rp=$(cd "$d" 2>/dev/null && pwd -P) || continue
  url=$(git -C "$d" remote get-url origin 2>/dev/null)
  printf 'D\t%s\t%s\t%s\n' "$rp" "$kind" "$url"
done"#;

/// Parses the scan script's `D<TAB>path<TAB>kind<TAB>origin url` lines. A folder reported as
/// both a repo and a product-docs folder is product docs.
pub fn parse_scan_output(stdout: &str) -> Vec<ScanHit> {
    let mut by_path: BTreeMap<String, ScanHit> = BTreeMap::new();
    for line in stdout.lines() {
        let mut parts = line.split('\t');
        if parts.next() != Some("D") {
            continue;
        }
        let (Some(path), Some(kind)) = (parts.next(), parts.next()) else { continue };
        let url = parts.next().unwrap_or("").trim();
        if path.is_empty() || !path.starts_with('/') {
            continue;
        }
        let kind = if kind == "product_docs" { "product_docs" } else { "repo" };
        let name = path.rsplit('/').find(|s| !s.is_empty()).unwrap_or(path).to_string();
        let gh = (!url.is_empty()).then(|| super::projects::parse_github_slug(url)).flatten();
        let hit = by_path.entry(path.to_string()).or_insert(ScanHit { path: path.to_string(), kind: kind.to_string(), github_repo: None, name });
        if kind == "product_docs" {
            hit.kind = "product_docs".into();
        }
        if hit.github_repo.is_none() {
            hit.github_repo = gh;
        }
    }
    by_path.into_values().collect()
}

/// The existing project a hit belongs to: same normalized GitHub repo first (earliest project
/// wins), else, for a hit without a remote, a project without one with the same folder name and
/// kind.
pub fn match_hit<'a>(projects: &'a [ProjectRecord], hit: &ScanHit) -> Option<&'a ProjectRecord> {
    let folder = |p: &ProjectRecord| -> String {
        let path = p.path.trim_end_matches('/');
        path.rsplit('/').next().unwrap_or(path).to_lowercase()
    };
    let mut candidates: Vec<&ProjectRecord> = match hit.github_repo.as_deref().and_then(super::projects::normalize_repo) {
        Some(key) => projects.iter().filter(|p| p.github_repo.as_deref().and_then(super::projects::normalize_repo).as_deref() == Some(key.as_str())).collect(),
        None => projects
            .iter()
            .filter(|p| {
                p.github_repo.as_deref().and_then(super::projects::normalize_repo).is_none()
                    && p.kind == hit.kind
                    && folder(p) == hit.name.to_lowercase()
            })
            .collect(),
    };
    // A project with a real local checkout beats a remote-only (`hc://`) one, then earliest.
    candidates.sort_by(|a, b| {
        a.path.starts_with("hc://")
            .cmp(&b.path.starts_with("hc://"))
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    candidates.into_iter().next()
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct ScanSummary {
    pub roots: usize,
    pub found: usize,
    pub matched: usize,
    pub created: usize,
    pub removed: usize,
}

/// Scans the machine's workspace roots, upserts `project_locations`, drops the machine's
/// locations that were not seen again and creates remote-only projects for unmatched folders.
pub async fn scan_host(pool: &SqlitePool, host: &HostRecord) -> anyhow::Result<ScanSummary> {
    let mut roots = host.workspace_roots();
    if roots.is_empty() {
        if let Some(home) = host.home.as_deref().filter(|h| !h.is_empty()) {
            roots.push(home.to_string());
        }
    }
    let mut hits: Vec<ScanHit> = Vec::new();
    let mut ok_roots = 0usize;
    for root in &roots {
        let out = remote_exec(&host.name, None, &["sh", "-c", SCAN_SCRIPT, "sh", root], 120).await?;
        if !out.ok() {
            tracing::warn!(host = %host.name, root = %root, stderr = %out.stderr.trim(), "remote scan failed");
            continue;
        }
        ok_roots += 1;
        hits.extend(parse_scan_output(&out.text()));
    }
    if ok_roots == 0 && !roots.is_empty() {
        anyhow::bail!("scan failed on every root of {}", host.name);
    }
    hits.sort_by(|a, b| a.path.cmp(&b.path));
    hits.dedup_by(|a, b| a.path == b.path);
    let summary = apply_scan(pool, host, &hits, roots.len()).await?;
    sqlx::query("UPDATE hosts SET last_scanned_at = ? WHERE id = ?")
        .bind(Utc::now().to_rfc3339())
        .bind(&host.id)
        .execute(pool)
        .await?;
    Ok(summary)
}

/// The database half of a scan (separate so it can be tested without hc).
pub async fn apply_scan(pool: &SqlitePool, host: &HostRecord, hits: &[ScanHit], roots: usize) -> anyhow::Result<ScanSummary> {
    let now = Utc::now().to_rfc3339();
    let mut projects: Vec<ProjectRecord> = sqlx::query_as("SELECT * FROM projects").fetch_all(pool).await?;
    let known: Vec<crate::models::ProjectLocation> =
        sqlx::query_as("SELECT * FROM project_locations WHERE host_id = ?").bind(&host.id).fetch_all(pool).await?;
    let mut summary = ScanSummary { roots, found: hits.len(), ..Default::default() };
    let mut seen: HashSet<String> = HashSet::new();
    let mut folded: HashSet<String> = HashSet::new();
    for hit in hits {
        let by_path = known.iter().find(|l| l.path == hit.path).map(|l| l.project_id.clone());
        let synthetic = remote_only_path(&host.id, &hit.path);
        let current = by_path.or_else(|| projects.iter().find(|p| p.path == synthetic).map(|p| p.id.clone()));
        let matched = match_hit(&projects, hit).map(|p| (p.id.clone(), p.path.starts_with("hc://")));
        let current_is_remote_only =
            current.as_deref().is_some_and(|id| projects.iter().any(|p| p.id == id && p.path.starts_with("hc://")));
        let project_id = match (current, matched) {
            // A remote-only project whose repo now also has a real checkout (e.g. the hub scanned
            // after the machine): fold it into that project, runs included.
            (Some(cur), Some((real, false))) if current_is_remote_only && cur != real => {
                sqlx::query("UPDATE runs SET project_id = ? WHERE project_id = ?").bind(&real).bind(&cur).execute(pool).await?;
                sqlx::query("DELETE FROM project_locations WHERE project_id = ? AND host_id = ?").bind(&cur).bind(&host.id).execute(pool).await?;
                folded.insert(cur);
                Some(real)
            }
            (Some(cur), _) => Some(cur),
            (None, m) => m.map(|(id, _)| id),
        };
        let project_id = match project_id {
            Some(id) if !seen.contains(&id) => {
                summary.matched += 1;
                id
            }
            Some(_) => continue, // a second clone of the same project on this machine
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                sqlx::query(
                    "INSERT INTO projects (id, name, path, kind, github_repo, parent_product_id, repos_json, discovered_auto, pinned, created_at)
                     VALUES (?, ?, ?, ?, ?, NULL, NULL, 1, 0, ?)",
                )
                .bind(&id)
                .bind(&hit.name)
                .bind(&synthetic)
                .bind(&hit.kind)
                .bind(&hit.github_repo)
                .bind(&now)
                .execute(pool)
                .await?;
                if let Ok(rec) = sqlx::query_as::<_, ProjectRecord>("SELECT * FROM projects WHERE id = ?").bind(&id).fetch_one(pool).await {
                    projects.push(rec);
                }
                summary.created += 1;
                id
            }
        };
        seen.insert(project_id.clone());
        sqlx::query(
            "INSERT INTO project_locations (project_id, host_id, path, last_scanned_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(project_id, host_id) DO UPDATE SET path = excluded.path, last_scanned_at = excluded.last_scanned_at",
        )
        .bind(&project_id)
        .bind(&host.id)
        .bind(&hit.path)
        .bind(&now)
        .execute(pool)
        .await?;
    }
    for l in known {
        if !seen.contains(&l.project_id) && !folded.contains(&l.project_id) {
            sqlx::query("DELETE FROM project_locations WHERE project_id = ? AND host_id = ?")
                .bind(&l.project_id)
                .bind(&host.id)
                .execute(pool)
                .await?;
            summary.removed += 1;
        }
    }
    // Remote-only projects nobody has a location for any more.
    sqlx::query(
        "DELETE FROM projects WHERE path LIKE 'hc://%' AND discovered_auto = 1
         AND id NOT IN (SELECT project_id FROM project_locations)",
    )
    .execute(pool)
    .await?;
    Ok(summary)
}

/// Synthetic unique `projects.path` of a project that exists only on a machine.
pub fn remote_only_path(host_id: &str, remote_path: &str) -> String {
    format!("hc://{host_id}{remote_path}")
}

// ------------------------------------------------------------------ monitor -------------

/// Every 60s refreshes machine states from `hc machine ls` (no exec). A machine that turns
/// connected gets a health check and a project scan.
pub fn spawn_monitor(pool: SqlitePool) {
    tokio::spawn(async move {
        let mut last: HashMap<String, String> = HashMap::new();
        loop {
            if PtyManager::hc_bin().is_some() {
                match sync_machines(&pool).await {
                    Ok(entries) => {
                        for e in entries {
                            let was = last.insert(e.record.id.clone(), e.state.clone());
                            let became_connected = e.state == "connected" && was.as_deref() != Some("connected");
                            if became_connected && e.record.enabled != 0 {
                                let pool = pool.clone();
                                let rec = e.record.clone();
                                tokio::spawn(async move {
                                    let health = refresh_health(&pool, &rec, "connected").await;
                                    let rec = get_host(&pool, &rec.id).await.ok().flatten().unwrap_or(rec);
                                    let rec = HostRecord { home: health.home.or(rec.home.clone()), ..rec };
                                    if let Err(err) = scan_host(&pool, &rec).await {
                                        tracing::warn!(host = %rec.name, error = ?err, "machine scan failed");
                                    }
                                });
                            }
                        }
                    }
                    Err(err) => tracing::warn!(error = ?err, "machine sync failed"),
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

// ------------------------------------------------------------------ API views -----------

/// An entry of `GET /api/hosts`.
pub fn host_json(e: &HostEntry) -> Value {
    let r = &e.record;
    json!({
        "id": r.id,
        "name": r.name,
        "state": e.state,
        "enabled": r.enabled != 0,
        "workspace_roots": r.workspace_roots(),
        "max_parallel": r.max_parallel,
        "default_engine": r.default_engine,
        "os": r.os,
        "home": r.home,
        "health": stored_health(r),
        "last_seen_at": r.last_seen_at,
        "last_scanned_at": r.last_scanned_at,
        "removed": e.removed(),
    })
}

/// The synthetic first entry: the hub.
pub fn local_json(settings: &crate::models::WorkbenchSettings) -> Value {
    json!({
        "id": LOCAL_ID,
        "name": "This machine",
        "state": "connected",
        "enabled": true,
        "workspace_roots": settings.workspace_roots,
        "max_parallel": settings.max_parallel,
        "default_engine": settings.default_engine,
        "os": std::env::consts::OS,
        "home": dirs::home_dir().map(|h| h.to_string_lossy().into_owned()),
        "health": Value::Null,
        "last_seen_at": Value::Null,
        "last_scanned_at": Value::Null,
        "removed": false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(enabled: i64) -> HostRecord {
        HostRecord {
            id: "h1".into(),
            name: "homelab".into(),
            enabled,
            workspace_roots_json: "[]".into(),
            max_parallel: 2,
            default_engine: None,
            home: Some("/home/siam".into()),
            os: None,
            health_json: None,
            last_seen_at: None,
            last_scanned_at: None,
            created_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    fn healthy() -> HostHealth {
        parse_health(
            "HOME=/home/siam\nOS=Linux\ntool.claude=1\ntool.gh=0\ntool.git=1\ntool.opencode=0\ntool.agy=0\ntool.qwen=1\ntool.hc=1\nclaude_logged_in=1\nskills_dir=0\n",
            "connected",
        )
    }

    /// The run dir is copied to the machine with its permissions; the launcher script keeps 0700.
    #[tokio::test]
    async fn run_dir_mirrors_with_modes() {
        use std::os::unix::fs::PermissionsExt;
        let _g = crate::services::hc_stub::lock().await;
        let tmp = tempfile::tempdir().unwrap();
        let local = tmp.path().join("local/runs/r1");
        let env = vec![("K".to_string(), "v 'x'".to_string())];
        crate::services::pty::write_launch_script(&local, &env, &["claude".to_string(), "hi".to_string()]).unwrap();
        std::fs::create_dir_all(local.join("sub")).unwrap();
        std::fs::write(local.join("skill.md"), "# skill").unwrap();
        std::fs::write(local.join("sub/events.jsonl"), "{}").unwrap();
        std::fs::set_permissions(local.join("skill.md"), std::fs::Permissions::from_mode(0o600)).unwrap();
        let host = HostCtx { id: "h1".into(), name: "testbox".into(), home: tmp.path().join("rhome").to_string_lossy().into_owned() };
        let remote = remote_run_dir(&host.home, "r1");
        mirror_run_dir(&host, &local, &remote).await.unwrap();
        let mode = |p: &str| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(std::fs::read_to_string(format!("{remote}/skill.md")).unwrap(), "# skill");
        assert_eq!(mode(&format!("{remote}/skill.md")), 0o600);
        assert_eq!(mode(&format!("{remote}/launch.sh")), 0o700);
        assert_eq!(mode(&remote), 0o700);
        assert_eq!(std::fs::read_to_string(format!("{remote}/sub/events.jsonl")).unwrap(), "{}");
        assert!(std::fs::read_to_string(format!("{remote}/launch.sh")).unwrap().contains("export K='v '\\''x'\\'''"));

        // Attachments land under the run's attachments folder; a missing file keeps its hub path.
        let a = tmp.path().join("pic.png");
        std::fs::write(&a, b"png").unwrap();
        let shipped = ship_files(&host, "r1", &[a.clone(), tmp.path().join("nope.png")]).await;
        assert_eq!(shipped[0], format!("{remote}/attachments/pic.png"));
        assert_eq!(std::fs::read(&shipped[0]).unwrap(), b"png");
        assert_eq!(shipped[1], tmp.path().join("nope.png").to_string_lossy());
    }

    #[test]
    fn health_script_uses_which_with_user_bin_dirs() {
        let script = health_script();
        assert!(script.contains("$HOME/.opencode/bin"));
        assert!(script.contains("if which opencode >/dev/null 2>&1"));
        assert!(!script.contains("command -v"));
    }

    #[test]
    fn health_output_parses() {
        let h = healthy();
        assert_eq!(h.home.as_deref(), Some("/home/siam"));
        assert_eq!(h.os.as_deref(), Some("Linux"));
        assert_eq!(h.tools.get("claude"), Some(&true));
        assert_eq!(h.tools.get("gh"), Some(&false));
        assert!(h.claude_logged_in && !h.skills_dir && h.reachable);
    }

    #[test]
    fn launchable_reasons() {
        let h = healthy();
        assert!(check_launchable(&host(1), "connected", Some(&h), "claude").is_ok());
        assert_eq!(check_launchable(&host(0), "connected", Some(&h), "claude").unwrap_err(), "homelab is disabled");
        assert_eq!(check_launchable(&host(1), "disconnected", Some(&h), "claude").unwrap_err(), "homelab is offline");
        assert!(check_launchable(&host(1), "removed", Some(&h), "claude").unwrap_err().contains("removed"));
        assert!(check_launchable(&host(1), "connected", None, "claude").unwrap_err().contains("health-checked"));
        assert_eq!(check_launchable(&host(1), "connected", Some(&h), "opencode").unwrap_err(), "opencode is not installed on homelab");
        let mut no_login = h.clone();
        no_login.claude_logged_in = false;
        assert_eq!(check_launchable(&host(1), "connected", Some(&no_login), "claude").unwrap_err(), "claude is not logged in on homelab");
        // Only claude needs a login.
        assert!(check_launchable(&host(1), "connected", Some(&no_login), "qwen").is_ok());
        assert!(check_launchable(&host(1), "connected", Some(&h), "bogus").is_err());
    }

    #[test]
    fn host_resolution_order() {
        let locs = vec!["h1".to_string(), "h2".to_string()];
        // 1. explicit wins, even "local".
        assert_eq!(pick_host(Some(Some("h2")), Some("h1"), &locs, true).unwrap(), Some("h2".into()));
        assert_eq!(pick_host(Some(None), Some("h1"), &locs, true).unwrap(), None);
        // 2. the project's default machine, when it has a location there.
        assert_eq!(pick_host(None, Some("h1"), &locs, true).unwrap(), Some("h1".into()));
        // a default without a location is ignored -> 3. local checkout.
        assert_eq!(pick_host(None, Some("h9"), &locs, true).unwrap(), None);
        // 4. the only remote location.
        assert_eq!(pick_host(None, None, &["h2".to_string()], false).unwrap(), Some("h2".into()));
        assert!(pick_host(None, None, &locs, false).is_err());
        assert!(pick_host(None, None, &[], false).is_err());
    }

    #[test]
    fn run_dir_prefix_is_rewritten_in_argv_and_prompts() {
        let local = Path::new("/Users/me/.workbench/runs/r1");
        let remote = "/home/siam/.workbench/runs/r1";
        let argv = vec![
            "opencode".to_string(),
            "--settings=/Users/me/.workbench/runs/r1/s.json".to_string(),
            "Read and follow /Users/me/.workbench/runs/r1/skill.md now".to_string(),
            "/Users/me/.workbench/runs/r2/other".to_string(),
        ];
        let out: Vec<String> = argv.iter().map(|a| rewrite_run_dir(a, local, remote)).collect();
        assert_eq!(out[0], "opencode");
        assert_eq!(out[1], "--settings=/home/siam/.workbench/runs/r1/s.json");
        assert_eq!(out[2], "Read and follow /home/siam/.workbench/runs/r1/skill.md now");
        assert_eq!(out[3], argv[3]);
        assert_eq!(remote_run_dir("/home/siam/", "r1"), remote);
    }

    #[test]
    fn scan_output_parses_and_dedupes() {
        let out = "D\t/home/siam/code/app\trepo\tgit@github.com:Acme/App.git\n\
                   D\t/home/siam/code/docs\tproduct_docs\t\n\
                   D\t/home/siam/code/docs\trepo\thttps://github.com/acme/docs\n\
                   D\t/home/siam/code/plain\trepo\t\n\
                   noise\n";
        let hits = parse_scan_output(out);
        assert_eq!(hits.len(), 3);
        let app = hits.iter().find(|h| h.name == "app").unwrap();
        assert_eq!(app.github_repo.as_deref(), Some("Acme/App"));
        let docs = hits.iter().find(|h| h.name == "docs").unwrap();
        assert_eq!(docs.kind, "product_docs");
        assert_eq!(docs.github_repo.as_deref(), Some("acme/docs"));
        assert!(hits.iter().find(|h| h.name == "plain").unwrap().github_repo.is_none());
    }

    fn proj(id: &str, path: &str, gh: Option<&str>, kind: &str, created: &str) -> ProjectRecord {
        ProjectRecord {
            id: id.into(),
            name: id.into(),
            path: path.into(),
            kind: kind.into(),
            github_repo: gh.map(String::from),
            parent_product_id: None,
            repos_json: None,
            discovered_auto: 1,
            pinned: 0,
            created_at: created.into(),
            vibexp_team_id: None,
            vibexp_project_id: None,
            cleanup_config_json: None,
            default_host_id: None,
        }
    }

    #[test]
    fn scan_hits_match_by_repo_then_folder_and_kind() {
        let ps = vec![
            proj("late", "/Users/me/a-copy", Some("acme/app"), "repo", "2026-02-01"),
            proj("early", "/Users/me/app", Some("Acme/App.git"), "repo", "2026-01-01"),
            proj("plain", "/Users/me/plain", None, "repo", "2026-01-01"),
            proj("plain-docs", "/Users/me/plain", None, "product_docs", "2026-01-01"),
            proj("other-remote", "/Users/me/x", Some("acme/x"), "repo", "2026-01-01"),
        ];
        let hit = |name: &str, gh: Option<&str>, kind: &str| ScanHit { path: format!("/h/{name}"), kind: kind.into(), github_repo: gh.map(String::from), name: name.into() };
        assert_eq!(match_hit(&ps, &hit("whatever", Some("acme/app"), "repo")).unwrap().id, "early");
        assert_eq!(match_hit(&ps, &hit("plain", None, "repo")).unwrap().id, "plain");
        assert_eq!(match_hit(&ps, &hit("plain", None, "product_docs")).unwrap().id, "plain-docs");
        assert!(match_hit(&ps, &hit("plain", Some("acme/unknown"), "repo")).is_none());
        // A hit without a remote never matches a project that has one by folder name.
        assert!(match_hit(&ps, &hit("x", None, "repo")).is_none());
    }

    #[test]
    fn machines_parse_from_hc_json() {
        let raw = r#"{"machines":[{"host":"msiamn","id":"abc","name":"homelab","state":"connected","target":"siam@x"}]}"#;
        let m = parse_machines(raw);
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].id.as_str(), m[0].name.as_str(), m[0].state.as_str()), ("abc", "homelab", "connected"));
        assert!(parse_machines("garbage").is_empty());
    }

    #[test]
    fn run_view_reports_offline_machines() {
        assert_eq!(host_view(None), (None, None));
        set_view("hv-1", "box", "connected");
        assert_eq!(host_view(Some("hv-1")), (Some("box".into()), Some("connected".into())));
        set_view("hv-1", "box", "disconnected");
        assert_eq!(host_view(Some("hv-1")).1.as_deref(), Some("offline"));
    }

    #[tokio::test]
    async fn applying_a_scan_creates_matches_and_prunes() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        sqlx::query("INSERT INTO hosts (id, name, created_at) VALUES ('h1', 'homelab', 'now')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO projects (id, name, path, kind, github_repo, discovered_auto, pinned, created_at) VALUES ('p1', 'app', '/Users/me/app', 'repo', 'acme/app', 1, 0, '2026-01-01')")
            .execute(&pool)
            .await
            .unwrap();
        let h = host(1);
        let hits = parse_scan_output("D\t/home/siam/app\trepo\tgit@github.com:acme/app.git\nD\t/home/siam/solo\trepo\t\n");
        let s = apply_scan(&pool, &h, &hits, 1).await.unwrap();
        assert_eq!((s.found, s.matched, s.created, s.removed), (2, 1, 1, 0));
        let locs = project_locations(&pool, "p1").await.unwrap();
        assert_eq!(locs.len(), 1);
        assert_eq!(locs[0].path, "/home/siam/app");
        let remote_only: (String, String) = sqlx::query_as("SELECT path, name FROM projects WHERE path LIKE 'hc://%'").fetch_one(&pool).await.unwrap();
        assert_eq!(remote_only, ("hc://h1/home/siam/solo".to_string(), "solo".to_string()));
        // A second scan without `solo` removes its location and the now-orphan project.
        let hits = parse_scan_output("D\t/home/siam/app\trepo\tgit@github.com:acme/app.git\n");
        let s = apply_scan(&pool, &h, &hits, 1).await.unwrap();
        assert_eq!((s.matched, s.created, s.removed), (1, 0, 1));
        let n: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM projects WHERE path LIKE 'hc://%'").fetch_one(&pool).await.unwrap();
        assert_eq!(n.0, 0);
        let n: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM project_locations").fetch_one(&pool).await.unwrap();
        assert_eq!(n.0, 1);
    }
    #[tokio::test]
    async fn a_remote_only_project_folds_into_a_later_local_checkout() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        sqlx::query("INSERT INTO hosts (id, name, created_at) VALUES ('h1', 'homelab', 'now')").execute(&pool).await.unwrap();
        let h = host(1);
        let hits = parse_scan_output("D\t/home/siam/app\trepo\thttps://github.com/acme/app.git\n");
        let s = apply_scan(&pool, &h, &hits, 1).await.unwrap();
        assert_eq!(s.created, 1);
        let (ro,): (String,) = sqlx::query_as("SELECT id FROM projects WHERE path LIKE 'hc://%'").fetch_one(&pool).await.unwrap();
        sqlx::query("INSERT INTO runs (id, project_id, repo_path, title, prompt, engine, mode, permission_mode, status, created_at, host_id) VALUES ('r1', ?, '/home/siam/app', 't', 'p', 'claude', 'interactive', 'default', 'completed', 'now', 'h1')")
            .bind(&ro)
            .execute(&pool)
            .await
            .unwrap();
        // The hub later finds its own checkout of the same repo.
        sqlx::query("INSERT INTO projects (id, name, path, kind, github_repo, discovered_auto, pinned, created_at) VALUES ('p1', 'app', '/Users/me/app', 'repo', 'acme/app', 1, 0, '2027-01-01')")
            .execute(&pool)
            .await
            .unwrap();
        let s = apply_scan(&pool, &h, &hits, 1).await.unwrap();
        assert_eq!((s.matched, s.created, s.removed), (1, 0, 0));
        let locs = project_locations(&pool, "p1").await.unwrap();
        assert_eq!(locs.len(), 1);
        let n: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM projects WHERE path LIKE 'hc://%'").fetch_one(&pool).await.unwrap();
        assert_eq!(n.0, 0);
        let (pid,): (String,) = sqlx::query_as("SELECT project_id FROM runs WHERE id = 'r1'").fetch_one(&pool).await.unwrap();
        assert_eq!(pid, "p1");
    }
}
