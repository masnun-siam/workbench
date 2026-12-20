use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    error::{AppError, AppResult},
    models::ProjectRecord,
    services::{
        jev, task_reminders, tsk,
        vibexp::{self, VibexpStatus},
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct TskListQuery {
    pub scope: Option<String>,
    pub project: Option<String>,
    pub thread: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TskAddReq {
    pub title: String,
    pub notes: Option<String>,
    pub project: Option<String>,
    pub desk: Option<bool>,
    pub thread: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TskStatusReq {
    pub status: String,
    #[serde(flatten)]
    pub opts: tsk::StatusOpts,
}

#[derive(Debug, Deserialize)]
pub struct TskReplyReq {
    pub text: String,
    #[serde(default)]
    pub send: bool,
    /// Also close the block / review: set the task back to started (without dispatching).
    #[serde(default)]
    pub resume: bool,
}

#[derive(Debug, Deserialize)]
pub struct TskCheckReq {
    pub n: u32,
    pub state: String,
}

#[derive(Debug, Deserialize)]
pub struct TskDispatchReq {
    #[serde(default)]
    pub again: bool,
    pub base: Option<String>,
    /// tsk creates a worktree: local-only. Any machine but `local` is refused.
    pub host: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TskStepReq {
    pub action: String, // "add" | "toggle"
    pub value: String,
}

pub async fn list_tsk_tasks(Query(q): Query<TskListQuery>) -> AppResult<Json<Vec<Value>>> {
    let scope = q.scope.as_deref().unwrap_or("all");
    let tasks = tsk::list_tasks_filtered(scope, q.project.as_deref(), q.thread.as_deref())
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(tasks))
}

pub async fn create_tsk_task(Json(req): Json<TskAddReq>) -> AppResult<Json<Value>> {
    if req.title.trim().is_empty() {
        return Err(AppError::BadRequest("Task title cannot be empty".to_string()));
    }
    let created = tsk::add_task(
        &req.title,
        req.notes.as_deref(),
        req.project.as_deref(),
        req.desk.unwrap_or(false),
        req.thread.as_deref(),
    )
    .await
    .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(created))
}

#[derive(Debug, Deserialize)]
pub struct TskSuggestReq {
    pub title: String,
    pub notes: Option<String>,
}

/// jev suggestions for the create form: project and existing thread. Fails soft: `{"suggestion": null}`.
pub async fn suggest_tsk_task(State(state): State<AppState>, Json(req): Json<TskSuggestReq>) -> AppResult<Json<Value>> {
    if req.title.trim().len() < 3 {
        return Ok(Json(serde_json::json!({ "suggestion": null })));
    }
    let projects: Vec<(String, String)> =
        sqlx::query_as("SELECT name, path FROM projects WHERE kind = 'repo' ORDER BY name COLLATE NOCASE")
            .fetch_all(&state.pool)
            .await?;
    let threads: Vec<String> = tsk::list_tasks_filtered("all", None, None)
        .await
        .unwrap_or_default()
        .iter()
        .filter_map(|t| t.get("thread").and_then(Value::as_str).map(str::to_string))
        .collect();
    let suggestion = tsk::suggest(&state.pool, &req.title, req.notes.as_deref(), &projects, &threads).await;
    Ok(Json(serde_json::json!({ "suggestion": suggestion })))
}

pub async fn update_tsk_status(
    Path(id): Path<String>,
    Json(req): Json<TskStatusReq>,
) -> AppResult<Json<Value>> {
    if id.trim().is_empty() {
        return Err(AppError::BadRequest("Task id cannot be empty".to_string()));
    }
    if req.status.trim().is_empty() {
        return Err(AppError::BadRequest("Status cannot be empty".to_string()));
    }
    let out = tsk::set_status(&id, &req.status, &req.opts).await.map_err(tsk_err)?;
    Ok(Json(serde_json::json!({ "ok": true, "output": out })))
}

/// tsk refusals (exit 1) are the user's to act on: surface them as 409 with tsk's message.
fn tsk_err(e: anyhow::Error) -> AppError {
    let msg = e.to_string();
    if msg.contains("unknown-task") {
        AppError::NotFound(msg)
    } else if msg.contains("No such file") || msg.contains("not found") {
        AppError::BadGateway(msg)
    } else {
        AppError::Conflict(msg)
    }
}

fn require_id(id: &str) -> AppResult<()> {
    if id.trim().is_empty() {
        return Err(AppError::BadRequest("Task id cannot be empty".to_string()));
    }
    Ok(())
}

pub async fn get_tsk_task(Path(id): Path<String>) -> AppResult<Json<Value>> {
    require_id(&id)?;
    Ok(Json(tsk::get_task(&id).await.map_err(tsk_err)?))
}

pub async fn reply_tsk_task(Path(id): Path<String>, Json(req): Json<TskReplyReq>) -> AppResult<Json<Value>> {
    require_id(&id)?;
    if req.text.trim().is_empty() {
        return Err(AppError::BadRequest("Reply cannot be empty".to_string()));
    }
    let out = tsk::reply(&id, &req.text, req.send).await.map_err(tsk_err)?;
    let mut resumed = None;
    if req.resume {
        resumed = Some(
            tsk::set_status(&id, "started", &tsk::StatusOpts::default())
                .await
                .map_err(tsk_err)?,
        );
    }
    Ok(Json(serde_json::json!({ "ok": true, "output": out, "resumed": resumed })))
}

pub async fn set_tsk_check(Path(id): Path<String>, Json(req): Json<TskCheckReq>) -> AppResult<Json<Value>> {
    require_id(&id)?;
    let out = tsk::set_check(&id, req.n, &req.state).await.map_err(tsk_err)?;
    Ok(Json(serde_json::json!({ "ok": true, "output": out })))
}

pub async fn dispatch_tsk_task(Path(id): Path<String>, Json(req): Json<TskDispatchReq>) -> AppResult<Json<Value>> {
    require_id(&id)?;
    crate::services::hosts::ensure_local_only(req.host.as_deref(), "tsk").map_err(AppError::BadRequest)?;
    let out = tsk::dispatch(&id, req.again, req.base.as_deref()).await.map_err(tsk_err)?;
    let task = tsk::get_task(&id).await.ok();
    Ok(Json(serde_json::json!({ "ok": true, "output": out, "task": task })))
}

pub async fn edit_tsk_task(Path(id): Path<String>, Json(req): Json<tsk::EditOpts>) -> AppResult<Json<Value>> {
    require_id(&id)?;
    let out = tsk::edit(&id, &req).await.map_err(tsk_err)?;
    Ok(Json(serde_json::json!({ "ok": true, "output": out })))
}

pub async fn update_tsk_step(
    Path(id): Path<String>,
    Json(req): Json<TskStepReq>,
) -> AppResult<Json<Value>> {
    if id.trim().is_empty() {
        return Err(AppError::BadRequest("Task id cannot be empty".to_string()));
    }
    if !matches!(req.action.as_str(), "add" | "toggle") {
        return Err(AppError::BadRequest(format!(
            "Invalid step action '{}': must be 'add' or 'toggle'",
            req.action
        )));
    }
    if req.value.trim().is_empty() {
        return Err(AppError::BadRequest("Step value cannot be empty".to_string()));
    }
    let res = tsk::manage_step(&id, &req.action, &req.value)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(res))
}

pub async fn get_vibexp_status(State(_state): State<AppState>) -> AppResult<Json<VibexpStatus>> {
    Ok(Json(vibexp::status().await))
}

fn vx_err(e: anyhow::Error) -> AppError {
    let msg = e.to_string();
    if msg.contains("unknown VibeXP kind") || msg.contains("cannot get") {
        AppError::BadRequest(msg)
    } else {
        AppError::BadGateway(msg)
    }
}

#[derive(Debug, Deserialize)]
pub struct VxScopeQuery {
    pub team: Option<String>,
    pub project: Option<String>,
    pub project_id: Option<String>,
    pub q: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub page: Option<u32>,
    pub limit: Option<u32>,
    pub refresh: Option<bool>,
}

fn team_of(q: &VxScopeQuery) -> AppResult<String> {
    q.team
        .clone()
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| AppError::BadRequest("team is required".to_string()))
}

pub async fn vibexp_teams() -> AppResult<Json<Value>> {
    Ok(Json(vibexp::teams().await.map_err(vx_err)?))
}

pub async fn vibexp_projects(Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    Ok(Json(vibexp::projects(&team_of(&q)?).await.map_err(vx_err)?))
}

/// The VibeXP team + project of a Workbench project, matched by its GitHub repo and cached.
pub async fn vibexp_scope(State(state): State<AppState>, Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    let pid = q
        .project_id
        .clone()
        .ok_or_else(|| AppError::BadRequest("project_id is required".to_string()))?;
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&pid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    if !q.refresh.unwrap_or(false) {
        if let (Some(t), Some(p)) = (&proj.vibexp_team_id, &proj.vibexp_project_id) {
            return Ok(Json(serde_json::json!({ "team_id": t, "project_id": p, "cached": true, "github_repo": proj.github_repo })));
        }
    }
    let Some(repo) = proj.github_repo.clone().filter(|r| !r.is_empty()) else {
        return Ok(Json(serde_json::json!({ "team_id": null, "project_id": null, "reason": "no-github-repo" })));
    };
    match vibexp::resolve_scope(&repo).await.map_err(vx_err)? {
        Some((t, p)) => {
            sqlx::query("UPDATE projects SET vibexp_team_id = ?, vibexp_project_id = ? WHERE id = ?")
                .bind(&t)
                .bind(&p)
                .bind(&pid)
                .execute(&state.pool)
                .await?;
            Ok(Json(serde_json::json!({ "team_id": t, "project_id": p, "cached": false, "github_repo": repo })))
        }
        None => Ok(Json(serde_json::json!({ "team_id": null, "project_id": null, "reason": "no-match", "github_repo": repo }))),
    }
}

#[derive(Debug, Deserialize)]
pub struct VxCreateProjectReq {
    pub project_id: String,
    pub team: String,
}

/// Creates the VibeXP project for a Workbench project (named after it, `git_url` = its GitHub
/// repo) in the chosen team, and caches it as the project's scope.
pub async fn vibexp_create_project(
    State(state): State<AppState>,
    Json(req): Json<VxCreateProjectReq>,
) -> AppResult<Json<Value>> {
    let team = req.team.trim();
    if team.is_empty() {
        return Err(AppError::BadRequest("team is required".to_string()));
    }
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&req.project_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;
    let repo = proj
        .github_repo
        .clone()
        .filter(|r| !r.is_empty())
        .ok_or_else(|| AppError::BadRequest("Project has no GitHub repo".to_string()))?;
    // Never create a second one: an existing match wins.
    let pid = match vibexp::resolve_scope(&repo).await.map_err(vx_err)? {
        Some((t, p)) => {
            sqlx::query("UPDATE projects SET vibexp_team_id = ?, vibexp_project_id = ? WHERE id = ?")
                .bind(&t)
                .bind(&p)
                .bind(&proj.id)
                .execute(&state.pool)
                .await?;
            return Ok(Json(serde_json::json!({ "team_id": t, "project_id": p, "created": false, "github_repo": repo })));
        }
        None => vibexp::create_project(team, &proj.name, &repo).await.map_err(vx_err)?,
    };
    sqlx::query("UPDATE projects SET vibexp_team_id = ?, vibexp_project_id = ? WHERE id = ?")
        .bind(team)
        .bind(&pid)
        .bind(&proj.id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "team_id": team, "project_id": pid, "created": true, "github_repo": repo })))
}

pub async fn vibexp_list(Path(kind): Path<String>, Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    let team = team_of(&q)?;
    Ok(Json(
        vibexp::list(&kind, &team, q.project.as_deref(), q.page.unwrap_or(1), q.limit.unwrap_or(25))
            .await
            .map_err(vx_err)?,
    ))
}

#[derive(Debug, Deserialize)]
pub struct DupeCheckReq {
    pub team: String,
    pub project: Option<String>,
    pub text: String,
    #[serde(alias = "type")]
    pub kind: Option<String>,
}

const DUPE_CANDIDATES: usize = 5;

fn candidate_text(it: &Value) -> String {
    let s = |k: &str| it.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let title = ["title", "name", "slug"].iter().map(|k| s(k)).find(|t| !t.is_empty()).unwrap_or_default();
    let body = ["text", "content", "body", "excerpt", "description"].iter().map(|k| s(k)).find(|t| !t.is_empty()).unwrap_or_default();
    let full = if title.is_empty() { body } else { format!("{title}\n{body}") };
    full.chars().take(700).collect()
}

/// One noul per candidate (`c0`, `c1`, …), all answered in a single jev request.
pub fn dupe_questions(n: usize) -> Value {
    let mut m = serde_json::Map::new();
    for i in 0..n {
        m.insert(
            format!("c{i}"),
            jev::noul(
                &format!(
                    "Does existing entry c{i} (in `candidates`) already cover `new_text`: the same fact, rule or decision? Say no if it is only on a related topic."
                ),
                Some("Same fact, rule or decision"),
                Some("Different or only loosely related"),
            ),
        );
    }
    Value::Object(m)
}

/// Attaches `p` to each candidate and sorts: scored ones first (highest p), unscored keep search order.
pub fn rank_candidates(items: Vec<Value>, answers: Option<&jev::Answers>) -> Vec<Value> {
    let mut out: Vec<(usize, Option<f64>, Value)> = items
        .into_iter()
        .enumerate()
        .map(|(i, mut it)| {
            let p = answers.and_then(|a| a.noul(&format!("c{i}")));
            it["p"] = p.map(Value::from).unwrap_or(Value::Null);
            (i, p, it)
        })
        .collect();
    out.sort_by(|a, b| match (a.1, b.1) {
        (Some(x), Some(y)) => y.partial_cmp(&x).unwrap_or(std::cmp::Ordering::Equal),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.0.cmp(&b.0),
    });
    out.into_iter().map(|x| x.2).collect()
}

/// Which existing VibeXP entries already cover a new text? Search, then one jev eval.
/// Without jev the candidates come back unscored (`p: null`, `jev: false`).
pub async fn vibexp_dupe_check(State(state): State<AppState>, Json(req): Json<DupeCheckReq>) -> AppResult<Json<Value>> {
    let team = req.team.trim().to_string();
    let text = req.text.trim().to_string();
    if team.is_empty() || text.is_empty() {
        return Err(AppError::BadRequest("team and text are required".to_string()));
    }
    let search_q: String = text.chars().take(500).collect();
    let found = vibexp::search(&team, req.project.as_deref(), &search_q, req.kind.as_deref(), DUPE_CANDIDATES as u32)
        .await
        .map_err(vx_err)?;
    let mut items: Vec<Value> = found["items"].as_array().cloned().unwrap_or_default();
    items.truncate(DUPE_CANDIDATES);
    if items.is_empty() {
        return Ok(Json(serde_json::json!({ "candidates": [], "jev": false })));
    }
    let cands: Vec<String> = items.iter().map(candidate_text).collect();
    let state_v = serde_json::json!({ "new_text": text, "candidates": cands });
    let answers = jev::eval(&state.pool, "vibexp.dupe_check", state_v, dupe_questions(items.len()), 3600).await.ok();
    let jev_used = answers.is_some();
    let ranked = rank_candidates(items, answers.as_ref());
    Ok(Json(serde_json::json!({ "candidates": ranked, "jev": jev_used })))
}

#[cfg(test)]
mod dupe_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ranks_by_p_with_unscored_last() {
        let items = vec![json!({"id": "a"}), json!({"id": "b"}), json!({"id": "c"})];
        let ans = jev::Answers(json!({"c0": {"noul": 0.2}, "c2": {"noul": 0.9}}));
        let r = rank_candidates(items.clone(), Some(&ans));
        let ids: Vec<&str> = r.iter().map(|v| v["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["c", "a", "b"]);
        assert!(r[2]["p"].is_null());
        let r = rank_candidates(items, None);
        assert_eq!(r[0]["id"], "a");
    }

    #[test]
    fn builds_one_question_per_candidate() {
        assert_eq!(dupe_questions(3).as_object().unwrap().len(), 3);
        let t = candidate_text(&json!({"title": "T", "content": "body"}));
        assert_eq!(t, "T\nbody");
    }
}

pub async fn vibexp_get(Path((kind, id)): Path<(String, String)>, Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    let team = team_of(&q)?;
    Ok(Json(vibexp::get(&kind, &team, q.project.as_deref(), &id).await.map_err(vx_err)?))
}

pub async fn vibexp_feed_items(Path(feed): Path<String>, Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    let team = team_of(&q)?;
    Ok(Json(vibexp::feed_items(&team, &feed).await.map_err(vx_err)?))
}

pub async fn vibexp_search(Query(q): Query<VxScopeQuery>) -> AppResult<Json<Value>> {
    let team = team_of(&q)?;
    let query = q.q.clone().filter(|s| !s.trim().is_empty()).ok_or_else(|| AppError::BadRequest("q is required".to_string()))?;
    Ok(Json(
        vibexp::search(&team, q.project.as_deref(), &query, q.kind.as_deref(), q.limit.unwrap_or(20))
            .await
            .map_err(vx_err)?,
    ))
}


// ---------- task reminders ----------

#[derive(Debug, Deserialize)]
pub struct TskRemindersQuery {
    /// Task number or UUID; omit for every reminder.
    pub task: Option<String>,
    /// Also return reminders already dismissed in the inbox.
    #[serde(default)]
    pub include_done: bool,
}

#[derive(Debug, Deserialize)]
pub struct TskReminderReq {
    /// Task number or UUID.
    pub task: String,
    /// RFC 3339 time, or an offset like `30m`, `2h`, `1d`.
    pub remind_at: String,
    pub note: Option<String>,
}

pub async fn list_tsk_reminders(
    State(state): State<AppState>,
    Query(q): Query<TskRemindersQuery>,
) -> AppResult<Json<Vec<task_reminders::Reminder>>> {
    let items = task_reminders::list(&state.pool, q.task.as_deref(), q.include_done)
        .await?;
    Ok(Json(items))
}

pub async fn create_tsk_reminder(
    State(state): State<AppState>,
    Json(req): Json<TskReminderReq>,
) -> AppResult<Json<task_reminders::Reminder>> {
    require_id(&req.task)?;
    let r = task_reminders::create(&state.pool, &req.task, &req.remind_at, req.note.as_deref())
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.contains("remind_at") {
                AppError::BadRequest(msg)
            } else {
                tsk_err(e)
            }
        })?;
    // A reminder set for "now" alerts on this refresh instead of the next tick.
    let _ = state.attention.refresh(&state.pool, false).await;
    Ok(Json(r))
}

pub async fn delete_tsk_reminder(State(state): State<AppState>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    let removed = task_reminders::delete(&state.pool, &id)
        .await?;
    if !removed {
        return Err(AppError::NotFound(format!("unknown reminder: {id}")));
    }
    let _ = state.attention.refresh(&state.pool, false).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}
