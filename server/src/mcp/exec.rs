//! Tool execution: maps a tool call onto the existing route handlers / services. The handlers
//! are plain async fns over `AppState`, so tools call them directly (never over HTTP).

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Map, Value};

use crate::{
    db,
    error::AppResult,
    models::{SlackTemplateRecord, WorkbenchSettings},
    routes::{attention, make, notes, ops, projects, prs, quick_notes, runs, schedules, skills, slack, system},
    services::{coordinator_proxy, himalaya::Himalaya, mail_templates as mail_tpl},
    state::AppState,
};

type R = Result<Value, String>;

const MAX_STRING: usize = 4000;
const MAX_ITEMS: usize = 40;

fn de<T: DeserializeOwned>(v: &Value) -> Result<T, String> {
    serde_json::from_value(v.clone()).map_err(|e| format!("invalid arguments: {e}"))
}

fn js<T: Serialize>(r: AppResult<Json<T>>) -> R {
    match r {
        Ok(Json(v)) => serde_json::to_value(v).map_err(|e| e.to_string()),
        Err(e) => Err(e.to_string()),
    }
}

fn str_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn req_str(args: &Value, key: &str) -> Result<String, String> {
    str_arg(args, key).ok_or_else(|| format!("'{key}' is required"))
}

fn req_int(args: &Value, key: &str) -> Result<i64, String> {
    args.get(key).and_then(Value::as_i64).ok_or_else(|| format!("'{key}' is required (integer)"))
}

/// Re-keys `args` so a tool-level field lands under the name a REST body expects.
fn with(args: &Value, from: &str, to: &str) -> Value {
    let mut m = args.as_object().cloned().unwrap_or_default();
    if let Some(v) = m.remove(from) {
        m.insert(to.to_string(), v);
    }
    Value::Object(m)
}

pub fn urlenc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn link_project(id: &str) -> String {
    format!("/?tab=projects&project={}", urlenc(id))
}
pub fn link_pr(project_id: &str, number: i64) -> String {
    format!("/?tab=pr-review&project={}&pr={number}", urlenc(project_id))
}
pub fn link_run(id: &str) -> String {
    format!("/?tab=runs&run={}", urlenc(id))
}
pub fn link_note(path: &str) -> String {
    format!("/?tab=notes&path={}", urlenc(path))
}
pub fn link_task(id: &str) -> String {
    format!("/?tab=tasks&task={}", urlenc(id))
}
pub fn link_quick_note(id: &str) -> String {
    format!("/?tab=quick-notes&note={}", urlenc(id))
}

/// Trims long strings and long arrays so tool output stays small.
pub fn compact(v: Value) -> Value {
    match v {
        Value::String(s) if s.chars().count() > MAX_STRING => {
            let total = s.chars().count();
            let head: String = s.chars().take(MAX_STRING).collect();
            Value::String(format!("{head}... [truncated, {total} chars total]"))
        }
        Value::Array(a) => {
            let total = a.len();
            let mut out: Vec<Value> = a.into_iter().take(MAX_ITEMS).map(compact).collect();
            if total > MAX_ITEMS {
                out.push(json!(format!("... {} more items omitted", total - MAX_ITEMS)));
            }
            Value::Array(out)
        }
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (k, compact(v))).collect()),
        other => other,
    }
}

fn add_links(v: &mut Value, f: impl Fn(&Map<String, Value>) -> Option<String>) {
    if let Value::Array(items) = v {
        for it in items {
            if let Value::Object(m) = it {
                if let Some(l) = f(m) {
                    m.insert("link".into(), json!(l));
                }
            }
        }
    }
}

pub async fn dispatch(state: &AppState, name: &str, args: &Value) -> R {
    let out = match name {
        // ---- read ----
        "projects_list" => {
            let mut v = js(projects::list_projects(State(state.clone())).await)?;
            add_links(&mut v, |m| m.get("id").and_then(Value::as_str).map(link_project));
            v
        }
        "project_get" => project_get(state, args).await?,
        "issues_list" => js(projects::project_issues(State(state.clone()), Path(req_str(args, "project_id")?), Query(de(args)?)).await)?,
        "issue_get" => {
            let pid = req_str(args, "project_id")?;
            let n = req_int(args, "number")?;
            js(prs::get_issue_detail(State(state.clone()), Path((pid, n)), Query(de(args)?)).await)?
        }
        "prs_list" => {
            let pid = req_str(args, "project_id")?;
            let mut v = js(projects::project_prs(State(state.clone()), Path(pid.clone()), Query(de(args)?)).await)?;
            add_links(&mut v, |m| m.get("number").and_then(Value::as_i64).map(|n| link_pr(&pid, n)));
            v
        }
        "pr_get" => {
            let pid = req_str(args, "project_id")?;
            let n = req_int(args, "number")?;
            let mut v = js(prs::get_pr_detail(State(state.clone()), Path((pid.clone(), n)), Query(de(args)?)).await)?;
            if let Value::Object(m) = &mut v {
                m.insert("link".into(), json!(link_pr(&pid, n)));
            }
            v
        }
        "runs_list" => runs_list(state, args).await?,
        "run_get" => run_get(state, args).await?,
        "make_list" => make_list(state, args).await?,
        "notes_find" => notes_find(state, args).await?,
        "notes_search" => {
            let p: crate::services::vault_rag::SearchParams = de(args)?;
            serde_json::to_value(crate::services::vault_rag::search(state, p).await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?
        }
        "notes_comments" => js(notes::list_comments(State(state.clone()), Query(de(args)?)).await)?,
        "slack_read" => match req_str(args, "mode")?.as_str() {
            "search" if str_arg(args, "kind").as_deref() == Some("messages") => {
                js(slack::search_slack_messages(State(state.clone()), Query(de(args)?)).await)?
            }
            "search" => js(slack::search_slack(State(state.clone()), Query(de(args)?)).await)?,
            "saved" => js(slack::list_saved(State(state.clone())).await)?,
            "transcript" => js(slack::get_transcript(Query(de(args)?)).await)?,
            "history" => js(slack::list_history(State(state.clone())).await)?,
            "scheduled" => js(slack::list_scheduled(State(state.clone())).await)?,
            "canvases" => js(slack::list_canvases(Query(de(args)?)).await)?,
            "canvas" => js(slack::get_canvas(axum::extract::Path(req_str(args, "id")?)).await)?,
            "channel" => js(slack::read_conversation(State(state.clone()), Query(de(args)?)).await)?,
            m => return Err(format!("unknown mode '{m}'")),
        },
        "slack_waiting" => {
            let hours = args.get("hours").and_then(Value::as_u64).unwrap_or(24);
            let include_fyi = args.get("include_fyi").and_then(Value::as_bool).unwrap_or(false);
            let report = state
                .slack
                .waiting(&state.pool, hours, include_fyi)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())?
        }
        "slack_templates_list" => match str_arg(args, "id") {
            Some(id) => {
                let t = crate::services::slack_templates::get_evaluated_template(&state.pool, &id)
                    .await
                    .map_err(|e| e.to_string())?;
                serde_json::to_value(t).map_err(|e| e.to_string())?
            }
            None => js(slack::list_templates(State(state.clone())).await)?,
        },
        "mail_templates_list" => match str_arg(args, "id") {
            Some(id) => serde_json::to_value(mail_tpl::get_template(&state.pool, &id).await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?,
            None => serde_json::to_value(mail_tpl::list_templates(&state.pool).await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?,
        },
        "vibexp_find" => vibexp_find(state, args).await?,
        "web_search" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(6) as usize;
            crate::services::web::search(&req_str(args, "query")?, limit).await?
        }
        "web_fetch" => {
            let start = args.get("start").and_then(Value::as_u64).unwrap_or(0) as usize;
            let max = args.get("max_chars").and_then(Value::as_u64).map(|n| n as usize).unwrap_or(crate::services::web::DEFAULT_FETCH_CHARS);
            crate::services::web::fetch(&req_str(args, "url")?, start, max).await?
        }
        "web_docs" => {
            let tokens = args.get("tokens").and_then(Value::as_u64).map(|n| n as usize);
            crate::services::web::docs(
                &req_str(args, "query")?,
                str_arg(args, "library").as_deref(),
                str_arg(args, "backend").as_deref(),
                tokens,
            )
            .await?
        }
        "web_code" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(5) as usize;
            let regex = args.get("regex").and_then(Value::as_bool).unwrap_or(false);
            crate::services::web::code(
                &req_str(args, "query")?,
                str_arg(args, "lang").as_deref(),
                str_arg(args, "repo").as_deref(),
                str_arg(args, "backend").as_deref(),
                regex,
                limit,
            )
            .await?
        }
        "tasks_list" => tasks_list(state, args).await?,
        "mail_read" => Himalaya::local()?.read(args).await?,
        "mail_organise" => Himalaya::local()?.organise(args).await?,
        "mail_templates_write" => mail_templates_write(state, args).await?,
        "mail_send" => Himalaya::local()?.send(args).await?,
        "coordinator_status" => json!({
            "runs": coordinator_runs_with_proxy(state).await?,
            "defaults": js(runs::coordinator_defaults().await)?,
            "batches": js(runs::list_batches(State(state.clone())).await)?,
        }),
        "skills_list" => match str_arg(args, "mode").as_deref().unwrap_or("list") {
            "list" => js(skills::list_skills(State(state.clone())).await)?,
            "get" => js(skills::get_skill(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            "meta" => js(skills::skills_meta().await)?,
            m => return Err(format!("unknown mode '{m}'")),
        },
        "meetings_list" => js(notes::list_meetings(State(state.clone()), Query(de(args)?)).await)?,
        "quick_notes_find" => quick_notes_find(state, args).await?,
        "attention_list" => {
            if args.get("refresh").and_then(Value::as_bool).unwrap_or(false) {
                js(attention::refresh_attention(State(state.clone())).await)?
            } else {
                js(attention::get_attention(State(state.clone()), Query(de(args)?)).await)?
            }
        }
        "schedules_list" => js(schedules::list_schedules(State(state.clone())).await)?,
        "workbench_info" => json!({
            "health": js(system::get_health(State(state.clone()), axum::extract::Query(system::HealthQuery { refresh: None })).await)?,
            "settings": js(system::get_settings(State(state.clone())).await)?,
            "github_viewer": js(prs::github_viewer().await).unwrap_or_else(|e| json!({ "error": e })),
            "pinned_actions": js(projects::list_pinned_actions(State(state.clone())).await)?,
            "agent_usage": crate::services::agent_usage::get(false).await,
            "agents": crate::services::adapters::infos(&crate::db::get_settings(&state.pool).await.map(|s| s.disabled_agents).unwrap_or_default()),
            "machines": machines_summary(state, args.get("refresh_machines").and_then(Value::as_bool).unwrap_or(false)).await?,
        }),
        // ---- local ----
        "notes_write" => notes_write(state, args).await?,
        "quick_notes_write" => quick_notes_write(state, args).await?,
        "tasks_update" => tasks_update(state, args).await?,
        "run_start" => run_start(state, args).await?,
        "run_control" => {
            let id = req_str(args, "run_id")?;
            match req_str(args, "action")?.as_str() {
                "reply" => js(runs::reply_run(State(state.clone()), Path(id), Json(de(args)?)).await)?,
                "cancel" => js(runs::cancel_run(State(state.clone()), Path(id)).await)?,
                "continue_with_engine" => js(
                    runs::continue_run_with_engine(State(state.clone()), Path(id), Json(de(args)?)).await,
                )?,
                a => return Err(format!("unknown action '{a}'")),
            }
        }
        "projects_scan" => match req_str(args, "action")?.as_str() {
            "scan" => {
                let body: projects::ScanReq = de(args)?;
                match str_arg(args, "host") {
                    // One machine's workspace roots only.
                    Some(h) if !h.eq_ignore_ascii_case("local") => {
                        js(crate::routes::hosts::scan_host(State(state.clone()), Path(h)).await)?
                    }
                    _ => js(projects::scan_projects(State(state.clone()), Some(Json(body))).await)?,
                }
            }
            "add" => js(projects::create_project(State(state.clone()), Json(de(args)?)).await)?,
            a => return Err(format!("unknown action '{a}'")),
        },
        "pr_rerun_failed" => {
            let (pid, n) = (req_str(args, "project_id")?, req_int(args, "number")?);
            js(prs::rerun_failed_checks(State(state.clone()), Path((pid, n)), Json(de(args)?)).await)?
        }
        "skills_refresh" => js(skills::refresh_skills(State(state.clone())).await)?,
        "attention_act" => match req_str(args, "action")?.as_str() {
            "dismiss" => js(attention::dismiss_attention(State(state.clone()), Json(de(args)?)).await)?,
            "snooze" => js(attention::snooze_attention(State(state.clone()), Json(de(args)?)).await)?,
            "restore" => js(attention::restore_attention(State(state.clone()), Json(de(args)?)).await)?,
            a => return Err(format!("unknown action '{a}'")),
        },
        "notify" => notify(state, args).await?,
        "slack_sweep_report" => slack_sweep_report(state, args).await?,
        "slack_templates_write" => slack_templates_write(state, args).await?,
        "slack_draft" => js(slack::draft_slack(State(state.clone()), Json(de(args)?)).await)?,
        "pinned_actions_update" => match req_str(args, "action")?.as_str() {
            "create" => {
                let mut a = args.clone();
                if a.get("permission_mode").is_none() {
                    let s = crate::db::get_settings(&state.pool).await.map_err(|e| e.to_string())?;
                    a["permission_mode"] = json!(s.default_permission_mode);
                }
                js(projects::create_pinned_action(State(state.clone()), Json(de(&a)?)).await)?
            }
            "delete" => js(projects::delete_pinned_action(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            a => return Err(format!("unknown action '{a}'")),
        },
        // ---- outward ----
        "pr_act" => pr_act(state, args).await?,
        "issue_act" => issue_act(state, args).await?,
        "vibexp_write" => vibexp_write(args).await?,
        "slack_send" if str_arg(args, "post_at").is_some() => {
            js(slack::schedule_slack(State(state.clone()), Json(de(args)?)).await)?
        }
        "slack_send" => {
            let mut a = args.clone();
            a["request_id"] = Value::Null;
            js(slack::send_slack(State(state.clone()), Json(de(&a)?)).await)?
        }
        "slack_message_act" => match req_str(args, "action")?.as_str() {
            "edit" => js(slack::edit_sent(State(state.clone()), Path(req_str(args, "id")?), Json(de(args)?)).await)?,
            "delete" => js(slack::delete_sent(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            "cancel_scheduled" => js(slack::cancel_scheduled(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            "mark_read" => js(slack::mark_read_slack(State(state.clone()), Json(de(args)?)).await)?,
            "save" => js(slack::add_saved(State(state.clone()), Json(de(args)?)).await)?,
            "complete_saved" => js(slack::complete_saved(State(state.clone()), Json(de(args)?)).await)?,
            a => return Err(format!("unknown action '{a}'")),
        },
        "slack_react" => js(slack::react_slack(State(state.clone()), Json(de(args)?)).await)?,
        "dispatch" => dispatch_tool(state, args).await?,
        "schedules_write" => match req_str(args, "action")?.as_str() {
            "create" => js(schedules::create_schedule(State(state.clone()), Json(de(args)?)).await)?,
            "update" => js(schedules::update_schedule(State(state.clone()), Path(req_str(args, "id")?), Json(de(args)?)).await)?,
            "delete" => js(schedules::delete_schedule(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            "run_now" => js(schedules::run_schedule_now(State(state.clone()), Path(req_str(args, "id")?)).await)?,
            a => return Err(format!("unknown action '{a}'")),
        },
        "coordinator_control" => coordinator_control(state, args).await?,
        "make_run" => js(make::run_target(State(state.clone()), Json(de(args)?)).await)?,
        "settings_update" => settings_update(state, args).await?,
        other => return Err(format!("unknown tool '{other}'")),
    };
    Ok(compact(out))
}

async fn get_template(state: &AppState, id: &str) -> Result<SlackTemplateRecord, String> {
    sqlx::query_as("SELECT * FROM slack_templates WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Slack template '{id}' not found"))
}

async fn mail_templates_write(state: &AppState, args: &Value) -> R {
    let action = req_str(args, "action")?;
    let fields = ["name", "category", "account", "to_addrs", "cc_addrs", "bcc_addrs", "subject", "body_template", "sort_order"];
    let ser = |r: Result<crate::models::MailTemplateRecord, crate::error::AppError>| -> R {
        serde_json::to_value(r.map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    };
    match action.as_str() {
        "create" => {
            let mut a = json!({});
            for k in fields {
                if let Some(v) = args.get(k) {
                    a[k] = v.clone();
                }
            }
            ser(mail_tpl::create_template(&state.pool, de(&a)?).await)
        }
        "update" => {
            // Partial update: fields not given keep their current value.
            let id = req_str(args, "id")?;
            let mut merged = serde_json::to_value(mail_tpl::get_template(&state.pool, &id).await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            for k in fields {
                if let Some(v) = args.get(k) {
                    merged[k] = v.clone();
                }
            }
            ser(mail_tpl::update_template(&state.pool, &id, de(&merged)?).await)
        }
        "delete" => {
            let id = req_str(args, "id")?;
            mail_tpl::get_template(&state.pool, &id).await.map_err(|e| e.to_string())?;
            mail_tpl::delete_template(&state.pool, &id).await.map_err(|e| e.to_string())?;
            Ok(json!({ "deleted": true }))
        }
        a => Err(format!("unknown action '{a}'")),
    }
}

async fn slack_templates_write(state: &AppState, args: &Value) -> R {
    let action = req_str(args, "action")?;
    if action == "create" {
        let mut a = args.clone();
        for k in ["category", "recipient_id", "recipient_label"] {
            if a.get(k).is_none() {
                a[k] = json!("");
            }
        }
        return js(slack::create_template(State(state.clone()), Json(de(&a)?)).await);
    }
    let id = req_str(args, "id")?;
    match action.as_str() {
        "update" => {
            // Partial update: fields not given keep their current value.
            let current = crate::services::slack_templates::get_evaluated_template(&state.pool, &id)
                .await
                .map_err(|e| e.to_string())?;
            let mut merged = serde_json::to_value(current).map_err(|e| e.to_string())?;
            for k in ["name", "category", "recipient_id", "recipient_label", "body_template", "ai_skill_id", "rules"] {
                if let Some(v) = args.get(k) {
                    merged[k] = v.clone();
                }
            }
            js(slack::update_template(State(state.clone()), Path(id), Json(de(&merged)?)).await)
        }
        "delete" => {
            get_template(state, &id).await?;
            js(slack::delete_template(State(state.clone()), Path(id)).await)
        }
        a => Err(format!("unknown action '{a}'")),
    }
}

/// Fills `{{key}}` placeholders from `vars`; `{{date}}` defaults to `today`. Errors on any left unfilled.
/// In a Block Kit (JSON) template the values are JSON-string-escaped so quotes and newlines
/// in them keep the blocks valid.
pub fn fill_template(body: &str, vars: &Map<String, Value>, today: &str) -> Result<String, String> {
    let is_blocks = crate::services::slack::parse_block_kit(body).is_some();
    let esc = |s: String| -> String {
        if is_blocks {
            let q = Value::String(s).to_string();
            q[1..q.len() - 1].to_string()
        } else {
            s
        }
    };
    let mut out = body.to_string();
    for (k, v) in vars {
        let val = match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        out = out.replace(&format!("{{{{{k}}}}}"), &esc(val));
    }
    out = out.replace("{{date}}", &esc(today.to_string()));
    let mut missing = Vec::new();
    let mut rest = out.as_str();
    while let Some(i) = rest.find("{{") {
        let Some(j) = rest[i + 2..].find("}}") else { break };
        missing.push(rest[i + 2..i + 2 + j].trim().to_string());
        rest = &rest[i + 2 + j + 2..];
    }
    if missing.is_empty() {
        Ok(out)
    } else {
        Err(format!("template placeholders without a value in 'vars': {}", missing.join(", ")))
    }
}

/// Normalizes a call's arguments before tiering and confirmation. For `slack_send` with a
/// `template_id` it fills the template into a concrete body and recipient, so the user confirms
/// the exact message, and a template edited after confirmation no longer matches the token.
pub async fn prepare(state: &AppState, name: &str, args: Value) -> Result<Value, String> {
    if name == "run_start" {
        return prepare_run_start(state, args).await;
    }
    if name == "mail_send" {
        return prepare_mail_send(state, args).await;
    }
    if name != "slack_send" {
        return Ok(args);
    }
    let mut a = args;
    if let Some(tid) = str_arg(&a, "template_id") {
        if str_arg(&a, "body").is_some() {
            return Err("pass either 'body' or 'template_id', not both".into());
        }
        let tpl = get_template(state, &tid).await?;
        let vars = a.get("vars").and_then(Value::as_object).cloned().unwrap_or_default();
        let today = chrono::Local::now().format("%-d %B %Y").to_string();
        a["body"] = json!(fill_template(&tpl.body_template, &vars, &today)?);
        if str_arg(&a, "recipient_id").is_none() {
            a["recipient_id"] = json!(tpl.recipient_id);
            if str_arg(&a, "recipient_label").is_none() && !tpl.recipient_label.trim().is_empty() {
                a["recipient_label"] = json!(tpl.recipient_label);
            }
        }
        a["template_id"] = json!(tid);
    }
    if let Value::Object(m) = &mut a {
        m.remove("vars");
    }
    if str_arg(&a, "recipient_id").is_none() {
        return Err("'recipient_id' is required (the template has no default recipient)".into());
    }
    if str_arg(&a, "body").is_none() {
        return Err("'body' or 'template_id' is required".into());
    }
    Ok(a)
}

/// `mail_send` with a `template_id`: fills the template into concrete to/cc/bcc/subject/body/account
/// so the confirmation card shows the final email. Arguments given explicitly win over the template.
async fn prepare_mail_send(state: &AppState, args: Value) -> Result<Value, String> {
    let mut a = args;
    let tid = str_arg(&a, "template_id");
    let vars = a.get("vars").and_then(Value::as_object).cloned().unwrap_or_default();
    if let Value::Object(m) = &mut a {
        m.remove("vars");
        m.remove("template_id");
    }
    let Some(tid) = tid else { return Ok(a) };
    let action = str_arg(&a, "action").unwrap_or_else(|| "send".into());
    if action != "send" {
        return Err("template_id only applies to action=send".into());
    }
    let tpl = mail_tpl::get_template(&state.pool, &tid).await.map_err(|e| e.to_string())?;
    let f = mail_tpl::fill_template_record(&tpl, &vars)?;
    a["action"] = json!(action);
    for (k, v) in [("to", f.to), ("cc", f.cc), ("bcc", f.bcc)] {
        if a.get(k).map_or(true, |x| x.is_null() || x.as_array().is_some_and(|l| l.is_empty()) || x.as_str().is_some_and(|s| s.trim().is_empty())) {
            a[k] = json!(v);
        }
    }
    if str_arg(&a, "subject").is_none() {
        a["subject"] = json!(f.subject);
    }
    if str_arg(&a, "body").is_none() {
        a["body"] = json!(f.body);
    }
    if str_arg(&a, "account").is_none() {
        if let Some(acc) = f.account {
            a["account"] = json!(acc);
        }
    }
    Ok(a)
}

async fn project_get(state: &AppState, args: &Value) -> R {
    let pid = req_str(args, "project_id")?;
    let proj: crate::models::ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(&pid)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Project not found".to_string())?;
    let git = js(projects::project_git_status(State(state.clone()), Path(pid.clone())).await)
        .unwrap_or_else(|e| json!({ "error": e }));
    let flow = js(projects::project_flow_context(State(state.clone()), Path(pid.clone())).await)
        .unwrap_or_else(|e| json!({ "error": e }));
    let locations = crate::services::hosts::locations_view(&state.pool, &proj).await;
    Ok(json!({
        "project": {
            "id": proj.id, "name": proj.name, "path": proj.path, "kind": proj.kind,
            "github_repo": proj.github_repo, "link": link_project(&pid),
            "default_host_id": proj.default_host_id, "locations": locations,
        },
        "git_status": git,
        "flow_context": flow,
    }))
}

/// Machines for `workbench_info`: the hub and every hc machine with state, parallel limit and a
/// health summary (tools present, Claude login).
async fn machines_summary(state: &AppState, refresh: bool) -> Result<Value, String> {
    use crate::services::hosts;
    let mut entries = hosts::sync_machines(&state.pool).await.map_err(|e| e.to_string())?;
    if refresh {
        for e in entries.iter().filter(|e| e.state == "connected" && e.record.enabled != 0) {
            hosts::refresh_health(&state.pool, &e.record, &e.state).await;
        }
        entries = hosts::sync_machines(&state.pool).await.map_err(|e| e.to_string())?;
    }
    let settings = crate::db::get_settings(&state.pool).await.map_err(|e| e.to_string())?;
    let mut out = vec![json!({ "id": "local", "name": "This machine", "state": "connected", "max_parallel": settings.max_parallel })];
    for e in &entries {
        let h = hosts::stored_health(&e.record);
        out.push(json!({
            "id": e.record.id, "name": e.record.name, "state": e.state, "enabled": e.record.enabled != 0,
            "max_parallel": e.record.max_parallel, "default_engine": e.record.default_engine, "os": e.record.os,
            "tools": h.as_ref().map(|h| json!(h.tools)), "claude_logged_in": h.as_ref().map(|h| h.claude_logged_in),
            "health_checked_at": h.as_ref().map(|h| h.checked_at.clone()),
        }));
    }
    Ok(Value::Array(out))
}

async fn runs_list(state: &AppState, args: &Value) -> R {
    let mut a = args.clone();
    let limit = a.get("limit").and_then(Value::as_i64).unwrap_or(20).clamp(1, 50);
    a["limit"] = json!(limit);
    let mut v = js(runs::list_runs(State(state.clone()), Query(de(&a)?)).await)?;
    add_links(&mut v, |m| m.get("id").and_then(Value::as_str).map(link_run));
    Ok(v)
}

async fn run_get(state: &AppState, args: &Value) -> R {
    let id = req_str(args, "run_id")?;
    let mut rec = js(runs::get_run(State(state.clone()), Path(id.clone())).await)?;
    let limit = args.get("events_limit").and_then(Value::as_i64).unwrap_or(15).clamp(1, 50);
    let mut events: Vec<crate::models::RunEventRecord> =
        sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq DESC LIMIT ?")
            .bind(&id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await
            .map_err(|e| e.to_string())?;
    events.reverse();
    let events: Vec<Value> = events
        .into_iter()
        .map(|e| {
            json!({
                "seq": e.seq, "type": e.event_type, "at": e.created_at,
                "payload": serde_json::from_str::<Value>(&e.payload_json).unwrap_or(Value::Null),
            })
        })
        .collect();
    if let Value::Object(m) = &mut rec {
        m.insert("link".into(), json!(link_run(&id)));
    }
    Ok(json!({ "run": rec, "recent_events": events }))
}

async fn make_list(state: &AppState, args: &Value) -> R {
    match req_str(args, "what")?.as_str() {
        "sources" => js(make::list_sources(State(state.clone())).await),
        "targets" => js(make::list_targets(State(state.clone()), Path(req_str(args, "source")?)).await),
        "jobs" => js(make::list_jobs(State(state.clone()), Query(de(args)?)).await),
        "job" => js(make::get_job(State(state.clone()), Path(req_str(args, "job_id")?)).await),
        w => Err(format!("unknown value '{w}' for 'what'")),
    }
}

async fn notes_find(state: &AppState, args: &Value) -> R {
    match req_str(args, "mode")?.as_str() {
        "tree" | "search" => {
            // The tool keeps the plain file listing: no envelope, content scope or folder.
            let mut q: notes::NotesTreeQuery = de(args)?;
            (q.envelope, q.scope, q.folder) = (None, None, None);
            let mut v = js(notes::list_notes_tree(State(state.clone()), Query(q)).await)?;
            add_links(&mut v, |m| m.get("path").and_then(Value::as_str).map(link_note));
            Ok(v)
        }
        "read" => {
            let mut v = js(notes::read_note_file(State(state.clone()), Query(de(args)?)).await)?;
            if let Some(p) = v.get("path").and_then(Value::as_str).map(link_note) {
                v["link"] = json!(p);
            }
            Ok(v)
        }
        m => Err(format!("unknown mode '{m}'")),
    }
}

async fn vibexp_find(state: &AppState, args: &Value) -> R {
    let q = || -> Result<Query<ops::VxScopeQuery>, String> { Ok(Query(de(args)?)) };
    match req_str(args, "mode")?.as_str() {
        "status" => js(ops::get_vibexp_status(State(state.clone())).await),
        "teams" => js(ops::vibexp_teams().await),
        "projects" => js(ops::vibexp_projects(q()?).await),
        "scope" => js(ops::vibexp_scope(State(state.clone()), q()?).await),
        "search" => js(ops::vibexp_search(q()?).await),
        "get" => js(ops::vibexp_get(Path((req_str(args, "kind")?, req_str(args, "id")?)), q()?).await),
        "list" => js(ops::vibexp_list(Path(req_str(args, "kind")?), q()?).await),
        "feed" => js(ops::vibexp_feed_items(Path(req_str(args, "feed")?), q()?).await),
        "dupe_check" => js(ops::vibexp_dupe_check(State(state.clone()), Json(de(args)?)).await),
        m => Err(format!("unknown mode '{m}'")),
    }
}

async fn tasks_list(state: &AppState, args: &Value) -> R {
    match req_str(args, "mode")?.as_str() {
        "reminders" => {
            let q = ops::TskRemindersQuery {
                task: str_arg(args, "id"),
                include_done: args.get("include_done").and_then(Value::as_bool).unwrap_or(false),
            };
            js(ops::list_tsk_reminders(State(state.clone()), Query(q)).await)
        }
        "list" => {
            let mut v = js(ops::list_tsk_tasks(Query(de(args)?)).await)?;
            add_links(&mut v, |m| m.get("id").and_then(Value::as_str).map(link_task));
            Ok(v)
        }
        "get" => js(ops::get_tsk_task(Path(req_str(args, "id")?)).await),
        "checks" => {
            let task = js(ops::get_tsk_task(Path(req_str(args, "id")?)).await)?;
            Ok(task.get("checks").cloned().unwrap_or(task))
        }
        m => Err(format!("unknown mode '{m}'")),
    }
}

async fn notes_write(state: &AppState, args: &Value) -> R {
    let st = || State(state.clone());
    match req_str(args, "action")?.as_str() {
        "write" => js(notes::write_note_file(st(), Json(de(args)?)).await),
        "move" => js(notes::move_note_file(st(), Json(de(args)?)).await),
        "comment_add" => js(notes::create_comment(st(), Json(de(&with(args, "path", "file_path"))?)).await),
        "comment_edit" => js(notes::update_comment(st(), Path(req_str(args, "comment_id")?), Json(de(args)?)).await),
        "comment_delete" => js(notes::delete_comment(st(), Path(req_str(args, "comment_id")?)).await),
        a => Err(format!("unknown action '{a}'")),
    }
}

async fn tasks_update(state: &AppState, args: &Value) -> R {
    let action = req_str(args, "action")?;
    if action == "create" {
        return js(ops::create_tsk_task(Json(de(args)?)).await);
    }
    if action == "unremind" {
        return js(ops::delete_tsk_reminder(State(state.clone()), Path(req_str(args, "reminder_id")?)).await);
    }
    let id = req_str(args, "id")?;
    match action.as_str() {
        "edit" => js(ops::edit_tsk_task(Path(id), Json(de(args)?)).await),
        "status" => js(ops::update_tsk_status(Path(id), Json(de(args)?)).await),
        "reply" => js(ops::reply_tsk_task(Path(id), Json(de(args)?)).await),
        "steps" => js(ops::update_tsk_step(Path(id), Json(de(&with(args, "step_action", "action"))?)).await),
        "check" => js(ops::set_tsk_check(Path(id), Json(de(args)?)).await),
        "remind" => {
            let req = ops::TskReminderReq { task: id, remind_at: req_str(args, "remind_at")?, note: str_arg(args, "note") };
            js(ops::create_tsk_reminder(State(state.clone()), Json(req)).await)
        }
        a => Err(format!("unknown action '{a}'")),
    }
}

/// Fills an omitted `permission_mode` with the Settings default, so the run starts in
/// that mode and the confirmation check (auto/bypass need one) sees the real mode.
/// `notify`: stores the notification, then refreshes the inbox so the alert goes out now.
/// `chat_id` is set by the pipeline from the calling front-door client, never by the model.
async fn notify(state: &AppState, args: &Value) -> R {
    let n = crate::services::attention::NewNotification {
        title: req_str(args, "title")?,
        body: str_arg(args, "body"),
        severity: str_arg(args, "severity"),
        chat_id: str_arg(args, "chat_id"),
        run_id: str_arg(args, "run_id"),
        project_id: str_arg(args, "project_id"),
        pr_number: args.get("number").and_then(Value::as_i64),
    };
    let (id, created) = crate::services::attention::create_notification(&state.pool, n)
        .await
        .map_err(|e| e.to_string())?;
    if let Err(e) = state.attention.refresh(&state.pool, false).await {
        tracing::debug!("attention refresh after notify failed: {e}");
    }
    Ok(json!({
        "ok": true,
        "key": format!("notify:{id}"),
        "status": if created { "sent" } else { "already_pending" },
    }))
}

/// `slack_sweep_report`: upserts the pane's items. `chat_id` is set by the pipeline from the
/// calling front-door client; other callers are refused.
async fn slack_sweep_report(state: &AppState, args: &Value) -> R {
    use crate::services::slack_sweep;
    let Some(chat_id) = str_arg(args, "chat_id") else {
        return Err("slack_sweep_report is only available to front-door chats".into());
    };
    let items = slack_sweep::parse_items(args.get("items"))?;
    let complete = args.get("complete").and_then(Value::as_bool).unwrap_or(false);
    let out = slack_sweep::report(&state.pool, items, complete, Some(&chat_id)).await?;
    if let Err(e) = state.attention.refresh(&state.pool, false).await {
        tracing::debug!("attention refresh after slack_sweep_report failed: {e}");
    }
    Ok(json!({ "ok": true, "added": out.added, "updated": out.updated, "reopened": out.reopened, "resolved": out.resolved, "link": "/?tab=slack" }))
}

async fn prepare_run_start(state: &AppState, args: Value) -> Result<Value, String> {
    let mut a = if args.is_object() { args } else { json!({}) };
    if str_arg(&a, "permission_mode").is_none() {
        let s = crate::db::get_settings(&state.pool).await.map_err(|e| e.to_string())?;
        a["permission_mode"] = json!(s.default_permission_mode);
    }
    Ok(a)
}

/// Permission modes a `run_start` call may use without confirmation.
pub fn run_permission_is_safe(mode: Option<&str>) -> bool {
    matches!(mode.map(str::trim), None | Some("") | Some("accept-edits") | Some("acceptEdits") | Some("plan"))
}

async fn run_start(state: &AppState, args: &Value) -> R {
    let mut a = args.clone();
    let mode = match str_arg(args, "permission_mode").as_deref() {
        // No mode given: use the default from Settings, like runs started in the UI.
        None => {
            if let Some(m) = a.as_object_mut() {
                m.remove("permission_mode");
            }
            ""
        }
        Some("accept-edits") | Some("acceptEdits") => "accept-edits",
        Some("plan") => "plan",
        Some("auto") => "auto",
        Some("bypass") | Some("bypassPermissions") | Some("yolo") => "bypass",
        Some(other) => return Err(format!("invalid permission_mode '{other}'")),
    };
    if !mode.is_empty() {
        a["permission_mode"] = json!(mode);
    }
    let v = js(runs::create_run(State(state.clone()), Json(de(&a)?)).await)?;
    let mut v = v;
    if let Some(id) = v.get("id").and_then(Value::as_str).map(link_run) {
        v["link"] = json!(id);
    }
    Ok(v)
}

async fn pr_act(state: &AppState, args: &Value) -> R {
    let pid = req_str(args, "project_id")?;
    let n = req_int(args, "number")?;
    let st = || State(state.clone());
    let p = Path((pid, n));
    match req_str(args, "action")?.as_str() {
        "merge" => {
            let mut a = args.clone();
            if a.get("method").is_none() {
                a["method"] = json!("squash");
            }
            js(prs::merge_pr(st(), p, Json(de(&a)?)).await)
        }
        "ready" => js(prs::set_pr_ready(st(), p, Json(de(args)?)).await),
        "review" => js(prs::submit_pr_review(st(), p, Json(de(args)?)).await),
        "comment" => js(prs::post_pr_comment(st(), p, Json(de(args)?)).await),
        "reply" => {
            let cid = req_int(args, "comment_id")?;
            js(prs::reply_pr_comment(st(), Path((p.0 .0, n, cid)), Json(de(args)?)).await)
        }
        "update_branch" => js(prs::update_pr_branch(st(), p, Json(de(args)?)).await),
        a => Err(format!("unknown action '{a}'")),
    }
}

async fn dispatch_tool(state: &AppState, args: &Value) -> R {
    match req_str(args, "kind")?.as_str() {
        "batch" => js(runs::dispatch_batch(State(state.clone()), Json(de(args)?)).await),
        "tsk" => js(ops::dispatch_tsk_task(Path(req_str(args, "task_id")?), Json(de(args)?)).await),
        "comments" => js(notes::dispatch_comments(State(state.clone()), Json(de(args)?)).await),
        k => Err(format!("unknown kind '{k}'")),
    }
}

/// Coordinator runs, each with a short summary of its proxy owner (state, decision and hold counts).
async fn coordinator_runs_with_proxy(state: &AppState) -> R {
    let mut runs = js(runs::list_coordinator_runs(State(state.clone())).await)?;
    if let Some(list) = runs.as_array_mut() {
        for run in list {
            let (Some(repo_dir), Some(id)) = (str_arg(run, "repo_dir"), str_arg(run, "id")) else { continue };
            let sum = coordinator_proxy::summary(state, &repo_dir, &id).await;
            run["proxy"] = serde_json::to_value(sum).map_err(|e| e.to_string())?;
        }
    }
    Ok(runs)
}

async fn coordinator_control(state: &AppState, args: &Value) -> R {
    let action = req_str(args, "action")?;
    if action == "create" {
        return js(runs::create_coordinator_run_with(state.clone(), de(args)?, coordinator_proxy::GRANT_TAG_MCP).await);
    }
    let path = Path((req_str(args, "repo_dir")?, req_str(args, "run_id")?));
    match action.as_str() {
        "pause" => {
            let body: runs::PauseCoordinatorReq = de(&json!({ "mode": "next" }))?;
            js(runs::pause_coordinator_run(path, Some(Json(body))).await)
        }
        "stop" => {
            let body: runs::PauseCoordinatorReq = de(&json!({ "mode": "all" }))?;
            js(runs::pause_coordinator_run(path, Some(Json(body))).await)
        }
        "resume" => {
            let body: runs::ResumeCoordinatorReq = de(args)?;
            js(runs::resume_coordinator_run(path, Some(Json(body))).await)
        }
        "settings" => {
            let patch = args.get("settings").ok_or("'settings' is required")?;
            js(runs::update_coordinator_settings(path, Json(de(patch)?)).await)
        }
        "issue_action" => {
            let p = Path((path.0 .0, path.0 .1, req_str(args, "issue")?));
            let body = json!({ "action": req_str(args, "issue_action")?, "gate": args.get("gate") });
            js(runs::coordinator_issue_action(p, Json(de(&body)?)).await)
        }
        "answer" => {
            let p = Path((path.0 .0, path.0 .1, req_str(args, "issue")?));
            js(runs::answer_coordinator_issue(p, Json(de(args)?)).await)
        }
        "agent_resolve" => js(runs::resolve_coordinator_agent(path, Json(de(args)?)).await),
        "attach_proxy" => js(runs::attach_proxy_with(state, &path.0 .0, &path.0 .1, coordinator_proxy::GRANT_TAG_MCP).await),
        "detach_proxy" => js(runs::detach_coordinator_proxy(State(state.clone()), path).await),
        a => Err(format!("unknown action '{a}'")),
    }
}

async fn settings_update(state: &AppState, args: &Value) -> R {
    let patch = args.get("settings").and_then(Value::as_object).ok_or("'settings' must be an object")?;
    let current = db::get_settings(&state.pool).await.map_err(|e| e.to_string())?;
    let mut merged = serde_json::to_value(&current).map_err(|e| e.to_string())?;
    if let Value::Object(m) = &mut merged {
        for (k, v) in patch {
            if k == "engine_defaults" {
                // Merged per engine: an engine not named keeps its default; null removes one.
                let mut defaults = m.get(k).and_then(Value::as_object).cloned().unwrap_or_default();
                for (engine, d) in v.as_object().ok_or("'engine_defaults' must be an object keyed by engine id")? {
                    if d.is_null() {
                        defaults.remove(engine);
                    } else {
                        defaults.insert(engine.clone(), d.clone());
                    }
                }
                m.insert(k.clone(), Value::Object(defaults));
            } else {
                m.insert(k.clone(), v.clone());
            }
        }
    }
    let new: WorkbenchSettings = de(&merged)?;
    js(system::update_settings(State(state.clone()), Json(new)).await)
}

/// "12" -> "#12"; a product run's "backend#12" stays as is.
fn issue_label(issue: &str) -> String {
    if issue.contains('#') { issue.to_string() } else { format!("#{issue}") }
}

/// A human sentence describing exactly what an outward call will do.
pub fn summarize(name: &str, args: &Value) -> String {
    let s = |k: &str| str_arg(args, k).unwrap_or_else(|| "?".to_string());
    let n = |k: &str| args.get(k).and_then(Value::as_i64).map(|v| v.to_string()).unwrap_or_else(|| "?".into());
    let clip = |t: String| if t.chars().count() > 160 { format!("{}...", t.chars().take(160).collect::<String>()) } else { t };
    match name {
        "pr_act" => {
            let target = format!("PR #{} of project {}", n("number"), s("project_id"));
            match s("action").as_str() {
                "merge" => format!(
                    "Merge {target} using {}{}",
                    str_arg(args, "method").unwrap_or_else(|| "squash".into()),
                    if args.get("delete_branch").and_then(Value::as_bool).unwrap_or(false) { " and delete the branch" } else { "" }
                ),
                "ready" => {
                    if args.get("ready").and_then(Value::as_bool).unwrap_or(true) {
                        format!("Mark {target} ready for review")
                    } else {
                        format!("Convert {target} to draft")
                    }
                }
                "review" => format!("Submit a {} review on {target}: \"{}\"", s("event"), clip(s("body"))),
                "comment" => format!("Post a comment on {target}: \"{}\"", clip(s("body"))),
                "reply" => format!("Reply to inline comment {} on {target}: \"{}\"", n("comment_id"), clip(s("body"))),
                "update_branch" => format!("Update the branch of {target} from its base"),
                a => format!("Run pr_act '{a}' on {target}"),
            }
        }
        "issue_act" => {
            let target = match args.get("number").and_then(Value::as_i64) {
                Some(num) => format!("issue #{num} of project {}", s("project_id")),
                None => format!("project {}", s("project_id")),
            };
            match s("action").as_str() {
                "create" => format!("Create GitHub issue in {target}: \"{}\"", clip(s("title"))),
                "comment" => format!("Post a comment on {target}: \"{}\"", clip(s("body"))),
                "close" => format!("Close {target}"),
                "reopen" => format!("Reopen {target}"),
                "edit" => format!("Edit {target}"),
                a => format!("Run issue_act '{a}' on {target}"),
            }
        }
        "vibexp_write" => match s("action").as_str() {
            "memory_create" => format!("Create VibeXP memory \"{}\": \"{}\"", clip(s("title")), clip(s("body"))),
            "memory_update" => format!("Update VibeXP memory {}", s("id")),
            "artifact_create" => format!("Create VibeXP artifact '{}' (\"{}\")", s("slug"), clip(s("title"))),
            "artifact_update" => format!("Update VibeXP artifact '{}'", s("slug")),
            "feed_post" => format!("Post to VibeXP feed {}: \"{}\"", s("feed"), clip(s("title"))),
            a => format!("Run vibexp_write '{a}'"),
        },
        "slack_send" => format!(
            "{} a Slack message to {}{}{}: \"{}\"",
            if str_arg(args, "post_at").is_some() { "Schedule" } else { "Send" },
            str_arg(args, "recipient_label").unwrap_or_else(|| s("recipient_id")),
            if str_arg(args, "thread_ts").is_some() { " (thread reply)" } else { "" },
            str_arg(args, "post_at").map(|t| format!(" for {t}")).unwrap_or_default(),
            clip(s("body"))
        ),
        "slack_message_act" => match s("action").as_str() {
            "edit" => format!("Edit sent Slack message {} to: \"{}\"", s("id"), clip(s("body"))),
            "delete" => format!("Delete sent Slack message {}", s("id")),
            "cancel_scheduled" => format!("Cancel send-later Slack message {}", s("id")),
            "mark_read" => format!("Mark Slack conversation {} read up to {}", s("channel"), s("ts")),
            "save" => format!("Save Slack message {} in {} to Later", s("ts"), s("channel")),
            "complete_saved" => format!("Complete Slack Later item {} in {}", s("ts"), s("channel")),
            a => format!("Run slack_message_act '{a}'"),
        },
        "mail_send" => {
            let to = args.get("to").map(|v| match v {
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
                other => other.as_str().unwrap_or("?").to_string(),
            }).unwrap_or_else(|| "?".into());
            let n_ids = args.get("ids").and_then(Value::as_array).map(Vec::len).unwrap_or_else(|| usize::from(str_arg(args, "id").is_some()));
            match s("action").as_str() {
                "send" => format!("Send email to {to}: \"{}\" — \"{}\"", clip(s("subject")), clip(s("body"))),
                "reply" => format!("Reply{} to email {}: \"{}\"", if args.get("all").and_then(Value::as_bool).unwrap_or(false) { " all" } else { "" }, s("id"), clip(s("body"))),
                "forward" => format!("Forward email {} to {to}: \"{}\"", s("id"), clip(s("body"))),
                "delete" => format!("Move {n_ids} email(s) to Trash"),
                a => format!("Run mail_send '{a}'"),
            }
        }
        "slack_react" => format!("React :{}: to Slack message {} in {}", s("emoji").trim_matches(':'), s("ts"), s("channel")),
        "dispatch" => match s("kind").as_str() {
            "batch" => format!(
                "Dispatch skill {} for {} issue(s) as a batch{}",
                s("skill_id"),
                args.get("issues").and_then(Value::as_array).map(Vec::len).unwrap_or(0),
                str_arg(args, "host").map(|h| format!(" on machine {h}")).unwrap_or_default()
            ),
            "tsk" => format!("Dispatch tsk task {}", s("task_id")),
            "comments" => format!("Dispatch an agent to revise {} from its open comments", s("file_path")),
            k => format!("Dispatch '{k}'"),
        },
        "schedules_write" => match s("action").as_str() {
            "create" => format!("Create {} schedule \"{}\" ({})", str_arg(args, "kind").unwrap_or_else(|| "skill".into()), s("name"), s("cron_expr")),
            "update" => format!("Update schedule {}", s("id")),
            "delete" => format!("Delete schedule {}", s("id")),
            "run_now" => format!("Run schedule {} immediately", s("id")),
            a => format!("Run schedules_write '{a}'"),
        },
        "coordinator_control" => match s("action").as_str() {
            "create" => format!(
                "Create a coordinator run for project {} from {}{}",
                s("project_id"),
                s("source"),
                if args.get("attach_proxy").and_then(Value::as_bool).unwrap_or(false) { ", with a proxy owner that answers its questions for you" } else { "" }
            ),
            "attach_proxy" => format!("Attach a proxy owner to coordinator run {}/{}: it answers the coordinator's questions on your behalf", s("repo_dir"), s("run_id")),
            "detach_proxy" => format!("Detach the proxy owner of coordinator run {}/{}", s("repo_dir"), s("run_id")),
            "settings" => format!(
                "Change settings of coordinator run {}/{}: {}",
                s("repo_dir"),
                s("run_id"),
                args.get("settings").map(|v| clip(v.to_string())).unwrap_or_else(|| "?".into())
            ),
            "issue_action" => format!(
                "Run '{}'{} on issue {} of coordinator run {}/{}",
                s("issue_action"),
                str_arg(args, "gate").map(|g| format!(" ({g})")).unwrap_or_default(),
                issue_label(&s("issue")),
                s("repo_dir"),
                s("run_id")
            ),
            "answer" => format!("Answer the open question of issue {} in coordinator run {}/{} as you: \"{}\"", issue_label(&s("issue")), s("repo_dir"), s("run_id"), clip(s("text"))),
            "agent_resolve" => format!(
                "Blocked agent {} in coordinator run {}/{}: {}{}",
                s("agent"),
                s("repo_dir"),
                s("run_id"),
                s("decision"),
                str_arg(args, "to").map(|t| format!(" to {t}")).unwrap_or_default()
            ),
            a => format!("{} coordinator run {}/{}", a, s("repo_dir"), s("run_id")),
        },
        "make_run" => format!("Run make target '{}' in source {}", s("target"), s("source")),
        "settings_update" => format!(
            "Change Workbench settings: {}",
            args.get("settings").and_then(Value::as_object).map(|m| m.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default()
        ),
        "run_start" => format!(
            "Start an agent run with permission mode '{}' in {}: \"{}\"",
            s("permission_mode"),
            str_arg(args, "repo_path").or_else(|| str_arg(args, "project_id")).unwrap_or_else(|| "home".into())
                + &str_arg(args, "host").map(|h| format!(" on machine {h}")).unwrap_or_default(),
            clip(s("prompt"))
        ),
        other => format!("Run {other}"),
    }
}

async fn quick_notes_find(state: &AppState, args: &Value) -> R {
    match str_arg(args, "mode").as_deref().unwrap_or("list") {
        "list" | "search" => {
            let mut a = args.clone();
            let limit = a.get("limit").and_then(Value::as_i64).unwrap_or(40).clamp(1, 100);
            a["limit"] = json!(limit);
            let mut v = js(quick_notes::list_quick_notes(State(state.clone()), Query(de(&a)?)).await)?;
            add_links(&mut v, |m| m.get("id").and_then(Value::as_str).map(link_quick_note));
            Ok(v)
        }
        "get" => {
            let id = req_str(args, "id")?;
            let mut v = js(quick_notes::get_quick_note(State(state.clone()), Path(id.clone())).await)?;
            if let Value::Object(m) = &mut v {
                m.insert("link".into(), json!(link_quick_note(&id)));
            }
            Ok(v)
        }
        "meta" => js(quick_notes::get_quick_notes_meta(State(state.clone())).await),
        m => Err(format!("unknown mode '{m}'")),
    }
}

async fn quick_notes_write(state: &AppState, args: &Value) -> R {
    match req_str(args, "action")?.as_str() {
        "create" => {
            let mut v = js(quick_notes::create_quick_note(State(state.clone()), Json(de(args)?)).await)?;
            if let Some(id) = v.get("id").and_then(Value::as_str).map(str::to_string) {
                if let Value::Object(m) = &mut v {
                    m.insert("link".into(), json!(link_quick_note(&id)));
                }
            }
            Ok(v)
        }
        "update" => {
            let id = req_str(args, "id")?;
            let body = with(args, "tags", "manual_tags");
            let mut v = js(quick_notes::update_quick_note(State(state.clone()), Path(id.clone()), Json(de(&body)?)).await)?;
            if let Value::Object(m) = &mut v {
                m.insert("link".into(), json!(link_quick_note(&id)));
            }
            Ok(v)
        }
        "append" => {
            let id = req_str(args, "id")?;
            let mut v = js(quick_notes::append_quick_note(State(state.clone()), Path(id.clone()), Json(de(args)?)).await)?;
            if let Value::Object(m) = &mut v {
                m.insert("link".into(), json!(link_quick_note(&id)));
            }
            Ok(v)
        }
        "archive" => {
            let id = req_str(args, "id")?;
            js(quick_notes::update_quick_note(
                State(state.clone()),
                Path(id),
                Json(crate::services::quick_notes::UpdateQuickNoteInput {
                    archived: Some(true),
                    pinned: Some(false),
                    ..Default::default()
                }),
            )
            .await)
        }
        "unarchive" => {
            let id = req_str(args, "id")?;
            js(quick_notes::update_quick_note(
                State(state.clone()),
                Path(id),
                Json(crate::services::quick_notes::UpdateQuickNoteInput {
                    archived: Some(false),
                    ..Default::default()
                }),
            )
            .await)
        }
        "trash" => {
            let id = req_str(args, "id")?;
            js(quick_notes::trash_quick_note(State(state.clone()), Path(id)).await)
        }
        "restore" => {
            let id = req_str(args, "id")?;
            js(quick_notes::restore_quick_note(State(state.clone()), Path(id)).await)
        }
        "toggle_checkbox" => {
            let id = req_str(args, "id")?;
            js(quick_notes::toggle_quick_note_checkbox(State(state.clone()), Path(id), Json(de(args)?)).await)
        }
        a => Err(format!("unknown action '{a}'")),
    }
}

fn str_vec(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

async fn issue_act(state: &AppState, args: &Value) -> R {
    let pid = req_str(args, "project_id")?;
    let repo = prs::resolve_github_repo(state, &pid, str_arg(args, "repo").as_deref())
        .await
        .map_err(|e| e.to_string())?;
    match req_str(args, "action")?.as_str() {
        "create" => {
            let title = req_str(args, "title")?;
            let body = args.get("body").and_then(Value::as_str).unwrap_or("");
            let labels = str_vec(args, "labels");
            crate::services::github::create_issue(&repo, &title, body, &labels)
                .await
                .map_err(|e| e.to_string())
        }
        "comment" => {
            let num = req_int(args, "number")?;
            let body = req_str(args, "body")?;
            crate::services::github::comment_issue(&repo, num, &body)
                .await
                .map_err(|e| e.to_string())
        }
        "close" => {
            let num = req_int(args, "number")?;
            crate::services::github::close_issue(&repo, num, str_arg(args, "body").as_deref())
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "number": num, "state": "closed" }))
        }
        "reopen" => {
            let num = req_int(args, "number")?;
            crate::services::github::reopen_issue(&repo, num, str_arg(args, "body").as_deref())
                .await
                .map_err(|e| e.to_string())
        }
        "edit" => {
            let num = req_int(args, "number")?;
            let add_labels = str_vec(args, "labels");
            let remove_labels = str_vec(args, "remove_labels");
            crate::services::github::edit_issue(
                &repo,
                num,
                str_arg(args, "title").as_deref(),
                args.get("body").and_then(Value::as_str),
                &add_labels,
                &remove_labels,
            )
            .await
            .map_err(|e| e.to_string())
        }
        a => Err(format!("unknown action '{a}'")),
    }
}

async fn vibexp_write(args: &Value) -> R {
    let team = req_str(args, "team")?;
    let project = str_arg(args, "project");
    let body = req_str(args, "body")?;
    let labels = str_vec(args, "labels");
    match req_str(args, "action")?.as_str() {
        "memory_create" => crate::services::vibexp::write_memory(
            None,
            &team,
            project.as_deref(),
            str_arg(args, "title").as_deref(),
            &body,
            &labels,
        )
        .await
        .map_err(|e| e.to_string()),
        "memory_update" => {
            let id = req_str(args, "id")?;
            crate::services::vibexp::write_memory(
                Some(&id),
                &team,
                project.as_deref(),
                str_arg(args, "title").as_deref(),
                &body,
                &labels,
            )
            .await
            .map_err(|e| e.to_string())
        }
        "artifact_create" => {
            let slug = req_str(args, "slug")?;
            let title = req_str(args, "title")?;
            crate::services::vibexp::write_artifact(
                false,
                &slug,
                &team,
                project.as_deref(),
                Some(&title),
                str_arg(args, "description").as_deref(),
                &body,
                &labels,
            )
            .await
            .map_err(|e| e.to_string())
        }
        "artifact_update" => {
            let slug = req_str(args, "slug")?;
            crate::services::vibexp::write_artifact(
                true,
                &slug,
                &team,
                project.as_deref(),
                str_arg(args, "title").as_deref(),
                str_arg(args, "description").as_deref(),
                &body,
                &labels,
            )
            .await
            .map_err(|e| e.to_string())
        }
        "feed_post" => {
            let feed = req_str(args, "feed")?;
            let title = req_str(args, "title")?;
            crate::services::vibexp::post_feed_item(&team, project.as_deref(), &feed, &title, &body)
                .await
                .map_err(|e| e.to_string())
        }
        a => Err(format!("unknown action '{a}'")),
    }
}


