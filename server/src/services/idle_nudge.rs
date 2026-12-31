//! Idle nudge: an interactive session of any engine that sits `done`/`idle` in its terminal for
//! `idle_nudge_minutes` gets the nudge prompt typed into it (`idle_nudge_prompt` for Claude,
//! `idle_nudge_prompt_agy` for Antigravity, whose tools differ), so it continues, starts a background wait, asks the
//! user or closes out, instead of sitting silent.
//!
//! The blubird idle-guard Stop hook can only refuse a stop once or twice per turn (and only in
//! sessions that ran a blubird skill); it cannot wake a session that is already idle. This can.
//!
//! Never nudged: sessions with an open question, coordinator/proxy/frontdoor sessions, sessions
//! jev judges finished or waiting on the user, and sessions already nudged `MAX_NUDGES` times
//! since the user last wrote to them through Workbench. A jev error skips the nudge (retried).

use std::{collections::HashMap, sync::Arc, time::Duration};

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;

use super::{auto_end, jev, runner::RunManager};
use crate::models::{RunRecord, WorkbenchSettings};

const INTERVAL: Duration = Duration::from_secs(60);
/// Nudges in a row without the user writing to the session.
pub const MAX_NUDGES: i64 = 3;

pub fn spawn_idle_nudge_loop(pool: SqlitePool, runner: Arc<RunManager>) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let mut last: HashMap<String, DateTime<Utc>> = HashMap::new();
        loop {
            if let Err(e) = tick(&pool, &runner, &mut last).await {
                tracing::debug!("idle-nudge pass failed: {e}");
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

/// Idle long enough, under the nudge cap, and not nudged within the same window.
pub fn due(run: &RunRecord, minutes: u32, last_nudge: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    let secs = minutes as i64 * 60;
    run.idle_nudges < MAX_NUDGES
        && auto_end::older_than(run.idle_since.as_deref(), secs, now)
        && last_nudge.is_none_or(|t| (now - t).num_seconds() >= secs)
}

/// The prompt for this run's engine: Claude uses `idle_nudge_prompt`; Antigravity keeps its own
/// setting (`idle_nudge_prompt_agy`, empty means its default); any other adapter uses the default
/// it declares (no AskUserQuestion or Monitor tools to mention).
pub fn prompt_for(engine: &str, settings: &WorkbenchSettings) -> String {
    match engine {
        "agy" => match settings.idle_nudge_prompt_agy.trim() {
            "" => crate::models::default_idle_nudge_prompt_agy(),
            p => p.to_string(),
        },
        other => match super::adapters::get(other) {
            Some(a) if a.id() != "claude" => a.idle_nudge_default(),
            _ => settings.idle_nudge_prompt.trim().to_string(),
        },
    }
}

/// Nudge unless jev says the work is finished or it is the user's move.
pub fn should_nudge(v: &auto_end::Verdict) -> bool {
    !v.done && v.state != "waiting_user"
}

async fn tick(
    pool: &SqlitePool,
    runner: &Arc<RunManager>,
    last: &mut HashMap<String, DateTime<Utc>>,
) -> anyhow::Result<()> {
    let settings = crate::db::get_settings(pool).await?;
    if !settings.idle_nudge_enabled || settings.idle_nudge_prompt.trim().is_empty() {
        return Ok(());
    }
    let runs: Vec<RunRecord> =
        sqlx::query_as(&format!("SELECT * FROM runs WHERE {} ORDER BY created_at", auto_end::ELIGIBLE_SQL))
            .fetch_all(pool)
            .await?;
    last.retain(|id, _| runs.iter().any(|r| &r.id == id));
    let now = Utc::now();
    let use_jev = jev::enabled(pool).await;
    for run in runs {
        if !due(&run, settings.idle_nudge_minutes, last.get(&run.id).copied(), now) {
            continue;
        }
        if use_jev {
            match auto_end::judge(pool, &run).await {
                Ok(v) if should_nudge(&v) => {}
                Ok(v) => {
                    tracing::debug!(run = %run.id, "idle-nudge skipped: {}", v.reason);
                    last.insert(run.id.clone(), now);
                    continue;
                }
                Err(e) => {
                    tracing::debug!(run = %run.id, "idle-nudge: jev gave no opinion: {e}");
                    continue;
                }
            }
        }
        last.insert(run.id.clone(), now);
        match runner.nudge(&run, &prompt_for(&run.engine, &settings)).await {
            Ok(()) => tracing::info!(run = %run.id, nudge = run.idle_nudges + 1, "idle session nudged"),
            Err(e) => tracing::debug!(run = %run.id, "idle-nudge failed: {e}"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(idle_min: Option<i64>, nudges: i64, engine: &str) -> RunRecord {
        let now = Utc::now();
        RunRecord {
            id: "r".into(),
            project_id: None,
            repo_path: String::new(),
            skill_id: None,
            title: "t".into(),
            prompt: "p".into(),
            engine: engine.into(),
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
            idle_since: idle_min.map(|m| (now - chrono::Duration::minutes(m)).to_rfc3339()),
            auto_end_checked_at: None,
            idle_nudges: nudges,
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
    fn due_needs_idle_time_cap_and_fresh_window() {
        let now = Utc::now();
        assert!(!due(&run(None, 0, "claude"), 5, None, now));
        assert!(!due(&run(Some(3), 0, "claude"), 5, None, now));
        assert!(due(&run(Some(6), 0, "claude"), 5, None, now));
        assert!(!due(&run(Some(6), MAX_NUDGES, "claude"), 5, None, now));
        assert!(due(&run(Some(6), 0, "agy"), 5, None, now));
        assert!(!due(&run(Some(60), 0, "claude"), 5, Some(now - chrono::Duration::minutes(2)), now));
        assert!(due(&run(Some(60), 1, "claude"), 5, Some(now - chrono::Duration::minutes(6)), now));
    }

    #[test]
    fn antigravity_gets_its_own_prompt() {
        let mut s = WorkbenchSettings {
            idle_nudge_prompt: "claude nudge".into(),
            idle_nudge_prompt_agy: "agy nudge".into(),
            ..Default::default()
        };
        assert_eq!(prompt_for("claude", &s), "claude nudge");
        assert_eq!(prompt_for("agy", &s), "agy nudge");
        s.idle_nudge_prompt_agy = "  ".into();
        assert_eq!(prompt_for("agy", &s), crate::models::default_idle_nudge_prompt_agy());
        // Other adapters use their own default; unknown engines fall back to the Claude prompt.
        assert!(prompt_for("opencode", &s).contains("question tool"));
        assert_eq!(prompt_for("whatever", &s), "claude nudge");
    }

    #[test]
    fn skips_finished_and_waiting_on_user() {
        let v = |done: bool, state: &str| auto_end::Verdict {
            done,
            confidence: 0.9,
            reason: String::new(),
            state: state.into(),
        };
        assert!(!should_nudge(&v(true, "task_complete")));
        assert!(!should_nudge(&v(false, "waiting_user")));
        assert!(should_nudge(&v(false, "waiting_ci")));
        assert!(should_nudge(&v(false, "unfinished")));
        assert!(should_nudge(&v(false, "unclear")));
    }
}
