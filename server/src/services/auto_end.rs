//! Auto-end of finished interactive sessions. A session that sits `done`/`idle` in its terminal
//! is shown as "Done" forever unless the user clicks End. Here jev judges whether the work is
//! really finished (not waiting on a PR merge, CI, review or the user) and, if so, the run is
//! completed (still resumable). Used by a background loop (after `auto_end_idle_minutes` idle)
//! and by the "End done sessions" button (preview, then confirm).
//! Any jev problem (disabled, error, timeout, low confidence) keeps the session open.

use std::{sync::Arc, time::Duration};

use chrono::{DateTime, Utc};
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::{github, jev, runner::RunManager};
use crate::models::RunRecord;

const INTERVAL: Duration = Duration::from_secs(60);
/// A run is ended only when jev says "finished" with at least this probability.
pub const MIN_CONFIDENCE: f64 = 0.8;
/// Assistant messages given to jev, and the length of each.
const LAST_MESSAGES: i64 = 5;
const MESSAGE_CHARS: usize = 900;
const PROMPT_CHARS: usize = 600;
const CACHE_TTL_SECS: i64 = 300;
const PR_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
/// Runs judged at once by the preview (jev itself caps concurrent processes as well).
const PREVIEW_CONCURRENCY: usize = 4;

/// Eligible: a live terminal session sitting done/idle with no open question. Coordinator and
/// proxy sessions are never touched.
pub(crate) const ELIGIBLE_SQL: &str = "status = 'interactive' AND activity IN ('done', 'idle')
    AND pending_question_json IS NULL AND mode NOT IN ('frontdoor', 'coordinator', 'proxy')";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Verdict {
    pub done: bool,
    pub confidence: f64,
    pub reason: String,
    /// jev's state choice (task_complete, waiting_user, waiting_ci, unfinished, ...).
    #[serde(skip)]
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PreviewItem {
    pub run_id: String,
    pub title: String,
    pub done: bool,
    pub confidence: f64,
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EndRequestItem {
    pub id: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EndResult {
    pub run_id: String,
    pub ended: bool,
    pub message: String,
}

fn clip(s: &str, n: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= n {
        one
    } else {
        format!("{}…", one.chars().take(n).collect::<String>())
    }
}

/// One-line summary of `gh pr view` JSON: state, draft, review decision, CI counts.
pub fn summarize_pr(v: &Value) -> String {
    let state = v.get("state").and_then(Value::as_str).unwrap_or("UNKNOWN");
    let mut parts = vec![format!("state {state}")];
    if v.get("isDraft").and_then(Value::as_bool).unwrap_or(false) {
        parts.push("draft".to_string());
    }
    if let Some(d) = v.get("reviewDecision").and_then(Value::as_str).filter(|d| !d.is_empty()) {
        parts.push(format!("review {d}"));
    }
    let (mut ok, mut bad, mut pending) = (0, 0, 0);
    for c in v.get("statusCheckRollup").and_then(Value::as_array).into_iter().flatten() {
        let status = c.get("status").and_then(Value::as_str).unwrap_or("");
        let concl = c
            .get("conclusion")
            .and_then(Value::as_str)
            .or_else(|| c.get("state").and_then(Value::as_str))
            .unwrap_or("");
        if !status.is_empty() && status != "COMPLETED" {
            pending += 1;
        } else {
            match concl {
                "SUCCESS" | "NEUTRAL" | "SKIPPED" => ok += 1,
                "PENDING" | "EXPECTED" | "" => pending += 1,
                _ => bad += 1,
            }
        }
    }
    if ok + bad + pending > 0 {
        parts.push(format!("CI: {ok} passing, {bad} failing, {pending} pending"));
    } else {
        parts.push("CI: no checks".to_string());
    }
    parts.join(", ")
}

/// The text jev judges: task, the last assistant messages (oldest first) and live PR state.
pub fn render_state(title: &str, prompt: &str, messages: &[String], pr: Option<&str>) -> String {
    let mut out = vec![
        format!("Session title: {}", clip(title, 200)),
        format!("Original task: {}", clip(prompt, PROMPT_CHARS)),
        "Pending question for the user: none".to_string(),
        "Last assistant messages, oldest first:".to_string(),
    ];
    if messages.is_empty() {
        out.push("(none)".to_string());
    }
    let last = messages.len();
    for (i, m) in messages.iter().enumerate() {
        let tag = if i + 1 == last { " (FINAL message, the session's latest word)" } else { "" };
        out.push(format!("{}{}. {}", i + 1, tag, clip(m, MESSAGE_CHARS)));
    }
    match pr {
        Some(p) => out.push(format!("Linked pull request (live): {p}")),
        None => out.push("Linked pull request: none known".to_string()),
    }
    out.join("\n")
}

fn questions() -> Value {
    json!({
        "finished": jev::noul(
            "This AI coding session is idle in its terminal, which every session is once it ends a turn; \
             that alone does not mean it waits on the user. Judge from the FINAL message: has it finished its task? \
             Finished: it reports the work as done, even if it adds optional follow-up offers ('want me to also...?') \
             or notes things it deliberately did not do (commit, push, restart, deploy). \
             Not finished: it asks a question or a decision it needs before the task is complete, waits for a PR \
             merge, CI or a review, reports a failure or blocker, or says it will continue.",
            Some("The task is done; at most optional follow-ups are offered"),
            Some("It needs an answer, decision, merge, CI, review, or more work to complete the task"),
        ),
        "reason": jev::choice(
            "What best describes the state of this session, judged from its FINAL message?",
            &[
                ("task_complete", Some("Reported the task as done; optional offers or skipped extras still count as done")),
                ("waiting_pr_merge", Some("Waiting for its pull request to be merged")),
                ("waiting_ci", Some("Waiting for or fixing CI checks")),
                ("waiting_review", Some("Waiting for a review or review comments")),
                ("waiting_user", Some("Asked the user a question or decision it needs before the task is complete")),
                ("unfinished", Some("Work remains, it hit a blocker or failure, or said it will continue")),
                ("unclear", Some("Cannot tell")),
            ],
        ),
    })
}

fn reason_text(choice: &str) -> &'static str {
    match choice {
        "task_complete" => "task complete, nothing pending",
        "waiting_pr_merge" => "waiting for its PR to be merged",
        "waiting_ci" => "waiting on CI",
        "waiting_review" => "waiting on a review",
        "waiting_user" => "needs your answer or decision",
        "unfinished" => "work remains or it will resume",
        _ => "unclear whether the work is finished",
    }
}

/// Ends only when jev says "finished" with probability >= 0.8 AND names "task_complete" as the state.
/// Confidence is that of the verdict: P(finished) for done, P(not finished) for keep.
pub fn verdict_from_answers(a: &jev::Answers) -> Verdict {
    let p = a.noul("finished").unwrap_or(0.0);
    let choice = a.choice("reason").map(|(c, _)| c).unwrap_or_else(|| "unclear".to_string());
    let done = p >= MIN_CONFIDENCE && choice == "task_complete";
    let confidence = if done { p } else { (1.0 - p).max(0.0) };
    Verdict { done, confidence, reason: reason_text(&choice).to_string(), state: choice }
}

async fn last_assistant_messages(pool: &SqlitePool, run_id: &str) -> anyhow::Result<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT payload_json FROM run_events WHERE run_id = ? AND event_type = 'assistant' ORDER BY id DESC LIMIT ?",
    )
    .bind(run_id)
    .bind(LAST_MESSAGES)
    .fetch_all(pool)
    .await?;
    let mut msgs: Vec<String> = rows
        .into_iter()
        .filter_map(|(p,)| {
            let v: Value = serde_json::from_str(&p).ok()?;
            let t = v.get("text")?.as_str()?.trim().to_string();
            (!t.is_empty()).then_some(t)
        })
        .collect();
    msgs.reverse();
    Ok(msgs)
}

/// Asks jev whether this run's work is finished. `Err` = no opinion (keep the run open).
pub async fn judge(pool: &SqlitePool, run: &RunRecord) -> anyhow::Result<Verdict> {
    let messages = last_assistant_messages(pool, &run.id).await?;
    let pr = match (run.pr_number, run.github_repo.as_deref().filter(|r| !r.is_empty())) {
        (Some(n), Some(repo)) => {
            match tokio::time::timeout(PR_FETCH_TIMEOUT, github::get_pr_state(repo, n)).await {
                Ok(Ok(v)) => Some(summarize_pr(&v)),
                Ok(Err(e)) => {
                    tracing::debug!(run = %run.id, "auto-end: PR state unavailable: {e}");
                    None
                }
                Err(_) => None,
            }
        }
        _ => None,
    };
    let state = render_state(&run.title, &run.prompt, &messages, pr.as_deref());
    let answers = jev::eval(pool, "runs.auto_end", json!(state), questions(), CACHE_TTL_SECS).await?;
    if answers.noul("finished").is_none() {
        anyhow::bail!("jev gave no verdict");
    }
    Ok(verdict_from_answers(&answers))
}

async fn eligible_runs(pool: &SqlitePool) -> anyhow::Result<Vec<RunRecord>> {
    Ok(sqlx::query_as(&format!(
        "SELECT * FROM runs WHERE {ELIGIBLE_SQL} AND pinned = 0 ORDER BY created_at"
    ))
        .fetch_all(pool)
        .await?)
}

/// Judges every eligible run (idle duration ignored) for the "End done sessions" button.
pub async fn preview(pool: &SqlitePool) -> anyhow::Result<Vec<PreviewItem>> {
    let runs = eligible_runs(pool).await?;
    let mut items: Vec<PreviewItem> = stream::iter(runs)
        .map(|run| async move {
            match judge(pool, &run).await {
                Ok(v) => PreviewItem {
                    run_id: run.id,
                    title: run.title,
                    done: v.done,
                    confidence: v.confidence,
                    reason: v.reason,
                },
                Err(e) => PreviewItem {
                    run_id: run.id,
                    title: run.title,
                    done: false,
                    confidence: 0.0,
                    reason: format!("jev could not judge it ({})", clip(&e.to_string(), 80)),
                },
            }
        })
        .buffer_unordered(PREVIEW_CONCURRENCY)
        .collect()
        .await;
    items.sort_by(|a, b| b.done.cmp(&a.done).then(a.title.cmp(&b.title)));
    Ok(items)
}

/// Ends the confirmed runs, re-checking each is still an eligible session.
pub async fn end_selected(
    pool: &SqlitePool,
    runner: &Arc<RunManager>,
    items: Vec<EndRequestItem>,
) -> Vec<EndResult> {
    let mut out = Vec::new();
    for item in items {
        let still: Option<(String,)> = sqlx::query_as(&format!(
            "SELECT id FROM runs WHERE id = ? AND {ELIGIBLE_SQL} AND pinned = 0"
        ))
                .bind(&item.id)
                .fetch_optional(pool)
                .await
                .unwrap_or(None);
        if still.is_none() {
            out.push(EndResult {
                run_id: item.id,
                ended: false,
                message: "no longer an idle session (it changed since the preview)".to_string(),
            });
            continue;
        }
        let reason = if item.reason.trim().is_empty() { "marked done" } else { item.reason.trim() };
        match runner.finish_run(&item.id, &format!("ended as done: {reason}")).await {
            Ok(true) => out.push(EndResult { run_id: item.id, ended: true, message: "ended".to_string() }),
            Ok(false) => out.push(EndResult {
                run_id: item.id,
                ended: false,
                message: "no longer an interactive session".to_string(),
            }),
            Err(e) => out.push(EndResult { run_id: item.id, ended: false, message: e.to_string() }),
        }
    }
    out
}

pub(crate) fn older_than(ts: Option<&str>, secs: i64, now: DateTime<Utc>) -> bool {
    ts.and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .is_some_and(|t| (now - t.with_timezone(&Utc)).num_seconds() >= secs)
}

/// Is this run due for an automatic check? Idle long enough, not pinned, and not checked within the same window.
pub fn due(run: &RunRecord, idle_minutes: u32, now: DateTime<Utc>) -> bool {
    if run.pinned != 0 {
        return false;
    }
    let secs = idle_minutes as i64 * 60;
    older_than(run.idle_since.as_deref(), secs, now)
        && (run.auto_end_checked_at.is_none() || older_than(run.auto_end_checked_at.as_deref(), secs, now))
}

pub fn spawn_auto_end_loop(pool: SqlitePool, runner: Arc<RunManager>) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(45)).await;
        loop {
            if let Err(e) = tick(&pool, &runner).await {
                tracing::debug!("auto-end pass failed: {e}");
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

async fn tick(pool: &SqlitePool, runner: &Arc<RunManager>) -> anyhow::Result<()> {
    let settings = crate::db::get_settings(pool).await?;
    if !settings.auto_end_idle_sessions || !jev::enabled(pool).await {
        return Ok(());
    }
    let now = Utc::now();
    for run in eligible_runs(pool).await? {
        if !due(&run, settings.auto_end_idle_minutes, now) {
            continue;
        }
        match judge(pool, &run).await {
            Ok(v) if v.done => {
                let text = format!("auto-ended by jev: {}", v.reason);
                if let Err(e) = runner.finish_run(&run.id, &text).await {
                    tracing::debug!("auto-end {}: {e}", run.id);
                }
            }
            Ok(_) => {
                let _ = sqlx::query("UPDATE runs SET auto_end_checked_at = ? WHERE id = ? AND idle_since IS NOT NULL")
                    .bind(Utc::now().to_rfc3339())
                    .bind(&run.id)
                    .execute(pool)
                    .await;
            }
            // jev error/timeout: no opinion, keep open; retried next tick.
            Err(e) => tracing::debug!("auto-end {}: {e}", run.id),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(idle: Option<&str>, checked: Option<&str>) -> RunRecord {
        RunRecord {
            id: "r".into(),
            project_id: None,
            repo_path: String::new(),
            skill_id: None,
            title: "t".into(),
            prompt: "p".into(),
            engine: "claude".into(),
            mode: "interactive".into(),
            permission_mode: "auto".into(),
            status: "interactive".into(),
            provider_session_id: None,
            issue_number: None,
            github_repo: None,
            batch_id: None,
            pending_question_json: None,
            exit_code: None,
            created_at: String::new(),
            started_at: None,
            finished_at: None,
            pty_session_id: None,
            transcript_cursor: None,
            activity: Some("idle".into()),
            pr_number: None,
            jev_health: None,
            idle_since: idle.map(str::to_string),
            auto_end_checked_at: checked.map(str::to_string),
            idle_nudges: 0,
            model: None,
            effort: None,
            skill_path: None,
            sent_prompt: None,
            parent_run_id: None,
            pinned: 0,
            host_id: None,
        }
    }

    #[test]
    fn due_needs_idle_time_and_a_fresh_window() {
        let now = Utc::now();
        let ago = |m: i64| (now - chrono::Duration::minutes(m)).to_rfc3339();
        assert!(!due(&run(None, None), 60, now));
        assert!(!due(&run(Some(&ago(30)), None), 60, now));
        assert!(due(&run(Some(&ago(90)), None), 60, now));
        assert!(!due(&run(Some(&ago(90)), Some(&ago(10))), 60, now));
        assert!(due(&run(Some(&ago(200)), Some(&ago(70))), 60, now));
        let mut pinned_run = run(Some(&ago(200)), None);
        pinned_run.pinned = 1;
        assert!(!due(&pinned_run, 60, now));
    }

    #[test]
    fn verdict_requires_high_probability_and_complete_state() {
        let a = |p: f64, c: &str| {
            jev::Answers(json!({"finished": {"noul": p}, "reason": {"choice": c, "confidence": 0.9}}))
        };
        assert!(verdict_from_answers(&a(0.95, "task_complete")).done);
        assert!(!verdict_from_answers(&a(0.79, "task_complete")).done);
        let w = verdict_from_answers(&a(0.95, "waiting_pr_merge"));
        assert!(!w.done);
        assert!(w.reason.contains("PR"));
        assert!(!verdict_from_answers(&jev::Answers(json!({}))).done);
    }

    #[test]
    fn summarizes_pr_state_and_ci() {
        let v = json!({"state": "OPEN", "isDraft": false, "reviewDecision": "APPROVED", "statusCheckRollup": [
            {"status": "COMPLETED", "conclusion": "SUCCESS"},
            {"status": "COMPLETED", "conclusion": "FAILURE"},
            {"status": "IN_PROGRESS", "conclusion": ""},
        ]});
        let s = summarize_pr(&v);
        assert!(s.contains("state OPEN") && s.contains("review APPROVED"));
        assert!(s.contains("1 passing, 1 failing, 1 pending"));
        assert!(summarize_pr(&json!({"state": "MERGED"})).contains("no checks"));
    }

    #[test]
    fn state_includes_task_messages_and_pr() {
        let s = render_state("Fix bug", "do it", &["done, PR opened".into()], Some("state OPEN"));
        assert!(s.contains("Fix bug") && s.contains("(FINAL message, the session's latest word). done, PR opened") && s.contains("state OPEN"));
        assert!(render_state("t", "p", &[], None).contains("none known"));
    }
}
