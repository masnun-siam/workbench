//! Proxy owner for an ordinary run: a background Claude session (`/proxy-owner relay <dir>`) that
//! answers the run's question cards and permission prompts on the owner's behalf. Workbench relays:
//! it hands each open question to the proxy as a file, reads the decision from the proxy's JSONL log
//! and answers the run the way a click does. The run's own agent is never told.
//! Coordinator sessions use `coordinator_proxy` instead; `view`, `attach` and `detach` route there.

use std::{collections::HashSet, path::PathBuf};

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{PendingQuestion, RunRecord},
    services::{
        adapters::profiles::base_engine,
        coordinator_proxy::{self as coord, ProxyAttachment, ProxyDecision, ProxyView},
        runner::RunManager,
    },
    state::AppState,
};

/// Without a decision by then, the question goes back to the owner.
const DECISION_TIMEOUT_SECS: i64 = 600;
/// An answered card still open after this did not take the answer.
const STUCK_SECS: i64 = 30;
const CONTEXT_EVENTS: i64 = 40;
const CONTEXT_CHARS: usize = 2000;

static ATTACH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, sqlx::FromRow)]
struct ProxyRow {
    id: String,
    target_run_id: String,
    run_id: String,
    pty_id: Option<String>,
    status: String,
    attached_at: String,
    detached_at: Option<String>,
    detach_reason: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct QuestionRow {
    id: String,
    proxy_id: String,
    question_key: String,
    question: String,
    options_json: String,
    state: String,
    reason: Option<String>,
    asked_at: String,
    sent_at: Option<String>,
    closed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuestionState {
    pub id: String,
    pub state: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunProxyView {
    /// run | coordinator
    pub kind: &'static str,
    #[serde(flatten)]
    pub view: ProxyView,
    /// What happened to the question the run shows now (ordinary runs only).
    pub question: Option<QuestionState>,
}

fn dir_of(state: &AppState, target: &str, proxy_id: &str) -> AppResult<PathBuf> {
    if !coord::valid_segment(target) || !coord::valid_segment(proxy_id) {
        return Err(AppError::BadRequest("invalid run id".into()));
    }
    Ok(coord::data_dir(state).join("run-proxies").join(target).join(proxy_id))
}

fn to_attachment(state: &AppState, r: ProxyRow) -> ProxyAttachment {
    let log = dir_of(state, &r.target_run_id, &r.id).map(|d| d.join("decisions.jsonl")).unwrap_or_default();
    ProxyAttachment {
        id: r.id,
        repo_dir: String::new(),
        coord_run_id: r.target_run_id,
        run_id: r.run_id,
        pty_id: r.pty_id,
        status: r.status,
        attached_at: r.attached_at,
        detached_at: r.detached_at,
        detach_reason: r.detach_reason,
        log_path: log.to_string_lossy().to_string(),
    }
}

async fn load_run(state: &AppState, id: &str) -> AppResult<RunRecord> {
    sqlx::query_as("SELECT * FROM runs WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Run not found".into()))
}

async fn load(state: &AppState, proxy_id: &str) -> AppResult<ProxyRow> {
    sqlx::query_as("SELECT * FROM run_proxies WHERE id = ?")
        .bind(proxy_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("proxy {proxy_id}")))
}

async fn attached(pool: &SqlitePool) -> sqlx::Result<Vec<ProxyRow>> {
    sqlx::query_as("SELECT * FROM run_proxies WHERE status = 'attached'").fetch_all(pool).await
}

/// The attached proxy whose terminal is `pty_id`, if any.
pub async fn attached_by_pty(state: &AppState, pty_id: &str) -> Option<String> {
    let rows = attached(&state.pool).await.ok()?;
    rows.into_iter().find(|r| r.pty_id.as_deref() == Some(pty_id)).map(|r| r.id)
}

/// Runs whose open question is with their proxy, so the owner is not needed (yet).
pub async fn handled_runs(pool: &SqlitePool) -> HashSet<String> {
    sqlx::query_as::<_, (String,)>(
        "SELECT p.target_run_id FROM run_proxies p JOIN runs r ON r.id = p.target_run_id
         WHERE p.status = 'attached' AND r.pending_question_json IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM run_proxy_questions q WHERE q.target_run_id = p.target_run_id
                           AND q.gone = 0 AND q.state IN ('held', 'timed_out', 'failed'))",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| r.0)
    .collect()
}

fn in_terminal(run: &RunRecord) -> bool {
    run.pty_session_id.is_some() && matches!(run.status.as_str(), "interactive" | "handed_off")
}

fn ineligible(run: &RunRecord) -> Option<&'static str> {
    if matches!(run.mode.as_str(), "frontdoor" | "proxy") {
        Some("This session cannot have a proxy")
    } else if run.host_id.is_some() {
        Some("Proxies work with local runs only for now")
    } else if base_engine(&run.engine) == "agy" {
        Some("Antigravity asks in chat, which a proxy cannot answer")
    } else if run.status == "queued" {
        Some("This run has not started yet")
    } else if !in_terminal(run) {
        Some("This run has no live session")
    } else {
        None
    }
}

// ---------- view ----------

pub async fn view(state: &AppState, run_id: &str) -> AppResult<RunProxyView> {
    let run = load_run(state, run_id).await?;
    if let Some((repo_dir, id, dir)) = coordinator_of(&run) {
        let view = coord::view(state, &repo_dir, &id, &dir).await?;
        return Ok(RunProxyView { kind: "coordinator", view, question: None });
    }
    let rows: Vec<ProxyRow> =
        sqlx::query_as("SELECT * FROM run_proxies WHERE target_run_id = ? ORDER BY attached_at DESC, rowid DESC")
            .bind(run_id)
            .fetch_all(&state.pool)
            .await?;
    let attachments: Vec<ProxyAttachment> = rows.into_iter().map(|r| to_attachment(state, r)).collect();
    let (logged, skipped_lines) = coord::read_decisions(&attachments).await;
    let questions: Vec<QuestionRow> =
        sqlx::query_as("SELECT * FROM run_proxy_questions WHERE target_run_id = ? ORDER BY asked_at DESC, rowid DESC")
            .bind(run_id)
            .fetch_all(&state.pool)
            .await?;
    let key = run.open_question().map(|pq| pq.key());
    let question = questions
        .iter()
        .find(|q| Some(&q.question_key) == key.as_ref())
        .map(|q| QuestionState { id: q.id.clone(), state: q.state.clone(), reason: q.reason.clone() });
    let active = attachments.iter().find(|a| a.status == "attached").cloned();
    let reason = match &active {
        Some(_) => Some("A proxy is already attached to this run"),
        None => ineligible(&run),
    };
    Ok(RunProxyView {
        kind: "run",
        view: ProxyView {
            eligible: reason.is_none(),
            ineligible_reason: reason.map(String::from),
            active,
            attachments,
            decisions: questions.into_iter().map(|q| with_outcome(q, &logged)).collect(),
            skipped_lines,
        },
        question,
    })
}

/// The proxy's log line for a question (if it wrote one), with what Workbench did with it.
fn with_outcome(q: QuestionRow, logged: &[ProxyDecision]) -> ProxyDecision {
    let mut d = logged.iter().find(|d| d.id == q.id && d.proxy_id == q.proxy_id).cloned().unwrap_or_default();
    d.id = q.id;
    d.proxy_id = q.proxy_id;
    d.received_at = q.asked_at;
    d.question = q.question;
    d.options = serde_json::from_str(&q.options_json).unwrap_or_default();
    if d.why.is_empty() {
        d.why = q.reason.unwrap_or_default();
    }
    d.outcome = Some(q.state);
    d
}

// ---------- attach / detach ----------

/// The coordinator run this session drives, when it is a coordinator's own session.
fn coordinator_of(run: &RunRecord) -> Option<(String, String, PathBuf)> {
    if run.mode != "coordinator" {
        return None;
    }
    coord::find_by_session_run(&coord::runs_root(), &run.id)
}

pub async fn attach(state: &AppState, run_id: &str) -> AppResult<ProxyAttachment> {
    let run = load_run(state, run_id).await?;
    if let Some((repo_dir, id, dir)) = coordinator_of(&run) {
        return coord::attach(state, &repo_dir, &id, &dir, coord::GrantMode::Send(coord::GRANT_TAG_CLICK)).await;
    }
    let _guard = ATTACH_LOCK.lock().await;
    if run.mode == "coordinator" {
        return Err(AppError::Conflict("The coordinator run of this session is gone".into()));
    }
    if let Some(reason) = ineligible(&run) {
        return Err(AppError::Conflict(reason.into()));
    }
    if attached(&state.pool).await?.iter().any(|p| p.target_run_id == run.id) {
        return Err(AppError::Conflict("A proxy is already attached to this run".into()));
    }

    let id = Uuid::new_v4().to_string();
    let dir = dir_of(state, &run.id, &id)?;
    std::fs::create_dir_all(dir.join("questions")).map_err(|e| anyhow::anyhow!("cannot create {}: {e}", dir.display()))?;
    let context = json!({
        "run_id": run.id, "title": run.title, "prompt": run.prompt, "engine": run.engine, "repo_path": run.repo_path,
        "github_repo": run.github_repo, "issue": run.issue_number, "pr": run.pr_number,
    });
    std::fs::write(dir.join("context.json"), serde_json::to_vec_pretty(&context).unwrap_or_default())
        .map_err(|e| anyhow::anyhow!("cannot write the proxy context: {e}"))?;

    // Its own mode, not the run's: "plan" could not log and "accept-edits" would stop at its own prompts.
    let prompt = format!("/proxy-owner relay {}", coord::quote(&dir));
    let title = format!("Proxy owner for {}", run.title);
    let rec = RunManager::helper_run_record("proxy", run.repo_path.clone(), title, prompt, "auto".into());
    let proxy_run = rec.id.clone();
    let rec = match state.runner.create_and_maybe_start(rec, true).await {
        Ok(r) => r,
        Err(e) => {
            coord::purge_run(state, &proxy_run).await;
            let _ = std::fs::remove_dir_all(&dir);
            return Err(AppError::BadGateway(format!("could not start the proxy session: {e}")));
        }
    };
    sqlx::query("INSERT INTO run_proxies (id, target_run_id, run_id, pty_id, status, attached_at) VALUES (?, ?, ?, ?, 'attached', ?)")
        .bind(&id)
        .bind(&run.id)
        .bind(&proxy_run)
        .bind(&rec.pty_session_id)
        .bind(Utc::now().to_rfc3339())
        .execute(&state.pool)
        .await?;
    Ok(to_attachment(state, load(state, &id).await?))
}

pub async fn detach_run(state: &AppState, run_id: &str) -> AppResult<()> {
    let run = load_run(state, run_id).await?;
    if let Some((repo_dir, id, _)) = coordinator_of(&run) {
        coord::detach_active(state, &repo_dir, &id, "user").await?;
        return Ok(());
    }
    let rows = attached(&state.pool).await?;
    let row = rows.into_iter().find(|r| r.target_run_id == run_id);
    let row = row.ok_or_else(|| AppError::Conflict("no proxy is attached to this run".into()))?;
    detach(state, &row.id, "detached", "user").await
}

/// Ends an attachment as `detached` or `lost`: an open question goes back to the owner, the log stays.
pub async fn detach(state: &AppState, proxy_id: &str, status: &str, reason: &str) -> AppResult<()> {
    let row = load(state, proxy_id).await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE run_proxies SET status = ?, detached_at = ?, detach_reason = ? WHERE id = ? AND status = 'attached'")
        .bind(status)
        .bind(&now)
        .bind(reason)
        .bind(proxy_id)
        .execute(&state.pool)
        .await?;
    sqlx::query("UPDATE run_proxy_questions SET state = 'detached', closed_at = ? WHERE proxy_id = ? AND state = 'asking'")
        .bind(&now)
        .bind(proxy_id)
        .execute(&state.pool)
        .await?;
    // A new proxy may take up whatever this one left open.
    sqlx::query("UPDATE run_proxy_questions SET gone = 1 WHERE proxy_id = ?").bind(proxy_id).execute(&state.pool).await?;
    if let Some(p) = row.pty_id.as_deref() {
        let _ = state.pty.kill_session(p).await;
    }
    Ok(())
}

/// Deletes a past attachment with its log and its session record.
pub async fn delete(state: &AppState, proxy_id: &str) -> AppResult<()> {
    let row = load(state, proxy_id).await?;
    if row.status == "attached" {
        return Err(AppError::Conflict("detach the proxy before deleting it".into()));
    }
    let dir = dir_of(state, &row.target_run_id, &row.id)?;
    sqlx::query("DELETE FROM run_proxy_questions WHERE proxy_id = ?").bind(proxy_id).execute(&state.pool).await?;
    sqlx::query("DELETE FROM run_proxies WHERE id = ?").bind(proxy_id).execute(&state.pool).await?;
    coord::purge_run(state, &row.run_id).await;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| anyhow::anyhow!("cannot remove {}: {e}", dir.display()))?;
    }
    Ok(())
}

// ---------- relay ----------

/// Marks attachments whose terminal died as lost (checked less often: it asks the terminal backend).
pub async fn reconcile(state: &AppState) -> anyhow::Result<()> {
    for row in attached(&state.pool).await? {
        let alive = match row.pty_id.as_deref() {
            Some(p) => coord::alive_confirmed(state, p).await,
            None => false,
        };
        if !alive {
            detach(state, &row.id, "lost", "proxy_terminal_gone").await.map_err(|e| anyhow::anyhow!("{e:?}"))?;
        }
    }
    Ok(())
}

/// Moves every attached run's question one step: hand it over, deliver the decision, or give it back.
pub async fn relay(state: &AppState) -> anyhow::Result<()> {
    for row in attached(&state.pool).await? {
        if let Err(err) = relay_one(state, &row).await {
            tracing::warn!(proxy = %row.id, error = ?err, "proxy relay error");
        }
    }
    Ok(())
}

async fn relay_one(state: &AppState, row: &ProxyRow) -> anyhow::Result<()> {
    let run: Option<RunRecord> =
        sqlx::query_as("SELECT * FROM runs WHERE id = ?").bind(&row.target_run_id).fetch_optional(&state.pool).await?;
    let Some(run) = run.filter(in_terminal) else {
        return detach(state, &row.id, "detached", "run_ended").await.map_err(|e| anyhow::anyhow!("{e:?}"));
    };
    let pending = run.open_question();
    let key = pending.as_ref().map(PendingQuestion::key).unwrap_or_default();

    // Questions the run no longer shows: one still with the proxy was answered by the owner.
    let left: Vec<QuestionRow> =
        sqlx::query_as("SELECT * FROM run_proxy_questions WHERE proxy_id = ? AND gone = 0 AND question_key != ?")
            .bind(&row.id)
            .bind(&key)
            .fetch_all(&state.pool)
            .await?;
    for q in left {
        if q.state == "asking" {
            close(state, &q.id, "owner", None).await?;
            cancel(state, row, &q).await;
        }
        sqlx::query("UPDATE run_proxy_questions SET gone = 1 WHERE id = ?").bind(&q.id).execute(&state.pool).await?;
    }

    let Some(pq) = pending else { return Ok(()) };
    let open: Option<QuestionRow> =
        sqlx::query_as("SELECT * FROM run_proxy_questions WHERE proxy_id = ? AND gone = 0 AND question_key = ?")
            .bind(&row.id)
            .bind(&key)
            .fetch_optional(&state.pool)
            .await?;
    let q = match open {
        Some(q) => q,
        None => ask(state, row, &run, &pq, &key).await?,
    };
    match q.state.as_str() {
        "asking" => {}
        "answered" if age_secs(q.closed_at.as_deref()) > STUCK_SECS => {
            return close(state, &q.id, "failed", Some("The answer did not reach the run")).await;
        }
        _ => return Ok(()),
    }

    let dir = dir_of(state, &row.target_run_id, &row.id).map_err(|e| anyhow::anyhow!("{e:?}"))?;
    if q.sent_at.is_none() && dir.join("ready").exists() {
        let pty = row.pty_id.as_deref().unwrap_or_default();
        let text = format!("PROXY-QUESTION {}: read {}", q.id, dir.join("questions").join(format!("{}.json", q.id)).display());
        if let Err(e) = state.pty.send_text(pty, &text, true).await {
            return close(state, &q.id, "failed", Some(&format!("Could not reach the proxy: {e}"))).await;
        }
        sqlx::query("UPDATE run_proxy_questions SET sent_at = ? WHERE id = ?")
            .bind(Utc::now().to_rfc3339())
            .bind(&q.id)
            .execute(&state.pool)
            .await?;
        return Ok(());
    }

    let log = tokio::fs::read_to_string(dir.join("decisions.jsonl")).await.unwrap_or_default();
    let decision = coord::parse_decisions(&log, &row.id).0.into_iter().rev().find(|d| d.id == q.id);
    let timed_out = age_secs(Some(&q.asked_at)) > DECISION_TIMEOUT_SECS;
    let Some(d) = decision else {
        if timed_out {
            close(state, &q.id, "timed_out", Some("The proxy did not decide in 10 minutes")).await?;
            cancel(state, row, &q).await;
        }
        return Ok(());
    };
    if d.is_hold() {
        return close(state, &q.id, "held", Some(&d.why).filter(|w| !w.is_empty()).map(String::as_str)).await;
    }
    let Some(picks) = picks_of(&d, &pq) else {
        return close(state, &q.id, "held", Some("The proxy's choice is not one of the options")).await;
    };
    match state.runner.answer_question(&run.id, &key, picks).await {
        Ok(true) => close(state, &q.id, "answered", None).await,
        Ok(false) if timed_out => close(state, &q.id, "failed", Some("The answer could not be delivered")).await,
        // The card changed (next tick closes it) or its picker is not on screen yet.
        Ok(false) => Ok(()),
        Err(e) => close(state, &q.id, "failed", Some(&e.to_string())).await,
    }
}

/// Indices of the chosen options; `None` unless every choice is exactly one of them.
fn picks_of(d: &ProxyDecision, pq: &PendingQuestion) -> Option<Vec<usize>> {
    let chosen = if d.picks.is_empty() { std::slice::from_ref(&d.decision) } else { &d.picks[..] };
    let mut idx: Vec<usize> =
        chosen.iter().map(|c| pq.options.iter().position(|o| o.label.trim() == c.trim())).collect::<Option<_>>()?;
    idx.sort_unstable();
    idx.dedup();
    (idx.len() == 1 || pq.multi_select).then_some(idx)
}

async fn ask(state: &AppState, row: &ProxyRow, run: &RunRecord, pq: &PendingQuestion, key: &str) -> anyhow::Result<QuestionRow> {
    let id = Uuid::new_v4().simple().to_string()[..10].to_string();
    let events: Vec<(String, String)> =
        sqlx::query_as("SELECT event_type, payload_json FROM run_events WHERE run_id = ? ORDER BY id DESC LIMIT ?")
            .bind(&run.id)
            .bind(CONTEXT_EVENTS)
            .fetch_all(&state.pool)
            .await?;
    let conversation: Vec<String> = events
        .iter()
        .rev()
        .filter_map(|(t, p)| super::handoff::render_event(t, p))
        .map(|s| s.chars().take(CONTEXT_CHARS).collect())
        .collect();
    let raw = |k: &str| pq.raw.as_ref().and_then(|r| r.get(k)).cloned().unwrap_or(Value::Null);
    let permission = pq.is_permission();
    let file = json!({
        "id": id,
        "kind": if permission { "permission" } else { "question" },
        "question": pq.question,
        "options": pq.options,
        "multi_select": pq.multi_select,
        "tool": if permission { raw("tool_name") } else { Value::Null },
        "tool_input": if permission { raw("input") } else { Value::Null },
        "recent_conversation": conversation,
    });
    let dir = dir_of(state, &row.target_run_id, &row.id).map_err(|e| anyhow::anyhow!("{e:?}"))?;
    tokio::fs::write(dir.join("questions").join(format!("{id}.json")), serde_json::to_vec_pretty(&file)?).await?;
    let labels: Vec<&str> = pq.options.iter().map(|o| o.label.as_str()).collect();
    sqlx::query(
        "INSERT INTO run_proxy_questions (id, proxy_id, target_run_id, question_key, question, options_json, asked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&row.id)
    .bind(&run.id)
    .bind(key)
    .bind(shown_question(pq))
    .bind(serde_json::to_string(&labels)?)
    .bind(Utc::now().to_rfc3339())
    .execute(&state.pool)
    .await?;
    Ok(sqlx::query_as("SELECT * FROM run_proxy_questions WHERE id = ?").bind(&id).fetch_one(&state.pool).await?)
}

/// The question as the decisions list shows it: a permission prompt names what it was about.
fn shown_question(pq: &PendingQuestion) -> String {
    let input = pq.raw.as_ref().filter(|_| pq.is_permission()).and_then(|r| r.get("input"));
    let detail = input.and_then(|i| ["command", "file_path", "url"].iter().find_map(|k| i.get(*k)?.as_str()));
    match detail {
        Some(d) => format!("{}\n{}", pq.question, d.chars().take(400).collect::<String>()),
        None => pq.question.clone(),
    }
}

async fn close(state: &AppState, id: &str, to: &str, reason: Option<&str>) -> anyhow::Result<()> {
    sqlx::query("UPDATE run_proxy_questions SET state = ?, reason = ?, closed_at = ? WHERE id = ?")
        .bind(to)
        .bind(reason)
        .bind(Utc::now().to_rfc3339())
        .bind(id)
        .execute(&state.pool)
        .await?;
    Ok(())
}

/// Tells the proxy to drop a question it may still be working on.
async fn cancel(state: &AppState, row: &ProxyRow, q: &QuestionRow) {
    if let (Some(pty), Some(_)) = (row.pty_id.as_deref(), &q.sent_at) {
        let _ = state.pty.send_text(pty, &format!("PROXY-CANCEL {}", q.id), true).await;
    }
}

fn age_secs(at: Option<&str>) -> i64 {
    at.and_then(|s| DateTime::parse_from_rfc3339(s).ok()).map_or(0, |t| (Utc::now() - t.with_timezone(&Utc)).num_seconds())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::coordinator_proxy::tests::{fixture, Fixture, ENV};

    const QUESTION: &str = r#"{"source":"AskUserQuestion","question":"Which DB?","options":[{"label":"SQLite"},{"label":"Postgres"}],"raw":{"_tool_use_id":"tu_1"}}"#;

    async fn insert_run(f: &Fixture, id: &str, engine: &str, mode: &str) {
        sqlx::query(
            "INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, pty_session_id, activity, created_at)
             VALUES (?, '/tmp', 't', 'pick a db', ?, ?, 'plan', 'interactive', 'tr1', 'blocked', datetime('now'))",
        )
        .bind(id)
        .bind(engine)
        .bind(mode)
        .execute(&f.state.pool)
        .await
        .unwrap();
    }

    async fn show(f: &Fixture, pq: Option<&str>) {
        sqlx::query("UPDATE runs SET pending_question_json = ? WHERE id = 'r1'").bind(pq).execute(&f.state.pool).await.unwrap();
    }

    fn terminals(f: &Fixture) {
        std::fs::write(
            f.hc.join("ls.json"),
            r#"{"terminals":[{"address":"tr1","state":"live","status":"blocked"},{"address":"tp1","state":"live","status":"idle"}]}"#,
        )
        .unwrap();
    }

    fn log(a: &ProxyAttachment, line: Value) {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&a.log_path).unwrap();
        writeln!(f, "{line}").unwrap();
    }

    async fn setup() -> (Fixture, ProxyAttachment) {
        let f = fixture().await;
        terminals(&f);
        insert_run(&f, "r1", "claude", "interactive").await;
        show(&f, Some(QUESTION)).await;
        let a = attach(&f.state, "r1").await.unwrap();
        std::fs::write(PathBuf::from(&a.log_path).with_file_name("ready"), "").unwrap();
        (f, a)
    }

    async fn current(f: &Fixture) -> QuestionState {
        view(&f.state, "r1").await.unwrap().question.expect("a question")
    }

    #[tokio::test]
    async fn relays_a_question_and_delivers_the_decision() {
        let _env = ENV.lock().await;
        let (f, a) = setup().await;
        let proxy = load_run(&f.state, &a.run_id).await.unwrap();
        assert_eq!((proxy.mode.as_str(), proxy.permission_mode.as_str()), ("proxy", "auto"));
        assert!(proxy.prompt.starts_with("/proxy-owner relay "), "{}", proxy.prompt);
        assert!(attach(&f.state, "r1").await.is_err(), "one proxy per run");
        assert!(handled_runs(&f.state.pool).await.contains("r1"), "no alert while the proxy decides");

        let q = axum::extract::Query(serde_json::from_value(json!({})).unwrap());
        let listed = crate::routes::runs::list_runs(axum::extract::State(f.state.clone()), q).await.unwrap().0;
        assert_eq!(listed.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r1"], "the proxy session stays out of the list");

        relay(&f.state).await.unwrap();
        relay(&f.state).await.unwrap();
        let q = current(&f).await;
        assert_eq!(q.state, "asking");
        let sent = |c: &String| c.starts_with(&format!("send --force --json tp1 PROXY-QUESTION {}: read ", q.id));
        assert_eq!(f.calls().iter().filter(|c| sent(c)).count(), 1);

        log(&a, json!({ "id": q.id, "decision": "Postgres", "picks": ["Postgres"], "why": "asked for" }));
        relay(&f.state).await.unwrap();
        assert!(f.calls().contains(&"keys --json tr1 2".to_string()), "{:?}", f.calls());
        let v = view(&f.state, "r1").await.unwrap();
        assert_eq!(v.view.decisions[0].outcome.as_deref(), Some("answered"));
        assert_eq!(v.view.decisions[0].decision, "Postgres");
        assert!(load_run(&f.state, "r1").await.unwrap().open_question().is_none());
    }

    #[tokio::test]
    async fn holds_and_unknown_choices_go_back_to_the_owner() {
        let _env = ENV.lock().await;
        for (line, reason) in [
            (json!({ "decision": "hold", "why": "a release" }), "a release"),
            (json!({ "decision": "MySQL" }), "The proxy's choice is not one of the options"),
            (json!({ "decision": "both", "picks": ["SQLite", "Postgres"] }), "The proxy's choice is not one of the options"),
        ] {
            let (f, a) = setup().await;
            relay(&f.state).await.unwrap();
            let mut line = line.clone();
            line["id"] = json!(current(&f).await.id);
            log(&a, line);
            relay(&f.state).await.unwrap();
            relay(&f.state).await.unwrap();
            let q = current(&f).await;
            assert_eq!((q.state.as_str(), q.reason.as_deref()), ("held", Some(reason)));
            assert!(!f.calls().iter().any(|c| c.starts_with("keys")), "nothing typed");
            assert!(!handled_runs(&f.state.pool).await.contains("r1"), "the owner is alerted");
        }
    }

    #[tokio::test]
    async fn the_owner_answering_first_wins() {
        let _env = ENV.lock().await;
        let (f, a) = setup().await;
        relay(&f.state).await.unwrap();
        let id = current(&f).await.id;
        show(&f, None).await;
        log(&a, json!({ "id": id, "decision": "SQLite" }));
        relay(&f.state).await.unwrap();
        assert_eq!(view(&f.state, "r1").await.unwrap().view.decisions[0].outcome.as_deref(), Some("owner"));
        let calls = f.calls();
        assert!(calls.iter().any(|c| c.ends_with(&format!("tp1 PROXY-CANCEL {id}"))));
        assert!(!calls.iter().any(|c| c.starts_with("keys")));
        // The same question asked again is a new one.
        show(&f, Some(QUESTION)).await;
        relay(&f.state).await.unwrap();
        assert_ne!(current(&f).await.id, id);
    }

    #[tokio::test]
    async fn times_out_and_ends_with_the_run() {
        let _env = ENV.lock().await;
        let (f, a) = setup().await;
        relay(&f.state).await.unwrap();
        let old = (Utc::now() - chrono::Duration::seconds(DECISION_TIMEOUT_SECS + 5)).to_rfc3339();
        sqlx::query("UPDATE run_proxy_questions SET asked_at = ?").bind(old).execute(&f.state.pool).await.unwrap();
        relay(&f.state).await.unwrap();
        assert_eq!(current(&f).await.state, "timed_out");
        assert!(view(&f.state, "r1").await.unwrap().view.active.is_some(), "stays attached");

        assert!(delete(&f.state, &a.id).await.is_err());
        sqlx::query("UPDATE runs SET status = 'completed' WHERE id = 'r1'").execute(&f.state.pool).await.unwrap();
        relay(&f.state).await.unwrap();
        let v = view(&f.state, "r1").await.unwrap().view;
        assert_eq!(v.attachments[0].detach_reason.as_deref(), Some("run_ended"));
        assert_eq!(v.decisions.len(), 1, "the record stays");
        assert!(f.calls().contains(&"kill tp1".to_string()));
        delete(&f.state, &a.id).await.unwrap();
        assert!(view(&f.state, "r1").await.unwrap().view.decisions.is_empty());
    }

    #[tokio::test]
    async fn a_dead_proxy_is_lost_and_some_runs_cannot_have_one() {
        let _env = ENV.lock().await;
        let (f, _a) = setup().await;
        relay(&f.state).await.unwrap();
        f.live(&["tr1"]);
        reconcile(&f.state).await.unwrap();
        let v = view(&f.state, "r1").await.unwrap().view;
        assert_eq!((v.attachments[0].status.as_str(), v.eligible), ("lost", true));
        assert_eq!(v.decisions[0].outcome.as_deref(), Some("detached"));
        for (id, engine, mode) in [("a", "agy", "interactive"), ("p", "claude", "proxy"), ("c", "claude", "coordinator")] {
            insert_run(&f, id, engine, mode).await;
            assert!(attach(&f.state, id).await.is_err(), "{id}");
        }
    }
}
