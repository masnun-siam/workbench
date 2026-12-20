//! Scheduled routines daemon: runs seeded built-in routines and custom
//! skill / prompt / make schedules on local wall-clock 5-field cron expressions.
//!
//! Safety rails:
//! - Skip-on-sleep: evaluates only the current local minute (no catch-up storm on wake).
//! - Skip-on-overlap: skips if the schedule's `last_run_id` is still active (`queued`,
//!   `running`, or `waiting_for_input`).

use std::{path::PathBuf, time::Duration};

use anyhow::{anyhow, bail};
use chrono::{DateTime, Datelike, Local, Timelike, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    models::{ProjectRecord, SlackTemplateRecord},
    services::{frontdoor, make, runner::make_run_record, slack},
    state::AppState,
};

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ScheduledRoutine {
    pub id: String,
    pub name: String,
    pub description: String,
    /// `skill` | `prompt` | `make` | `slack` | `frontdoor`
    pub kind: String,
    pub skill_id: Option<String>,
    pub prompt: String,
    pub make_source: Option<String>,
    pub make_target: Option<String>,
    pub project_id: Option<String>,
    pub engine: String,
    pub permission_mode: String,
    pub schedule_preset: String,
    pub cron_expr: String,
    pub enabled: i64,
    pub builtin: i64,
    pub last_run_at: Option<String>,
    pub last_run_id: Option<String>,
    pub last_status: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// kind=slack: template to send (its `ai_skill_id` drafts the body when set).
    pub slack_template_id: Option<String>,
    /// kind=slack: recipient override (default: the template's recipient).
    pub slack_recipient_id: Option<String>,
    pub slack_recipient_label: Option<String>,
    /// `<endpoint>/<model>` for engines with model choice (opencode).
    #[sqlx(default)]
    pub model: Option<String>,
    #[sqlx(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScheduledRoutineView {
    #[serde(flatten)]
    pub record: ScheduledRoutine,
    pub next_run_at: Option<String>,
}

pub fn with_next_run(record: ScheduledRoutine, now: DateTime<Local>) -> ScheduledRoutineView {
    let next_run_at = if record.enabled > 0 {
        next_run_after(&record.cron_expr, now).map(|dt| dt.to_rfc3339())
    } else {
        None
    };
    ScheduledRoutineView {
        record,
        next_run_at,
    }
}

/// Validates a 5-field cron expression (`min hour dom month dow`).
pub fn validate_cron(expr: &str) -> anyhow::Result<()> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        bail!("Cron expression must have 5 fields (min hour dom month dow)");
    }
    parse_field(parts[0], 0, 59)?;
    parse_field(parts[1], 0, 23)?;
    parse_field(parts[2], 1, 31)?;
    parse_field(parts[3], 1, 12)?;
    parse_field(parts[4], 0, 7)?;
    Ok(())
}

fn parse_field(field: &str, min: u32, max: u32) -> anyhow::Result<Vec<u32>> {
    let mut vals = Vec::new();
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            bail!("Empty cron field segment");
        }
        let (range_part, step) = if let Some((l, r)) = part.split_once('/') {
            let s: u32 = r
                .parse()
                .map_err(|_| anyhow!("Invalid cron step '{r}'"))?;
            if s == 0 {
                bail!("Cron step cannot be 0");
            }
            (l, s)
        } else {
            (part, 1)
        };

        let (start, end) = if range_part == "*" {
            (min, max)
        } else if let Some((a, b)) = range_part.split_once('-') {
            let sa: u32 = a
                .parse()
                .map_err(|_| anyhow!("Invalid cron bound '{a}'"))?;
            let eb: u32 = b
                .parse()
                .map_err(|_| anyhow!("Invalid cron bound '{b}'"))?;
            if sa < min || eb > max || sa > eb {
                bail!("Cron range {sa}-{eb} out of bounds {min}-{max}");
            }
            (sa, eb)
        } else {
            let v: u32 = range_part
                .parse()
                .map_err(|_| anyhow!("Invalid cron value '{range_part}'"))?;
            if v < min || v > max {
                bail!("Cron value {v} out of bounds {min}-{max}");
            }
            (v, v)
        };

        let mut cur = start;
        while cur <= end {
            vals.push(cur);
            cur += step;
        }
    }
    if vals.is_empty() {
        bail!("Cron field matched no values");
    }
    Ok(vals)
}

pub fn cron_matches(expr: &str, dt: &DateTime<Local>) -> bool {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return false;
    }
    let Ok(mins) = parse_field(parts[0], 0, 59) else { return false };
    let Ok(hours) = parse_field(parts[1], 0, 23) else { return false };
    let Ok(doms) = parse_field(parts[2], 1, 31) else { return false };
    let Ok(months) = parse_field(parts[3], 1, 12) else { return false };
    let Ok(dows) = parse_field(parts[4], 0, 7) else { return false };

    let dow = dt.weekday().num_days_from_sunday(); // 0=Sun..6=Sat
    let dow_match = dows.iter().any(|&d| (d % 7) == dow);

    mins.contains(&dt.minute())
        && hours.contains(&dt.hour())
        && doms.contains(&dt.day())
        && months.contains(&dt.month())
        && dow_match
}

/// Scans forward minute-by-minute (up to 45 days) for the next matching local timestamp.
pub fn next_run_after(expr: &str, from: DateTime<Local>) -> Option<DateTime<Local>> {
    validate_cron(expr).ok()?;
    let mut cur = from + chrono::Duration::minutes(1);
    cur = cur.with_second(0)?.with_nanosecond(0)?;
    // Up to 45 days = 64,800 minutes.
    for _ in 0..64_800 {
        if cron_matches(expr, &cur) {
            return Some(cur);
        }
        cur += chrono::Duration::minutes(1);
    }
    None
}

pub async fn ensure_seeded(pool: &SqlitePool) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    let builtins = [
        (
            "builtin:day-end-reconcile",
            "Day-End Reconcile",
            "Slack + GitHub activity into your worklog and board.",
            "blubird:day-end-reconcile",
            "",
            "weekdays",
            "30 18 * * 1-5",
        ),
        (
            "builtin:weekly-review",
            "Weekly Review",
            "Last week's deliveries and next week's plan ticket.",
            "blubird:weekly-review",
            "",
            "weekly",
            "0 17 * * 5",
        ),
        (
            "builtin:security-sweep",
            "Security Sweep",
            "Scan every repo of the product; one security issue per fix.",
            "blubird:security-sweep",
            "",
            "weekly",
            "30 9 * * 1",
        ),
        (
            "builtin:monthly-update",
            "Monthly Update",
            "Merged-to-master features as the all-hands update.",
            "workflow:monthly-update",
            "",
            "monthly",
            "0 10 1 * *",
        ),
        (
            "builtin:mine-pr-learnings",
            "Mine PR Learnings",
            "Recurring lessons from closed PRs into skill edits.",
            "blubird:skill-feedback",
            "reconcile",
            "weekly",
            "0 16 * * 5",
        ),
    ];

    for (id, name, desc, skill_id, prompt, preset, cron_expr) in builtins {
        sqlx::query(
            "INSERT OR IGNORE INTO scheduled_routines
             (id, name, description, kind, skill_id, prompt, project_id, engine, permission_mode,
              schedule_preset, cron_expr, enabled, builtin, created_at, updated_at)
             VALUES (?, ?, ?, 'skill', ?, ?, NULL, 'claude', 'accept-edits', ?, ?, 0, 1, ?, ?)",
        )
        .bind(id)
        .bind(name)
        .bind(desc)
        .bind(skill_id)
        .bind(prompt)
        .bind(preset)
        .bind(cron_expr)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;
    }

    // Seed built-in Hermes front-door morning brief (disabled by default until toggled on).
    sqlx::query(
        "INSERT OR IGNORE INTO scheduled_routines
         (id, name, description, kind, skill_id, prompt, project_id, engine, permission_mode,
          schedule_preset, cron_expr, enabled, builtin, created_at, updated_at)
         VALUES ('builtin:morning-brief', 'Morning Brief (Front-door)',
                 'Daily Hermes front-door triage across open PRs, active runs, and tsk tasks.',
                 'frontdoor', NULL,
                 'Run my morning-brief: summarize open PRs, active or stuck runs, and today''s tsk tasks with Workbench deep links.',
                 NULL, 'hermes', 'accept-edits', 'weekdays', '0 9 * * 1-5', 0, 1, ?, ?)",
    )
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    // Seed the built-in Slack Sweep (disabled until toggled on); it fills the Slack page's action pane.
    use crate::services::slack_sweep as sweep;
    sqlx::query(
        "INSERT OR IGNORE INTO scheduled_routines
         (id, name, description, kind, skill_id, prompt, project_id, engine, permission_mode,
          schedule_preset, cron_expr, enabled, builtin, created_at, updated_at)
         VALUES (?, ?, ?, 'frontdoor', NULL, ?, NULL, 'hermes', 'accept-edits', 'cron', ?, 0, 1, ?, ?)",
    )
    .bind(sweep::SCHEDULE_ID)
    .bind(sweep::SCHEDULE_NAME)
    .bind(sweep::SCHEDULE_DESC)
    .bind(sweep::SCHEDULE_PROMPT)
    .bind(sweep::SCHEDULE_CRON)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(())
}

async fn is_previous_run_active(pool: &SqlitePool, last_run_id: Option<&str>) -> bool {
    let Some(rid) = last_run_id.filter(|s| !s.is_empty()) else {
        return false;
    };
    let row: Option<(String,)> = sqlx::query_as("SELECT status FROM runs WHERE id = ?")
        .bind(rid)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    matches!(
        row.as_ref().map(|(s,)| s.as_str()),
        Some("queued" | "running" | "waiting_for_input")
    )
}

pub async fn execute_schedule(
    state: &AppState,
    sched: &ScheduledRoutine,
    check_overlap: bool,
) -> anyhow::Result<String> {
    if sched.kind == "slack" {
        return execute_slack_schedule(state, sched).await;
    }
    if sched.kind == "frontdoor" {
        return execute_frontdoor_schedule(state, sched, check_overlap).await;
    }
    if check_overlap && sched.kind != "make" && is_previous_run_active(&state.pool, sched.last_run_id.as_deref()).await {
        tracing::info!(schedule = %sched.id, "Skipping scheduled routine: previous run still active");
        return Ok("skipped_overlap".to_string());
    }

    let now = Utc::now().to_rfc3339();

    if sched.kind == "make" {
        let source = sched
            .make_source
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("workbench");
        let target = sched
            .make_target
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Missing make_target"))?;

        let (source_name, dir) = if source == "workbench" {
            let wd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
            ("Workbench".to_string(), wd)
        } else {
            let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
                .bind(source)
                .fetch_optional(&state.pool)
                .await?
                .ok_or_else(|| anyhow!("Project not found for make_source '{source}'"))?;
            (proj.name, PathBuf::from(proj.path))
        };

        let state_dir = state
            .config
            .db_path
            .parent()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let job = make::start_job(&state_dir, source, &source_name, &dir, target).await?;
        sqlx::query(
            "UPDATE scheduled_routines SET last_run_at = ?, last_run_id = ?, last_status = 'started', updated_at = ? WHERE id = ?",
        )
        .bind(&now)
        .bind(&job.id)
        .bind(&now)
        .bind(&sched.id)
        .execute(&state.pool)
        .await?;
        return Ok(job.id);
    }

    // Skill or prompt run. The machine follows the project (default machine, else the hub's
    // checkout, else its only remote location); a folder that does not resolve keeps the old
    // behaviour (the run fails to start).
    let home = || dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).to_string_lossy().to_string();
    let mut run_host: Option<String> = None;
    let repo_path = if let Some(ref pid) = sched.project_id {
        let proj: Option<ProjectRecord> = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
            .bind(pid)
            .fetch_optional(&state.pool)
            .await?;
        match crate::routes::runs::resolve_launch_target(state, None, Some(pid), None, &sched.engine).await {
            Ok(t) => {
                run_host = t.host.map(|h| h.id);
                t.repo_path
            }
            Err(e) if proj.as_ref().is_some_and(crate::services::projects::is_remote_only) => {
                bail!("{e}")
            }
            Err(_) => proj.map(|p| p.path).unwrap_or_else(home),
        }
    } else {
        home()
    };

    let full_prompt = if let Some(skill_id) = sched.skill_id.as_deref().filter(|s| !s.is_empty()) {
        let skills = state.get_skills();
        if let Some(skill) = skills
            .into_iter()
            .find(|s| s.id == skill_id || s.command == skill_id)
        {
            if sched.prompt.trim().is_empty() {
                skill.command
            } else if sched.prompt.trim().starts_with('/') {
                sched.prompt.clone()
            } else {
                format!("{} {}", skill.command, sched.prompt.trim())
            }
        } else if !sched.prompt.trim().is_empty() {
            sched.prompt.clone()
        } else {
            format!("/{skill_id}")
        }
    } else {
        sched.prompt.clone()
    };

    let mut record = make_run_record(
        sched.project_id.clone(),
        repo_path,
        sched.skill_id.clone(),
        format!("[Scheduled] {}", sched.name),
        full_prompt,
        sched.engine.clone(),
        sched.permission_mode.clone(),
        None,
        None,
        None,
        false,
    );
    record.model = sched.model.clone().filter(|m| !m.trim().is_empty());
    record.effort = sched.effort.clone().filter(|m| !m.trim().is_empty());
    record.host_id = run_host;

    let saved = state.runner.create_and_maybe_start(record, true).await?;
    sqlx::query(
        "UPDATE scheduled_routines SET last_run_at = ?, last_run_id = ?, last_status = 'started', updated_at = ? WHERE id = ?",
    )
    .bind(&now)
    .bind(&saved.id)
    .bind(&now)
    .bind(&sched.id)
    .execute(&state.pool)
    .await?;

    Ok(saved.id)
}

/// kind=frontdoor: opens a new front-door chat (Hermes by default) and runs `prompt`.
async fn execute_frontdoor_schedule(
    state: &AppState,
    sched: &ScheduledRoutine,
    check_overlap: bool,
) -> anyhow::Result<String> {
    if check_overlap && is_previous_run_active(&state.pool, sched.last_run_id.as_deref()).await {
        tracing::info!(schedule = %sched.id, "Skipping scheduled front-door routine: previous chat still active");
        return Ok("skipped_overlap".to_string());
    }
    let prompt = sched.prompt.trim();
    if prompt.is_empty() {
        bail!("Front-door schedule requires a non-empty prompt");
    }
    let engine = match sched.engine.trim() {
        "claude" => "claude",
        _ => "hermes",
    };
    let chat = frontdoor::create_chat(state, prompt, Some(engine), None, None, Vec::new())
        .await
        .map_err(|e| anyhow!("Front-door chat failed: {e}"))?;
    let title = format!("[Scheduled] {}", sched.name);
    let _ = sqlx::query("UPDATE runs SET title = ? WHERE id = ?")
        .bind(&title)
        .bind(&chat.id)
        .execute(&state.pool)
        .await;
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE scheduled_routines SET last_run_at = ?, last_run_id = ?, last_status = 'started', updated_at = ? WHERE id = ?",
    )
    .bind(&now)
    .bind(&chat.id)
    .bind(&now)
    .bind(&sched.id)
    .execute(&state.pool)
    .await?;
    Ok(chat.id)
}

/// kind=slack: build the body (template + {{date}}, AI-drafted when the template has a skill,
/// or `prompt` as a literal body when it holds no placeholders) and send it once.
/// The request id is per schedule per minute, so a double tick never double-posts.
async fn execute_slack_schedule(state: &AppState, sched: &ScheduledRoutine) -> anyhow::Result<String> {
    let tpl: Option<SlackTemplateRecord> = match sched.slack_template_id.as_deref().filter(|s| !s.is_empty()) {
        Some(tid) => Some(
            sqlx::query_as("SELECT * FROM slack_templates WHERE id = ?")
                .bind(tid)
                .fetch_optional(&state.pool)
                .await?
                .ok_or_else(|| anyhow!("Slack template '{tid}' not found"))?,
        ),
        None => None,
    };
    let recipient_id = sched
        .slack_recipient_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| tpl.as_ref().map(|t| t.recipient_id.clone()).filter(|s| !s.trim().is_empty()))
        .ok_or_else(|| anyhow!("No Slack recipient: set one on the schedule or its template"))?;
    let recipient_label = sched
        .slack_recipient_label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| tpl.as_ref().map(|t| t.recipient_label.clone()).filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| recipient_id.clone());

    let today = Local::now().format("%-d %B %Y").to_string();
    let extra = sched.prompt.trim();
    let body = match &tpl {
        Some(t) if t.ai_skill_id.as_deref().is_some_and(|s| !s.trim().is_empty()) => {
            let command = crate::routes::slack::resolve_skill_command(state, t.ai_skill_id.as_deref().unwrap_or(""));
            slack::draft_with_skill(&command, &t.body_template, extra, &today).await?
        }
        Some(t) => {
            // `prompt` may carry JSON vars for the template's placeholders.
            let vars = serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(extra).unwrap_or_default();
            crate::mcp::exec::fill_template(&t.body_template, &vars, &today).map_err(|e| anyhow!(e))?
        }
        None if !extra.is_empty() => extra.replace("{{date}}", &today),
        None => bail!("Slack schedule needs a template or a message body"),
    };

    let request_id = format!("sched:{}:{}", sched.id, Local::now().format("%Y-%m-%dT%H:%M"));
    let log = state
        .slack
        .send_once(&state.pool, Some(request_id), sched.slack_template_id.clone(), recipient_id, recipient_label, body, None)
        .await?;
    let now = Utc::now().to_rfc3339();
    let status = if log.status == "sent" { "sent".to_string() } else { format!("failed: {}", log.error_text.clone().unwrap_or_default()) };
    sqlx::query("UPDATE scheduled_routines SET last_run_at = ?, last_run_id = ?, last_status = ?, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&log.id)
        .bind(&status)
        .bind(&now)
        .bind(&sched.id)
        .execute(&state.pool)
        .await?;
    if log.status != "sent" {
        bail!("Slack send failed: {}", log.error_text.unwrap_or_default());
    }
    Ok(log.id)
}

pub fn spawn_scheduler_loop(state: AppState) {
    tokio::spawn(async move {
        if let Err(e) = ensure_seeded(&state.pool).await {
            tracing::warn!("Failed to seed scheduled routines: {e}");
        }
        let mut last_minute_key = String::new();
        loop {
            let now = Local::now();
            let minute_key = now.format("%Y-%m-%d %H:%M").to_string();
            if minute_key != last_minute_key {
                last_minute_key = minute_key;
                if let Ok(enabled) = sqlx::query_as::<_, ScheduledRoutine>(
                    "SELECT * FROM scheduled_routines WHERE enabled = 1",
                )
                .fetch_all(&state.pool)
                .await
                {
                    for sched in enabled {
                        if cron_matches(&sched.cron_expr, &now) {
                            let st = state.clone();
                            tokio::spawn(async move {
                                if let Err(e) = execute_schedule(&st, &sched, true).await {
                                    tracing::warn!(schedule = %sched.id, "Scheduled routine failed: {e}");
                                    let _ = sqlx::query(
                                        "UPDATE scheduled_routines SET last_status = ? WHERE id = ?",
                                    )
                                    .bind(format!("error: {e}"))
                                    .bind(&sched.id)
                                    .execute(&st.pool)
                                    .await;
                                }
                            });
                        }
                    }
                }
            }
            if let Err(e) = crate::services::slack_ops::deliver_due(&state).await {
                tracing::warn!("Slack send-later delivery failed: {e}");
            }
            tokio::time::sleep(Duration::from_secs(20)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::RunRecord;
    use chrono::TimeZone;

    #[test]
    fn cron_matcher_handles_presets_and_steps() {
        validate_cron("30 18 * * 1-5").unwrap();
        validate_cron("*/15 9-17 * * 1,3,5").unwrap();
        assert!(validate_cron("61 * * * *").is_err());

        // 2026-12-14 is a Monday (dow=1)
        let mon_1830 = Local.with_ymd_and_hms(2026, 12, 14, 18, 30, 0).unwrap();
        assert!(cron_matches("30 18 * * 1-5", &mon_1830));
        assert!(!cron_matches("31 18 * * 1-5", &mon_1830));

        // 2026-12-12 is a Saturday (dow=6)
        let sat_1830 = Local.with_ymd_and_hms(2026, 12, 12, 18, 30, 0).unwrap();
        assert!(!cron_matches("30 18 * * 1-5", &sat_1830));

        let next = next_run_after("30 18 * * 1-5", sat_1830).unwrap();
        assert_eq!(next.hour(), 18);
        assert_eq!(next.minute(), 30);
        assert_eq!(next.weekday().num_days_from_monday(), 0); // Monday
    }

    #[tokio::test]
    async fn prompt_schedule_starts_as_fresh_run_without_resume_error() {
        use crate::{
            config::AppConfig,
            db::init_pool,
            services::runner::RunManager,
        };
        use tempfile::TempDir;

        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("sched.db");
        let pool = init_pool(&db_path).await.unwrap();
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 14173,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: None,
        };
        let mut state = AppState::new(cfg, pool.clone());
        // Detach PTY so open_terminal_with runs through the fresh-vs-resume decision
        // and stops right before spawning an external process.
        state.runner = RunManager::new(pool.clone());

        let sched = ScheduledRoutine {
            id: "sched-prompt-fresh".to_string(),
            name: "Security Check".to_string(),
            description: String::new(),
            kind: "prompt".to_string(),
            skill_id: None,
            prompt: "Run security audit".to_string(),
            make_source: None,
            make_target: None,
            project_id: None,
            engine: "claude".to_string(),
            permission_mode: "bypass".to_string(),
            schedule_preset: "daily".to_string(),
            cron_expr: "45 23 * * *".to_string(),
            enabled: 1,
            builtin: 0,
            last_run_at: None,
            last_run_id: None,
            last_status: None,
            created_at: "2026-12-13T00:00:00Z".to_string(),
            updated_at: "2026-12-13T00:00:00Z".to_string(),
            slack_template_id: None,
            slack_recipient_id: None,
            slack_recipient_label: None,
            model: None,
            effort: None,
        };

        let err = execute_schedule(&state, &sched, false)
            .await
            .expect_err("detached PTY should fail at launch, not succeed");
        let msg = err.to_string();
        assert!(
            msg.contains("terminal backend not available"),
            "expected fresh run to reach PTY launch, instead got: {msg}"
        );

        let saved: RunRecord = sqlx::query_as("SELECT * FROM runs ORDER BY created_at DESC LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(
            saved.started_at.is_none(),
            "scheduled run must be created with started_at = None so open_terminal_with treats it as fresh"
        );
    }
}
