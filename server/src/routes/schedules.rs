use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{Local, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    services::scheduler::{self, ScheduledRoutine, ScheduledRoutineView},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct CreateScheduleReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    pub skill_id: Option<String>,
    #[serde(default)]
    pub prompt: String,
    pub make_source: Option<String>,
    pub make_target: Option<String>,
    pub project_id: Option<String>,
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default = "default_perm")]
    pub permission_mode: String,
    #[serde(default = "default_preset")]
    pub schedule_preset: String,
    pub cron_expr: String,
    #[serde(default)]
    pub enabled: bool,
    pub slack_template_id: Option<String>,
    pub slack_recipient_id: Option<String>,
    pub slack_recipient_label: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateScheduleReq {
    pub name: Option<String>,
    pub description: Option<String>,
    pub kind: Option<String>,
    pub skill_id: Option<String>,
    pub prompt: Option<String>,
    pub make_source: Option<String>,
    pub make_target: Option<String>,
    pub project_id: Option<Option<String>>,
    pub engine: Option<String>,
    pub permission_mode: Option<String>,
    pub schedule_preset: Option<String>,
    pub cron_expr: Option<String>,
    pub enabled: Option<bool>,
    pub slack_template_id: Option<String>,
    pub slack_recipient_id: Option<String>,
    pub slack_recipient_label: Option<String>,
}

fn default_kind() -> String {
    "skill".to_string()
}
fn default_engine() -> String {
    "claude".to_string()
}
fn default_perm() -> String {
    "accept-edits".to_string()
}
fn default_preset() -> String {
    "weekdays".to_string()
}

pub async fn list_schedules(State(state): State<AppState>) -> AppResult<Json<Vec<ScheduledRoutineView>>> {
    let _ = scheduler::ensure_seeded(&state.pool).await;
    let rows: Vec<ScheduledRoutine> = sqlx::query_as(
        "SELECT * FROM scheduled_routines ORDER BY builtin DESC, enabled DESC, name ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    let now = Local::now();
    Ok(Json(
        rows.into_iter()
            .map(|r| scheduler::with_next_run(r, now))
            .collect(),
    ))
}

pub async fn create_schedule(
    State(state): State<AppState>,
    Json(req): Json<CreateScheduleReq>,
) -> AppResult<Json<ScheduledRoutineView>> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Name is required".to_string()));
    }
    scheduler::validate_cron(&req.cron_expr)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let blank = |o: &Option<String>| o.as_deref().map(str::trim).unwrap_or("").is_empty();
    if req.kind == "slack" && blank(&req.slack_template_id) && req.prompt.trim().is_empty() {
        return Err(AppError::BadRequest("A Slack schedule needs a template or a message".to_string()));
    }
    if req.kind == "slack" && blank(&req.slack_template_id) && blank(&req.slack_recipient_id) {
        return Err(AppError::BadRequest("A Slack schedule without a template needs a recipient".to_string()));
    }
    if req.kind == "frontdoor" && req.prompt.trim().is_empty() {
        return Err(AppError::BadRequest("A front-door schedule needs a prompt".to_string()));
    }
    let opt = |o: &Option<String>| o.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO scheduled_routines
         (id, name, description, kind, skill_id, prompt, make_source, make_target, project_id,
          engine, permission_mode, schedule_preset, cron_expr, enabled, builtin, created_at, updated_at,
          slack_template_id, slack_recipient_id, slack_recipient_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(req.name.trim())
    .bind(req.description.trim())
    .bind(&req.kind)
    .bind(&req.skill_id)
    .bind(&req.prompt)
    .bind(&req.make_source)
    .bind(&req.make_target)
    .bind(&req.project_id)
    .bind(&req.engine)
    .bind(&req.permission_mode)
    .bind(&req.schedule_preset)
    .bind(req.cron_expr.trim())
    .bind(if req.enabled { 1i64 } else { 0i64 })
    .bind(&now)
    .bind(&now)
    .bind(opt(&req.slack_template_id))
    .bind(opt(&req.slack_recipient_id))
    .bind(opt(&req.slack_recipient_label))
    .execute(&state.pool)
    .await?;

    let saved: ScheduledRoutine =
        sqlx::query_as("SELECT * FROM scheduled_routines WHERE id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await?;
    Ok(Json(scheduler::with_next_run(saved, Local::now())))
}

pub async fn update_schedule(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpdateScheduleReq>,
) -> AppResult<Json<ScheduledRoutineView>> {
    let mut existing: ScheduledRoutine =
        sqlx::query_as("SELECT * FROM scheduled_routines WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Schedule not found".to_string()))?;

    if let Some(name) = req.name {
        existing.name = name.trim().to_string();
    }
    if let Some(desc) = req.description {
        existing.description = desc.trim().to_string();
    }
    if let Some(kind) = req.kind {
        existing.kind = kind;
    }
    if let Some(skill_id) = req.skill_id {
        existing.skill_id = if skill_id.is_empty() { None } else { Some(skill_id) };
    }
    if let Some(prompt) = req.prompt {
        existing.prompt = prompt;
    }
    if let Some(src) = req.make_source {
        existing.make_source = if src.is_empty() { None } else { Some(src) };
    }
    if let Some(tgt) = req.make_target {
        existing.make_target = if tgt.is_empty() { None } else { Some(tgt) };
    }
    if let Some(pid) = req.project_id {
        existing.project_id = pid.filter(|s| !s.is_empty());
    }
    if let Some(engine) = req.engine {
        existing.engine = engine;
    }
    if let Some(perm) = req.permission_mode {
        existing.permission_mode = perm;
    }
    if let Some(preset) = req.schedule_preset {
        existing.schedule_preset = preset;
    }
    if let Some(cron_expr) = req.cron_expr {
        scheduler::validate_cron(&cron_expr)
            .map_err(|e| AppError::BadRequest(e.to_string()))?;
        existing.cron_expr = cron_expr.trim().to_string();
    }
    let opt = |v: String| Some(v.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(v) = req.slack_template_id {
        existing.slack_template_id = opt(v);
    }
    if let Some(v) = req.slack_recipient_id {
        existing.slack_recipient_id = opt(v);
    }
    if let Some(v) = req.slack_recipient_label {
        existing.slack_recipient_label = opt(v);
    }
    if let Some(enabled) = req.enabled {
        existing.enabled = if enabled { 1 } else { 0 };
    }
    let now = Utc::now().to_rfc3339();
    existing.updated_at = now.clone();

    sqlx::query(
        "UPDATE scheduled_routines
         SET name = ?, description = ?, kind = ?, skill_id = ?, prompt = ?,
             make_source = ?, make_target = ?, project_id = ?, engine = ?,
             permission_mode = ?, schedule_preset = ?, cron_expr = ?,
             enabled = ?, updated_at = ?,
             slack_template_id = ?, slack_recipient_id = ?, slack_recipient_label = ?
         WHERE id = ?",
    )
    .bind(&existing.name)
    .bind(&existing.description)
    .bind(&existing.kind)
    .bind(&existing.skill_id)
    .bind(&existing.prompt)
    .bind(&existing.make_source)
    .bind(&existing.make_target)
    .bind(&existing.project_id)
    .bind(&existing.engine)
    .bind(&existing.permission_mode)
    .bind(&existing.schedule_preset)
    .bind(&existing.cron_expr)
    .bind(existing.enabled)
    .bind(&now)
    .bind(&existing.slack_template_id)
    .bind(&existing.slack_recipient_id)
    .bind(&existing.slack_recipient_label)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    Ok(Json(scheduler::with_next_run(existing, Local::now())))
}

pub async fn delete_schedule(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let existing: Option<ScheduledRoutine> =
        sqlx::query_as("SELECT * FROM scheduled_routines WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let Some(s) = existing else {
        return Err(AppError::NotFound("Schedule not found".to_string()));
    };
    if s.builtin > 0 {
        return Err(AppError::BadRequest(
            "Built-in routines cannot be deleted; disable them instead".to_string(),
        ));
    }
    sqlx::query("DELETE FROM scheduled_routines WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "deleted": true })))
}

pub async fn run_schedule_now(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let sched: ScheduledRoutine =
        sqlx::query_as("SELECT * FROM scheduled_routines WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound("Schedule not found".to_string()))?;

    let run_or_job_id = scheduler::execute_schedule(&state, &sched, false)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    Ok(Json(json!({ "ok": true, "id": run_or_job_id, "kind": sched.kind })))
}

#[cfg(test)]
mod repro_tests {
    use crate::{
        routes::tests::test_app,
        services::scheduler::{self, ScheduledRoutine},
    };

    fn minimal_routine() -> ScheduledRoutine {
        ScheduledRoutine {
            id: "sched-min".to_string(),
            name: "Min".to_string(),
            description: String::new(),
            kind: "prompt".to_string(),
            skill_id: None,
            prompt: "hi".to_string(),
            make_source: None,
            make_target: None,
            project_id: None,
            engine: "claude".to_string(),
            permission_mode: "accept-edits".to_string(),
            schedule_preset: "daily".to_string(),
            cron_expr: "0 0 * * *".to_string(),
            enabled: 0,
            builtin: 0,
            last_run_at: None,
            last_run_id: None,
            last_status: None,
            created_at: "2026-12-13T00:00:00Z".to_string(),
            updated_at: "2026-12-13T00:00:00Z".to_string(),
            slack_template_id: None,
            slack_recipient_id: None,
            slack_recipient_label: None,
        }
    }

    #[tokio::test]
    async fn run_now_prompt_schedule_repro() {
        let (_tmp, state, _app) = test_app(None).await;
        let sched = minimal_routine();
        let res = scheduler::execute_schedule(&state, &sched, false).await;
        assert!(res.is_ok(), "execute_schedule failed: {res:?}");
    }
}
