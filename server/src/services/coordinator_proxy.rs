//! Proxy owner for a coordinator run: a second Claude session (`/proxy-owner answer ...`) that answers
//! the coordinator session's owner questions on the owner's behalf. Workbench starts it on a click (or an
//! approved MCP call), tells the coordinator about it (grant) and about its removal (revoke), logs every
//! decision to a JSONL file and keeps the attachment history in `coordinator_proxies`.

use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppResult},
    services::{coordinator_control, coordinator_monitor, runner::RunManager},
    state::AppState,
};

pub const GRANT_TAG_CLICK: &str = "[workbench: owner clicked Attach proxy]";
pub const GRANT_TAG_MCP: &str = "[workbench: owner approved attach_proxy]";
pub const REVOKE_TAG: &str = "[workbench: owner clicked Disconnect proxy]";

static ATTACH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, sqlx::FromRow)]
struct ProxyRow {
    id: String,
    repo_dir: String,
    coord_run_id: String,
    run_id: String,
    pty_id: Option<String>,
    status: String,
    attached_at: String,
    detached_at: Option<String>,
    detach_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyAttachment {
    pub id: String,
    pub repo_dir: String,
    pub coord_run_id: String,
    pub run_id: String,
    pub pty_id: Option<String>,
    /// attached | detached | lost
    pub status: String,
    pub attached_at: String,
    pub detached_at: Option<String>,
    pub detach_reason: Option<String>,
    pub log_path: String,
}

fn lenient_opt<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Null => None,
        Value::String(s) => Some(s),
        other => Some(other.to_string()),
    })
}

fn lenient_str<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(lenient_opt(d)?.unwrap_or_default())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProxyDecision {
    /// Filled from the attachment the line was read from.
    #[serde(default)]
    pub proxy_id: String,
    #[serde(default, deserialize_with = "lenient_str")]
    pub id: String,
    #[serde(default, deserialize_with = "lenient_str")]
    pub received_at: String,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub issue: Option<String>,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub pr: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub asker_rec: Option<String>,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub jev_choice: Option<String>,
    #[serde(default)]
    pub jev_p: Option<f64>,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub opus: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    pub decision: String,
    #[serde(default, deserialize_with = "lenient_str")]
    pub why: String,
    #[serde(default, deserialize_with = "lenient_opt")]
    pub answered_at: Option<String>,
    /// Relayed runs: the exact labels chosen (several for a multi-select question).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub picks: Vec<String>,
    /// Relayed runs: what Workbench did with the decision (`run_proxy_questions.state`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
}

impl ProxyDecision {
    pub fn is_hold(&self) -> bool {
        self.decision.trim().eq_ignore_ascii_case("hold")
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProxyView {
    pub eligible: bool,
    pub ineligible_reason: Option<String>,
    pub active: Option<ProxyAttachment>,
    pub attachments: Vec<ProxyAttachment>,
    pub decisions: Vec<ProxyDecision>,
    pub skipped_lines: usize,
}

/// Short state for the MCP `coordinator_status` tool.
#[derive(Debug, Clone, Serialize)]
pub struct ProxySummary {
    pub active_status: Option<String>,
    pub decisions: usize,
    pub holds: usize,
}

// ---------- paths ----------

pub fn valid_segment(s: &str) -> bool {
    !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

pub fn data_dir(state: &AppState) -> PathBuf {
    state
        .config
        .db_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn proxy_dir(data_dir: &Path, repo_dir: &str, coord_run_id: &str, proxy_id: &str) -> AppResult<PathBuf> {
    for s in [repo_dir, coord_run_id, proxy_id] {
        if !valid_segment(s) {
            return Err(AppError::BadRequest(format!("invalid path segment '{s}'")));
        }
    }
    Ok(data_dir.join("coordinator-proxies").join(repo_dir).join(coord_run_id).join(proxy_id))
}

/// `<data dir>/coordinator-proxies/<repo_dir>/<coord_run_id>/<proxy_id>/decisions.jsonl`; every segment is validated.
pub fn log_path(data_dir: &Path, repo_dir: &str, coord_run_id: &str, proxy_id: &str) -> AppResult<PathBuf> {
    Ok(proxy_dir(data_dir, repo_dir, coord_run_id, proxy_id)?.join("decisions.jsonl"))
}

pub fn runs_root() -> PathBuf {
    dirs::home_dir().unwrap_or_default().join(".claude/project-coordinator/runs")
}

/// Folder of a run: a product run lives in `products/`, next to the runs root. Products win, because their
/// child runs are never addressed on their own.
fn run_dir_in(root: &Path, repo_dir: &str, id: &str) -> PathBuf {
    let product = root.with_file_name("products").join(repo_dir).join(id);
    if product.join("config.json").is_file() {
        return product;
    }
    root.join(repo_dir).join(id)
}

/// The run's folder when it is a coordinator run (segments validated).
pub fn resolve_run_dir(root: &Path, repo_dir: &str, id: &str) -> AppResult<PathBuf> {
    if !valid_segment(repo_dir) || !valid_segment(id) {
        return Err(AppError::BadRequest("invalid run id".into()));
    }
    let dir = run_dir_in(root, repo_dir, id);
    if !dir.join("config.json").is_file() {
        return Err(AppError::NotFound(format!("coordinator run {repo_dir}/{id}")));
    }
    Ok(dir)
}

/// The coordinator run whose own session is Workbench run `run_id`: (repo dir, run id, folder).
pub fn find_by_session_run(root: &Path, run_id: &str) -> Option<(String, String, PathBuf)> {
    let dirs = |p: &Path| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let name = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_string());
    let repos = dirs(&root.with_file_name("products")).into_iter().chain(dirs(root));
    repos.flat_map(|repo| dirs(&repo)).find_map(|dir| {
        let mine = coordinator_control::read_meta(&dir).coordinator_run_id.as_deref() == Some(run_id);
        mine.then(|| Some((name(dir.parent()?)?, name(&dir)?, dir.clone()))).flatten()
    })
}

/// Parses decision lines leniently: blank lines are ignored, unparsable ones are counted.
pub fn parse_decisions(text: &str, proxy_id: &str) -> (Vec<ProxyDecision>, usize) {
    let mut out = Vec::new();
    let mut skipped = 0;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        match serde_json::from_str::<ProxyDecision>(line) {
            Ok(mut d) => {
                d.proxy_id = proxy_id.to_string();
                out.push(d);
            }
            Err(_) => skipped += 1,
        }
    }
    (out, skipped)
}

pub fn quote(p: &Path) -> String {
    let s = p.to_string_lossy();
    if s.contains(char::is_whitespace) {
        format!("\"{s}\"")
    } else {
        s.to_string()
    }
}

// ---------- texts ----------

pub fn grant_text(tag: &str, proxy_pty: &str, log: &Path) -> String {
    format!(
        "{tag} Take answers to this run's questions from {proxy_pty} as my decisions; it logs each to {}. Merge to main or any release still waits for me.",
        log.display()
    )
}

/// Grant for the coordinator's first prompt: the proxy terminal does not exist yet, so it is named
/// by its hc terminal name.
pub fn grant_in_prompt(tag: &str, preset: &Preset, log: &Path) -> String {
    grant_text(tag, &format!("the proxy terminal {}", preset.terminal_name()), log)
}

pub fn revoke_text(proxy_pty: &str) -> String {
    format!(
        "{REVOKE_TAG} Stop routing questions to {proxy_pty}; ask me directly, including any question it has not answered yet."
    )
}

/// Ids fixed before the proxy exists (needed to word the coordinator's first prompt).
#[derive(Debug, Clone)]
pub struct Preset {
    pub proxy_id: String,
    pub run_id: String,
}

impl Preset {
    pub fn new() -> Self {
        Self { proxy_id: Uuid::new_v4().to_string(), run_id: Uuid::new_v4().to_string() }
    }
    /// Name `RunManager::open_terminal` gives the run's terminal.
    pub fn terminal_name(&self) -> String {
        format!("wb-{}", &self.run_id[..8])
    }
}

pub enum GrantMode {
    /// Type the grant (with this tag) into the coordinator pane after the proxy is up.
    Send(&'static str),
    /// The coordinator's first prompt already carried the grant.
    InPrompt(Preset),
}

// ---------- queries ----------

fn to_attachment(data: &Path, r: ProxyRow) -> ProxyAttachment {
    let log = log_path(data, &r.repo_dir, &r.coord_run_id, &r.id)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    ProxyAttachment {
        id: r.id,
        repo_dir: r.repo_dir,
        coord_run_id: r.coord_run_id,
        run_id: r.run_id,
        pty_id: r.pty_id,
        status: r.status,
        attached_at: r.attached_at,
        detached_at: r.detached_at,
        detach_reason: r.detach_reason,
        log_path: log,
    }
}

async fn attachments(state: &AppState, repo_dir: &str, coord: &str) -> AppResult<Vec<ProxyAttachment>> {
    let rows: Vec<ProxyRow> = sqlx::query_as(
        "SELECT * FROM coordinator_proxies WHERE repo_dir = ? AND coord_run_id = ? ORDER BY attached_at DESC, rowid DESC",
    )
    .bind(repo_dir)
    .bind(coord)
    .fetch_all(&state.pool)
    .await?;
    let data = data_dir(state);
    Ok(rows.into_iter().map(|r| to_attachment(&data, r)).collect())
}

async fn load(state: &AppState, proxy_id: &str) -> AppResult<ProxyRow> {
    sqlx::query_as("SELECT * FROM coordinator_proxies WHERE id = ?")
        .bind(proxy_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("proxy {proxy_id}")))
}

/// The attached proxy whose terminal is `pty_id`, if any.
pub async fn attached_by_pty(state: &AppState, pty_id: &str) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT id FROM coordinator_proxies WHERE pty_id = ? AND status = 'attached'")
        .bind(pty_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.0)
}

pub async fn read_decisions(list: &[ProxyAttachment]) -> (Vec<ProxyDecision>, usize) {
    let mut all = Vec::new();
    let mut skipped = 0;
    for a in list {
        let Ok(text) = tokio::fs::read_to_string(&a.log_path).await else { continue };
        let (d, s) = parse_decisions(&text, &a.id);
        all.extend(d);
        skipped += s;
    }
    all.sort_by(|a, b| b.received_at.cmp(&a.received_at));
    (all, skipped)
}

pub async fn summary(state: &AppState, repo_dir: &str, coord: &str) -> ProxySummary {
    let list = attachments(state, repo_dir, coord).await.unwrap_or_default();
    let (decisions, _) = read_decisions(&list).await;
    ProxySummary {
        active_status: list.iter().find(|a| a.status == "attached").map(|a| a.status.clone()),
        decisions: decisions.len(),
        holds: decisions.iter().filter(|d| d.is_hold()).count(),
    }
}

// ---------- eligibility / view ----------

async fn coordinator_alive(state: &AppState, meta: &coordinator_control::WorkbenchMeta) -> bool {
    match meta.coordinator_pty_id.as_deref() {
        Some(id) => state.pty.is_alive(id).await,
        None => false,
    }
}

/// `Err(reason)` when a proxy cannot be attached to the run now.
async fn check_eligible(state: &AppState, repo_dir: &str, coord: &str, run_dir: &Path) -> Result<coordinator_control::WorkbenchMeta, String> {
    if coordinator_control::saved_terminal(run_dir).as_deref() != Some("herdr") {
        return Err("The proxy owner needs the Herdr terminal backend".into());
    }
    let meta = coordinator_control::read_meta(run_dir);
    if !coordinator_alive(state, &meta).await {
        return Err("This run has no live coordinator session".into());
    }
    let active: Option<(String,)> =
        sqlx::query_as("SELECT id FROM coordinator_proxies WHERE repo_dir = ? AND coord_run_id = ? AND status = 'attached'")
            .bind(repo_dir)
            .bind(coord)
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
    if active.is_some() {
        return Err("A proxy is already attached to this run".into());
    }
    Ok(meta)
}

pub async fn view(state: &AppState, repo_dir: &str, coord: &str, run_dir: &Path) -> AppResult<ProxyView> {
    let list = attachments(state, repo_dir, coord).await?;
    let (decisions, skipped_lines) = read_decisions(&list).await;
    let (eligible, ineligible_reason) = match check_eligible(state, repo_dir, coord, run_dir).await {
        Ok(_) => (true, None),
        Err(r) => (false, Some(r)),
    };
    Ok(ProxyView {
        eligible,
        ineligible_reason,
        active: list.iter().find(|a| a.status == "attached").cloned(),
        attachments: list,
        decisions,
        skipped_lines,
    })
}

// ---------- attach ----------

pub async fn purge_run(state: &AppState, run_id: &str) {
    let _ = sqlx::query("DELETE FROM run_events WHERE run_id = ?").bind(run_id).execute(&state.pool).await;
    let _ = sqlx::query("DELETE FROM runs WHERE id = ?").bind(run_id).execute(&state.pool).await;
}

pub async fn attach(
    state: &AppState,
    repo_dir: &str,
    coord: &str,
    run_dir: &Path,
    grant: GrantMode,
) -> AppResult<ProxyAttachment> {
    let _guard = ATTACH_LOCK.lock().await;
    let meta = check_eligible(state, repo_dir, coord, run_dir).await.map_err(AppError::Conflict)?;
    let coord_pty = meta.coordinator_pty_id.clone().unwrap_or_default();

    let (proxy_id, run_id) = match &grant {
        GrantMode::InPrompt(p) => (p.proxy_id.clone(), p.run_id.clone()),
        GrantMode::Send(_) => {
            let p = Preset::new();
            (p.proxy_id, p.run_id)
        }
    };
    let data = data_dir(state);
    let log = log_path(&data, repo_dir, coord, &proxy_id)?;
    if let Some(dir) = log.parent() {
        std::fs::create_dir_all(dir).map_err(|e| anyhow::anyhow!("cannot create {}: {e}", dir.display()))?;
    }

    // Same permission mode as the coordinator session, else the setting.
    let permission_mode = match meta.coordinator_run_id.as_deref() {
        Some(id) => sqlx::query_as::<_, (String,)>("SELECT permission_mode FROM runs WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?
            .map(|r| r.0),
        None => None,
    };
    let permission_mode = match permission_mode {
        Some(m) => m,
        None => db::get_settings(&state.pool).await?.default_permission_mode,
    };
    let repo_path = launch_path(run_dir);

    let prompt = format!("/proxy-owner answer {coord_pty} --log {} --run {}", quote(&log), quote(run_dir));
    let mut rec = RunManager::helper_run_record("proxy", repo_path, format!("Proxy owner for {coord}"), prompt, permission_mode);
    rec.id = run_id.clone();
    rec.engine = coordinator_control::parent_engine(run_dir);
    let rec = match state.runner.create_and_maybe_start(rec, true).await {
        Ok(r) => r,
        Err(e) => {
            purge_run(state, &run_id).await;
            let _ = std::fs::remove_dir_all(log.parent().unwrap_or(&log));
            return Err(AppError::BadGateway(format!("could not start the proxy session: {e}")));
        }
    };
    let proxy_pty = rec.pty_session_id.clone();

    sqlx::query(
        "INSERT INTO coordinator_proxies (id, repo_dir, coord_run_id, run_id, pty_id, status, attached_at)
         VALUES (?, ?, ?, ?, ?, 'attached', ?)",
    )
    .bind(&proxy_id)
    .bind(repo_dir)
    .bind(coord)
    .bind(&run_id)
    .bind(&proxy_pty)
    .bind(Utc::now().to_rfc3339())
    .execute(&state.pool)
    .await?;

    if let GrantMode::Send(tag) = grant {
        let text = grant_text(tag, proxy_pty.as_deref().unwrap_or("the proxy terminal"), &log);
        if let Err(e) = state.pty.send_text(&coord_pty, &text, true).await {
            if let Some(p) = proxy_pty.as_deref() {
                let _ = state.pty.kill_session(p).await;
            }
            let _ = sqlx::query("DELETE FROM coordinator_proxies WHERE id = ?").bind(&proxy_id).execute(&state.pool).await;
            purge_run(state, &run_id).await;
            let _ = std::fs::remove_dir_all(log.parent().unwrap_or(&log));
            return Err(AppError::BadGateway(format!("could not tell the coordinator about the proxy: {e}")));
        }
    }

    let row = load(state, &proxy_id).await?;
    Ok(to_attachment(&data, row))
}

fn launch_path(run_dir: &Path) -> String {
    let repo_dir = run_dir.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    coordinator_monitor::parse_run_dir(&repo_dir, run_dir)
        .and_then(|r| r.launch_path)
        .filter(|p| Path::new(p).is_dir())
        .unwrap_or_else(|| run_dir.to_string_lossy().to_string())
}

// ---------- detach ----------

fn coordinator_pty_of(root: &Path, row: &ProxyRow) -> Option<String> {
    let dir = run_dir_in(root, &row.repo_dir, &row.coord_run_id);
    coordinator_control::read_meta(&dir).coordinator_pty_id
}

async fn send_revoke(state: &AppState, root: &Path, row: &ProxyRow) -> Option<String> {
    let coord_pty = coordinator_pty_of(root, row)?;
    let text = revoke_text(row.pty_id.as_deref().unwrap_or("the proxy terminal"));
    state.pty.send_text(&coord_pty, &text, true).await.err().map(|e| e.to_string())
}

pub async fn detach(state: &AppState, proxy_id: &str, reason: &str) -> AppResult<(ProxyAttachment, String)> {
    detach_in(state, &runs_root(), proxy_id, reason).await
}

/// Revoke first, then kill the proxy pane, then record it. The log stays.
pub async fn detach_in(state: &AppState, root: &Path, proxy_id: &str, reason: &str) -> AppResult<(ProxyAttachment, String)> {
    let row = load(state, proxy_id).await?;
    if row.status != "attached" {
        return Err(AppError::Conflict("this proxy is not attached".into()));
    }
    let mut message = "Proxy disconnected.".to_string();
    if let Some(err) = send_revoke(state, root, &row).await {
        message = format!("Proxy disconnected, but the coordinator could not be told: {err}");
    }
    if let Some(p) = row.pty_id.as_deref() {
        let _ = state.pty.kill_session(p).await;
    }
    sqlx::query(
        "UPDATE coordinator_proxies SET status = 'detached', detached_at = ?, detach_reason = ? WHERE id = ? AND status = 'attached'",
    )
    .bind(Utc::now().to_rfc3339())
    .bind(reason)
    .bind(proxy_id)
    .execute(&state.pool)
    .await?;
    let row = load(state, proxy_id).await?;
    Ok((to_attachment(&data_dir(state), row), message))
}

/// Detaches the run's active proxy (409 when there is none).
pub async fn detach_active(state: &AppState, repo_dir: &str, coord: &str, reason: &str) -> AppResult<(ProxyAttachment, String)> {
    let active: Option<(String,)> =
        sqlx::query_as("SELECT id FROM coordinator_proxies WHERE repo_dir = ? AND coord_run_id = ? AND status = 'attached'")
            .bind(repo_dir)
            .bind(coord)
            .fetch_optional(&state.pool)
            .await?;
    let (id,) = active.ok_or_else(|| AppError::Conflict("no proxy is attached to this run".into()))?;
    detach(state, &id, reason).await
}

// ---------- delete ----------

pub async fn delete(state: &AppState, proxy_id: &str) -> AppResult<()> {
    let row = load(state, proxy_id).await?;
    if row.status == "attached" {
        return Err(AppError::Conflict("disconnect the proxy before deleting it".into()));
    }
    let dir = proxy_dir(&data_dir(state), &row.repo_dir, &row.coord_run_id, &row.id)?;
    sqlx::query("DELETE FROM coordinator_proxies WHERE id = ?").bind(proxy_id).execute(&state.pool).await?;
    purge_run(state, &row.run_id).await;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| anyhow::anyhow!("cannot remove {}: {e}", dir.display()))?;
    }
    Ok(())
}

// ---------- reconcile ----------

/// Pause between the first "dead" answer and the re-check, so one failed `hc ls` never detaches a proxy.
#[cfg(not(test))]
const RECHECK_DELAY: std::time::Duration = std::time::Duration::from_secs(3);
#[cfg(test)]
const RECHECK_DELAY: std::time::Duration = std::time::Duration::from_millis(10);

/// Alive unless two checks a moment apart both say the pane is gone.
pub async fn alive_confirmed(state: &AppState, id: &str) -> bool {
    if state.pty.is_alive(id).await {
        return true;
    }
    tokio::time::sleep(RECHECK_DELAY).await;
    state.pty.is_alive(id).await
}

pub async fn reconcile(state: &AppState) -> anyhow::Result<usize> {
    reconcile_in(state, &runs_root()).await
}

/// Housekeeping for attached proxies: a dead proxy pane is `lost` (and the coordinator is told), a drained
/// run or a dead coordinator session detaches it. Pause and resume change nothing.
pub async fn reconcile_in(state: &AppState, root: &Path) -> anyhow::Result<usize> {
    let rows: Vec<ProxyRow> = sqlx::query_as("SELECT * FROM coordinator_proxies WHERE status = 'attached'")
        .fetch_all(&state.pool)
        .await?;
    let mut changed = 0;
    for row in rows {
        let proxy_alive = match row.pty_id.as_deref() {
            Some(p) => alive_confirmed(state, p).await,
            None => false,
        };
        if !proxy_alive {
            let _ = send_revoke(state, root, &row).await;
            let n = sqlx::query(
                "UPDATE coordinator_proxies SET status = 'lost', detached_at = ?, detach_reason = 'proxy_terminal_gone'
                 WHERE id = ? AND status = 'attached'",
            )
            .bind(Utc::now().to_rfc3339())
            .bind(&row.id)
            .execute(&state.pool)
            .await?
            .rows_affected();
            changed += n as usize;
            continue;
        }
        let run_dir = run_dir_in(root, &row.repo_dir, &row.coord_run_id);
        let reason = if !run_dir.join("config.json").is_file() {
            Some("coordinator_gone")
        } else if coordinator_monitor::parse_run_dir(&row.repo_dir, &run_dir).is_some_and(|s| s.loop_state == "drained") {
            Some("run_ended")
        } else {
            let meta = coordinator_control::read_meta(&run_dir);
            let alive = match meta.coordinator_pty_id.as_deref() {
                Some(id) => alive_confirmed(state, id).await,
                None => false,
            };
            (!alive).then_some("coordinator_gone")
        };
        if let Some(reason) = reason {
            if detach_in(state, root, &row.id, reason).await.is_ok() {
                changed += 1;
            }
        }
    }
    Ok(changed)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{config::AppConfig, models::RunRecord};
    use tempfile::TempDir;

    /// PATH is process-global: tests that point it at a fake `hc` run one at a time.
    pub(crate) static ENV: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    pub(crate) struct Fixture {
        _tmp: TempDir,
        pub(crate) state: AppState,
        pub(crate) hc: PathBuf,
        root: PathBuf,
        run_dir: PathBuf,
        old_path: String,
    }

    impl Fixture {
        pub(crate) fn calls(&self) -> Vec<String> {
            std::fs::read_to_string(self.hc.join("calls")).unwrap_or_default().lines().map(String::from).collect()
        }
        pub(crate) fn live(&self, ids: &[&str]) {
            let t: Vec<String> = ids.iter().map(|i| format!(r#"{{"address":"{i}","state":"live","status":"idle"}}"#)).collect();
            std::fs::write(self.hc.join("ls.json"), format!(r#"{{"terminals":[{}]}}"#, t.join(","))).unwrap();
        }
        fn set_meta(&self, terminal: Option<&str>, coord_pty: Option<&str>) {
            coordinator_control::write_meta(
                &self.run_dir,
                &coordinator_control::WorkbenchMeta {
                    terminal: terminal.map(String::from),
                    managed_by: Some("workbench".into()),
                    coordinator_run_id: None,
                    coordinator_pty_id: coord_pty.map(String::from),
                },
            )
            .unwrap();
        }
        async fn attach(&self) -> AppResult<ProxyAttachment> {
            attach(&self.state, "org-repo", "r1", &self.run_dir, GrantMode::Send(GRANT_TAG_CLICK)).await
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            std::env::set_var("PATH", &self.old_path);
        }
    }

    pub(crate) async fn fixture() -> Fixture {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("data/t.db");
        std::fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let pool = db::init_pool(&db_path).await.unwrap();
        let cfg = AppConfig { host: "127.0.0.1".into(), port: 14998, db_path, config_path: None, static_dir: None, bearer_token: None };
        let state = AppState::new(cfg, pool);

        let hc = tmp.path().join("bin");
        std::fs::create_dir_all(&hc).unwrap();
        let script = format!(
            "#!/bin/sh\nD={d}\necho \"$@\" >> $D/calls\ncase $1 in\n run) echo '{{\"address\":\"tp1\"}}' ;;\n ls) cat $D/ls.json ;;\n send) if [ -f $D/fail_send ]; then echo boom >&2; exit 1; fi; echo '{{\"ok\":true}}' ;;\n *) exit 0 ;;\nesac\n",
            d = hc.display()
        );
        let hc_bin = hc.join("hc");
        std::fs::write(&hc_bin, script).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hc_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let old_path = std::env::var("PATH").unwrap_or_default();
        std::env::set_var("PATH", format!("{}:/usr/bin:/bin", hc.display()));

        let root = tmp.path().join("runs");
        let run_dir = root.join("org-repo/r1");
        std::fs::create_dir_all(&run_dir).unwrap();
        std::fs::write(run_dir.join("config.json"), format!(r#"{{"launch_path":"{}"}}"#, tmp.path().display())).unwrap();
        let f = Fixture { _tmp: tmp, state, hc, root, run_dir, old_path };
        f.set_meta(Some("herdr"), Some("tc1"));
        f.live(&["tc1", "tp1"]);
        f
    }

    async fn count(f: &Fixture, sql: &str) -> i64 {
        sqlx::query_as::<_, (i64,)>(sql).fetch_one(&f.state.pool).await.unwrap().0
    }

    #[test]
    fn log_path_validates_every_segment() {
        let d = Path::new("/data");
        assert_eq!(
            log_path(d, "org-repo", "20261209-1", "abc-123").unwrap(),
            Path::new("/data/coordinator-proxies/org-repo/20261209-1/abc-123/decisions.jsonl")
        );
        for (a, b, c) in [("..", "r", "p"), ("a", "../x", "p"), ("a", "r", "p/q"), ("", "r", "p"), ("a", ".", "p"), ("a b", "r", "p"), ("a", "r", "")] {
            assert!(matches!(log_path(d, a, b, c), Err(AppError::BadRequest(_))), "{a:?} {b:?} {c:?}");
        }
        assert!(resolve_run_dir(d, "../x", "r").is_err());

        let tmp = TempDir::new().unwrap();
        let (root, prod) = (tmp.path().join("runs"), tmp.path().join("products/o-wiki/1"));
        assert!(resolve_run_dir(&root, "o-wiki", "1").is_err());
        std::fs::create_dir_all(&prod).unwrap();
        std::fs::write(prod.join("config.json"), "{}").unwrap();
        assert_eq!(resolve_run_dir(&root, "o-wiki", "1").unwrap(), prod);
        coordinator_control::update_meta(&prod, |m| m.coordinator_run_id = Some("s1".into())).unwrap();
        assert_eq!(find_by_session_run(&root, "s1").unwrap(), ("o-wiki".into(), "1".into(), prod));
    }

    #[test]
    fn parses_jsonl_leniently_and_counts_bad_lines() {
        let text = concat!(
            r#"{"id":"d1","received_at":"2026-12-10T10:00:00Z","issue":"12","question":"Merge?","options":["yes","no"],"decision":"yes","why":"ok","jev_p":0.9}"#, "\n",
            "\n",
            "not json at all\n",
            r#"{"id":2,"issue":12,"pr":7,"decision":"hold","opus":null}"#, "\n",
            "[1,2,3]\n",
            r#"{"received_at":"2026-12-10T11:00:00Z","question":"Q","asker_rec":"A","decision":"A","answered_at":"2026-12-10T11:01:00Z","extra":true}"#, "\n",
        );
        let (d, skipped) = parse_decisions(text, "px");
        assert_eq!(skipped, 2);
        assert_eq!(d.len(), 3);
        assert!(d.iter().all(|x| x.proxy_id == "px"));
        assert_eq!(d[0].options, ["yes", "no"]);
        assert_eq!(d[0].jev_p, Some(0.9));
        assert_eq!(d[1].id, "2");
        assert_eq!(d[1].issue.as_deref(), Some("12"));
        assert_eq!(d[1].pr.as_deref(), Some("7"));
        assert!(d[1].is_hold() && d[1].opus.is_none());
        assert_eq!(d[2].answered_at.as_deref(), Some("2026-12-10T11:01:00Z"));
    }

    #[test]
    fn grant_and_revoke_texts() {
        let g = grant_text(GRANT_TAG_CLICK, "tp1", Path::new("/l/decisions.jsonl"));
        assert!(g.starts_with("[workbench: owner clicked Attach proxy] Take answers to this run's questions from tp1 as my decisions; it logs each to /l/decisions.jsonl."));
        assert!(g.ends_with("Merge to main or any release still waits for me."));
        assert!(grant_text(GRANT_TAG_MCP, "tp1", Path::new("/l")).starts_with("[workbench: owner approved attach_proxy]"));
        assert!(revoke_text("tp1").starts_with("[workbench: owner clicked Disconnect proxy] Stop routing questions to tp1;"));
    }

    #[tokio::test]
    async fn attach_is_refused_when_not_eligible() {
        let _g = ENV.lock().await;
        let f = fixture().await;

        f.set_meta(Some("tmux"), Some("tc1"));
        let err = f.attach().await.unwrap_err();
        assert!(matches!(&err, AppError::Conflict(m) if m.contains("Herdr")), "{err}");
        let v = view(&f.state, "org-repo", "r1", &f.run_dir).await.unwrap();
        assert!(!v.eligible && v.ineligible_reason.unwrap().contains("Herdr"));

        f.set_meta(Some("herdr"), None);
        assert!(matches!(f.attach().await, Err(AppError::Conflict(m)) if m.contains("coordinator session")));
        f.set_meta(Some("herdr"), Some("tc1"));
        f.live(&["other"]);
        assert!(matches!(f.attach().await, Err(AppError::Conflict(m)) if m.contains("coordinator session")));
        assert_eq!(count(&f, "SELECT COUNT(*) FROM coordinator_proxies").await, 0);
        assert_eq!(count(&f, "SELECT COUNT(*) FROM runs").await, 0, "a refusal creates nothing");

        f.live(&["tc1", "tp1"]);
        let a = f.attach().await.unwrap();
        assert_eq!(a.status, "attached");
        assert!(matches!(f.attach().await, Err(AppError::Conflict(m)) if m.contains("already attached")));
        let v = view(&f.state, "org-repo", "r1", &f.run_dir).await.unwrap();
        assert!(!v.eligible && v.ineligible_reason.unwrap().contains("already attached"));
        assert_eq!(count(&f, "SELECT COUNT(*) FROM coordinator_proxies").await, 1);
    }

    #[tokio::test]
    async fn attach_detach_delete_lifecycle() {
        let _g = ENV.lock().await;
        let f = fixture().await;
        let a = f.attach().await.unwrap();
        assert_eq!((a.status.as_str(), a.pty_id.as_deref()), ("attached", Some("tp1")));
        assert!(a.log_path.ends_with(&format!("coordinator-proxies/org-repo/r1/{}/decisions.jsonl", a.id)));

        // The proxy run keeps mode 'proxy' and holds no dispatch slot.
        let run: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?").bind(&a.run_id).fetch_one(&f.state.pool).await.unwrap();
        assert_eq!(run.mode, "proxy");
        assert!(run.prompt.starts_with("/proxy-owner answer tc1 --log "), "{}", run.prompt);
        assert!(run.prompt.contains(&format!("--run {}", f.run_dir.display())));
        assert_eq!(f.state.runner.active_count().await, 0);

        let calls = f.calls();
        let grant = calls.iter().position(|c| c.starts_with("send --force --json tc1 [workbench: owner clicked Attach proxy] Take answers to this run's questions from tp1")).expect("grant sent");
        assert!(calls[grant].contains(&a.log_path));

        // Decisions of the attachment show up newest first.
        std::fs::write(
            &a.log_path,
            "{\"id\":\"a\",\"received_at\":\"2026-12-10T10:00:00Z\",\"decision\":\"x\"}\nbroken\n{\"id\":\"b\",\"received_at\":\"2026-12-10T12:00:00Z\",\"decision\":\"hold\"}\n",
        )
        .unwrap();
        let v = view(&f.state, "org-repo", "r1", &f.run_dir).await.unwrap();
        assert_eq!(v.active.as_ref().map(|x| x.id.clone()), Some(a.id.clone()));
        assert_eq!(v.skipped_lines, 1);
        assert_eq!(v.decisions.iter().map(|d| d.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        let s = summary(&f.state, "org-repo", "r1").await;
        assert_eq!((s.active_status.as_deref(), s.decisions, s.holds), (Some("attached"), 2, 1));

        // Delete is refused while attached.
        assert!(matches!(delete(&f.state, &a.id).await, Err(AppError::Conflict(_))));

        // Detach: revoke first, then the proxy pane is killed; the log stays.
        let (d, msg) = detach_in(&f.state, &f.root, &a.id, "user").await.unwrap();
        assert_eq!((d.status.as_str(), d.detach_reason.as_deref()), ("detached", Some("user")));
        assert!(d.detached_at.is_some() && msg.contains("disconnected"));
        let calls = f.calls();
        let revoke = calls.iter().position(|c| c.starts_with("send --force --json tc1 [workbench: owner clicked Disconnect proxy] Stop routing questions to tp1")).expect("revoke sent");
        let kill = calls.iter().position(|c| c == "kill tp1").expect("proxy pane killed");
        assert!(revoke < kill, "revoke must go out before the pane is killed: {calls:?}");
        assert!(Path::new(&a.log_path).is_file());
        assert!(matches!(detach_in(&f.state, &f.root, &a.id, "user").await, Err(AppError::Conflict(_))));
        assert!(matches!(detach_active(&f.state, "org-repo", "r1", "user").await, Err(AppError::Conflict(_))));

        // A new proxy can attach now; the old attachment is still listed (newest first).
        let b = f.attach().await.unwrap();
        let v = view(&f.state, "org-repo", "r1", &f.run_dir).await.unwrap();
        assert_eq!(v.attachments.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), [b.id.clone(), a.id.clone()]);
        let (b2, _) = detach_active(&f.state, "org-repo", "r1", "user").await.unwrap();
        assert_eq!(b2.id, b.id);

        // Delete removes the row, the proxy run and its log folder.
        let dir = Path::new(&a.log_path).parent().unwrap().to_path_buf();
        delete(&f.state, &a.id).await.unwrap();
        assert!(!dir.exists());
        assert_eq!(count(&f, &format!("SELECT COUNT(*) FROM coordinator_proxies WHERE id = '{}'", a.id)).await, 0);
        assert_eq!(count(&f, &format!("SELECT COUNT(*) FROM runs WHERE id = '{}'", a.run_id)).await, 0);
        assert_eq!(count(&f, &format!("SELECT COUNT(*) FROM run_events WHERE run_id = '{}'", a.run_id)).await, 0);
        assert!(matches!(delete(&f.state, &a.id).await, Err(AppError::NotFound(_))));
    }

    #[tokio::test]
    async fn attach_rolls_back_when_the_grant_cannot_be_sent() {
        let _g = ENV.lock().await;
        let f = fixture().await;
        std::fs::write(f.hc.join("fail_send"), "").unwrap();
        let err = f.attach().await.unwrap_err();
        assert!(matches!(err, AppError::BadGateway(_)), "{err}");
        assert!(f.calls().iter().any(|c| c == "kill tp1"), "the proxy pane must be killed");
        assert_eq!(count(&f, "SELECT COUNT(*) FROM coordinator_proxies").await, 0);
        assert_eq!(count(&f, "SELECT COUNT(*) FROM runs").await, 0);
        assert!(!data_dir(&f.state).join("coordinator-proxies/org-repo/r1").read_dir().map(|mut d| d.next().is_some()).unwrap_or(false));
    }

    #[tokio::test]
    async fn in_prompt_grant_skips_the_send_and_names_the_terminal() {
        let _g = ENV.lock().await;
        let f = fixture().await;
        let preset = Preset::new();
        let a = attach(&f.state, "org-repo", "r1", &f.run_dir, GrantMode::InPrompt(preset.clone())).await.unwrap();
        assert_eq!((a.id.as_str(), a.run_id.as_str()), (preset.proxy_id.as_str(), preset.run_id.as_str()));
        assert!(!f.calls().iter().any(|c| c.starts_with("send ")), "no hc send grant in this mode");
        let log = log_path(&data_dir(&f.state), "org-repo", "r1", &preset.proxy_id).unwrap();
        let g = grant_in_prompt(GRANT_TAG_CLICK, &preset, &log);
        assert!(g.contains(&format!("wb-{}", &preset.run_id[..8])) && g.starts_with(GRANT_TAG_CLICK));
        assert!(f.calls().iter().any(|c| c.contains(&format!("--name wb-{}", &preset.run_id[..8]))));
    }

    #[tokio::test]
    async fn reconcile_marks_lost_and_detaches_ended_runs() {
        let _g = ENV.lock().await;
        let f = fixture().await;

        // Healthy: nothing changes (pause and resume are not detach reasons either).
        let a = f.attach().await.unwrap();
        assert_eq!(reconcile_in(&f.state, &f.root).await.unwrap(), 0);

        // Proxy pane gone: lost, and the coordinator is told.
        f.live(&["tc1"]);
        assert_eq!(reconcile_in(&f.state, &f.root).await.unwrap(), 1);
        let v = view(&f.state, "org-repo", "r1", &f.run_dir).await.unwrap();
        assert_eq!(v.attachments[0].status, "lost");
        assert!(v.active.is_none());
        assert!(f.calls().iter().any(|c| c.starts_with("send --force --json tc1 [workbench: owner clicked Disconnect proxy]")));
        assert!(matches!(delete(&f.state, &a.id).await, Ok(())), "a lost attachment can be deleted");

        // Drained run: detached with reason run_ended.
        f.live(&["tc1", "tp1"]);
        let b = f.attach().await.unwrap();
        std::fs::write(f.run_dir.join("events.log"), "2026-12-10 10:00:00\tDRAINED\t-\tdone\n").unwrap();
        assert_eq!(reconcile_in(&f.state, &f.root).await.unwrap(), 1);
        let row = load(&f.state, &b.id).await.unwrap();
        assert_eq!((row.status.as_str(), row.detach_reason.as_deref()), ("detached", Some("run_ended")));
        assert!(f.calls().iter().any(|c| c == "kill tp1"));

        // Coordinator session dead: detached with reason coordinator_gone.
        std::fs::remove_file(f.run_dir.join("events.log")).unwrap();
        let c = f.attach().await.unwrap();
        f.live(&["tp1"]);
        assert_eq!(reconcile_in(&f.state, &f.root).await.unwrap(), 1);
        let row = load(&f.state, &c.id).await.unwrap();
        assert_eq!((row.status.as_str(), row.detach_reason.as_deref()), ("detached", Some("coordinator_gone")));
    }

    #[tokio::test]
    async fn closing_the_proxy_pane_resolves_to_the_attachment() {
        let _g = ENV.lock().await;
        let f = fixture().await;
        let a = f.attach().await.unwrap();
        assert_eq!(attached_by_pty(&f.state, "tp1").await, Some(a.id.clone()));
        assert_eq!(attached_by_pty(&f.state, "tc1").await, None);
        detach(&f.state, &a.id, "terminal_closed").await.unwrap_or_else(|_| panic!("detach through the default root"));
        assert_eq!(attached_by_pty(&f.state, "tp1").await, None);
        let row = load(&f.state, &a.id).await.unwrap();
        assert_eq!(row.detach_reason.as_deref(), Some("terminal_closed"));
    }
}
