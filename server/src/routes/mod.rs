pub mod agents;
pub mod android;
pub mod attention;
pub mod dictation;
pub mod frontdoor;
pub mod git;
pub mod hosts;
pub mod transfers;
pub mod jev;
pub mod maintenance;
pub mod mail;
pub mod make;
pub mod notes;
pub mod ops;
pub mod projects;
pub mod prs;
pub mod pty;
pub mod pulse;
pub mod quick_notes;
pub mod runs;
pub mod schedules;
pub mod search;
pub mod skills;
pub mod slack;
pub mod system;
pub mod vault_rag;

use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, patch, post, put},
    Router,
};
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

use crate::state::AppState;

pub fn build_router(state: AppState) -> Router {
    let api_and_ws = Router::new()
        .route("/api/ping", get(system::get_ping))
        .route("/api/pulse", get(pulse::get_pulse))
        .route("/api/pulse/refresh", post(pulse::refresh_pulse))
        .route("/api/search", get(search::global_search))
        .route(
            "/api/schedules",
            get(schedules::list_schedules).post(schedules::create_schedule),
        )
        .route(
            "/api/schedules/{id}",
            patch(schedules::update_schedule).delete(schedules::delete_schedule),
        )
        .route("/api/schedules/{id}/run-now", post(schedules::run_schedule_now))
        .route("/api/attention", get(attention::get_attention))
        .route("/api/attention/stream", get(attention::stream_attention))
        .route("/api/attention/refresh", post(attention::refresh_attention))
        .route("/api/attention/dismiss", post(attention::dismiss_attention))
        .route("/api/attention/snooze", post(attention::snooze_attention))
        .route("/api/attention/restore", post(attention::restore_attention))
        .route("/api/connection-info", get(system::get_connection_info))
        .route("/api/health", get(system::get_health))
        .route("/api/settings", get(system::get_settings).put(system::update_settings))
        .route("/api/dictate/status", get(dictation::get_status))
        .route("/api/dictate/secrets", put(dictation::update_secret))
        .route("/api/dictate/test", post(dictation::test_connection))
        .route(
            "/api/dictate/transcribe",
            post(dictation::transcribe)
                .layer(DefaultBodyLimit::max(crate::services::dictation::MAX_BATCH_WAV_BYTES)),
        )
        .route("/api/dictate/local/warm", post(dictation::warm_local))
        .route("/api/dictate/local/release", post(dictation::release_local))
        .route(
            "/api/dictate/local/model",
            get(dictation::local_model_status).delete(dictation::local_model_delete),
        )
        .route(
            "/api/dictate/local/model/download",
            post(dictation::local_model_download),
        )
        .route("/ws/dictate", get(dictation::ws_dictate))
        .route("/api/jev/usage", get(system::jev_usage))
        .route("/api/agents/usage", get(system::agents_usage))
        .route("/api/agents/health", get(agents::agent_health))
        .route("/api/agents", get(agents::list_agents))
        .route("/api/engines/{engine}/models", get(agents::list_engine_models))
        .route(
            "/api/agent-endpoints",
            get(agents::list_endpoints).post(agents::create_endpoint),
        )
        .route(
            "/api/agent-endpoints/{id}",
            patch(agents::update_endpoint).delete(agents::delete_endpoint),
        )
        .route("/api/jev/route", post(jev::route))
        .route("/api/skills/suggest", post(skills::suggest_skills))
        .route("/api/vibexp/dupe-check", post(ops::vibexp_dupe_check))
        .route("/api/skills", get(skills::list_skills))
        .route("/api/skills-meta", get(skills::skills_meta))
        .route("/api/skills/refresh", post(skills::refresh_skills))
        .route("/api/plugins/blubird", get(skills::blubird_plugin_status))
        .route("/api/plugins/blubird/update", post(skills::update_blubird_plugin))
        .route("/api/skills/{id}", get(skills::get_skill))
        .route("/api/projects", get(projects::list_projects).post(projects::create_project))
        .route("/api/projects/scan", post(projects::scan_projects))
        .route(
            "/api/projects/{id}",
            get(projects::get_project).patch(projects::update_project).delete(projects::delete_project),
        )
        .route("/api/hosts", get(hosts::list_hosts))
        .route("/api/hosts/{id}", patch(hosts::update_host))
        .route("/api/hosts/{id}/health", post(hosts::check_host_health))
        .route("/api/hosts/{id}/scan", post(hosts::scan_host))
        .route("/api/projects/{id}/transfer-preview", get(transfers::preview))
        .route("/api/projects/{id}/transfers", get(transfers::list).post(transfers::start))
        .route("/api/transfers/{id}", get(transfers::get))
        .route("/api/transfers/{id}/delete-source", post(transfers::delete_source))
        .route("/api/projects/{id}/git-status", get(projects::project_git_status))
        .route("/api/projects/{id}/summary", get(projects::project_summary))
        .route("/api/projects/{id}/epics", get(projects::project_epics))
        .route("/api/projects/{id}/git/action", post(projects::project_git_action))
        .route("/api/projects/{id}/git/overview", get(git::overview))
        .route("/api/projects/{id}/git/diff", get(git::diff))
        .route("/api/projects/{id}/git/op", post(git::op))
        .route("/api/projects/{id}/maintenance/preview", get(maintenance::preview))
        .route("/api/projects/{id}/maintenance/sync-branches", post(maintenance::sync_branches))
        .route("/api/projects/{id}/maintenance/backmerge", post(maintenance::backmerge))
        .route("/api/projects/{id}/maintenance/close-epics", post(maintenance::close_epics))
        .route("/api/projects/{id}/cleanup-config", put(projects::update_project_cleanup_config))
        .route("/api/projects/{id}/cleanup/preview", get(projects::project_cleanup_preview))
        .route("/api/projects/{id}/cleanup/run", post(projects::project_cleanup_run))
        .route("/api/projects/{id}/issues", get(projects::project_issues_http))
        .route("/api/projects/{id}/issues/readiness", get(projects::project_issues_readiness))
        .route("/api/projects/{id}/issues/{number}", get(prs::get_issue_detail))
        .route("/api/projects/{id}/prs", get(projects::project_prs))
        .route("/api/projects/{id}/flow-context", get(projects::project_flow_context))
        .route("/api/projects/{id}/prs/triage", post(prs::triage_prs))
        .route("/api/projects/{id}/prs/{number}/comment-kinds", post(prs::comment_kinds))
        .route("/api/projects/{id}/prs/{number}/suggest-agent", post(prs::suggest_agent))
        .route("/api/projects/{id}/prs/{number}", get(prs::get_pr_detail))
        .route("/api/projects/{id}/prs/{number}/review", post(prs::submit_pr_review))
        .route("/api/projects/{id}/prs/{number}/merge", post(prs::merge_pr))
        .route("/api/projects/{id}/prs/{number}/ready", post(prs::set_pr_ready))
        .route("/api/projects/{id}/prs/{number}/update-branch", post(prs::update_pr_branch))
        .route("/api/projects/{id}/prs/{number}/rerun-failed", post(prs::rerun_failed_checks))
        .route("/api/projects/{id}/prs/{number}/comments", post(prs::post_pr_comment))
        .route(
            "/api/projects/{id}/prs/{number}/comments/{comment_id}/reply",
            post(prs::reply_pr_comment),
        )
        .route("/api/github/viewer", get(prs::github_viewer))
        .route("/api/notes/tree", get(notes::list_notes_tree))
        .route("/api/notes/resolve", get(notes::resolve_note_file))
        .route("/api/notes/file", get(notes::read_note_file).put(notes::write_note_file))
        .route("/api/notes/move", post(notes::move_note_file))
        .route("/api/notes/comments", get(notes::list_comments).post(notes::create_comment))
        .route("/api/notes/comments/{id}", patch(notes::update_comment).delete(notes::delete_comment))
        .route("/api/notes/comments/dispatch", post(notes::dispatch_comments))
        .route("/api/android/latest", get(android::latest))
        .route("/api/android/apk", get(android::apk))
        .route("/api/android/report", post(android::report))
        .route("/api/android/status", get(android::status))
        .route("/api/vault-rag/search", get(vault_rag::search))
        .route("/api/vault-rag/status", get(vault_rag::status))
        .route("/api/vault-rag/reindex", post(vault_rag::reindex))
        .route("/api/meetings", get(notes::list_meetings))
        .route("/api/meetings/insights", get(notes::meeting_insights))
        .route(
            "/api/quick-notes",
            get(quick_notes::list_quick_notes).post(quick_notes::create_quick_note),
        )
        .route("/api/quick-notes/meta", get(quick_notes::get_quick_notes_meta))
        .route("/api/quick-notes/bulk", post(quick_notes::bulk_quick_notes))
        .route("/api/quick-notes/merge", post(quick_notes::merge_quick_notes))
        .route("/api/quick-notes/trash/empty", post(quick_notes::empty_quick_notes_trash))
        .route(
            "/api/quick-notes/assets",
            post(quick_notes::upload_quick_note_asset)
                .layer(DefaultBodyLimit::max(crate::services::quick_notes::MAX_IMAGE_BYTES + 4096)),
        )
        .route("/api/quick-notes/assets/{id}", get(quick_notes::get_quick_note_asset))
        .route(
            "/api/quick-notes/{id}",
            get(quick_notes::get_quick_note)
                .patch(quick_notes::update_quick_note)
                .delete(quick_notes::purge_quick_note),
        )
        .route("/api/quick-notes/{id}/append", post(quick_notes::append_quick_note))
        .route("/api/quick-notes/{id}/checkbox", post(quick_notes::toggle_quick_note_checkbox))
        .route("/api/quick-notes/{id}/trash", post(quick_notes::trash_quick_note))
        .route("/api/quick-notes/{id}/restore", post(quick_notes::restore_quick_note))
        .route("/api/quick-notes/{id}/export-obsidian", post(quick_notes::export_quick_note_obsidian))
        .route("/api/quick-notes/{id}/promotions", post(quick_notes::record_quick_note_promotion))
        .route("/api/tsk/tasks", get(ops::list_tsk_tasks).post(ops::create_tsk_task))
        .route("/api/tsk/suggest", post(ops::suggest_tsk_task))
        .route("/api/tsk/reminders", get(ops::list_tsk_reminders).post(ops::create_tsk_reminder))
        .route("/api/tsk/reminders/{id}", delete(ops::delete_tsk_reminder))
        .route("/api/tsk/tasks/{id}", get(ops::get_tsk_task).patch(ops::edit_tsk_task))
        .route("/api/tsk/tasks/{id}/status", post(ops::update_tsk_status))
        .route("/api/tsk/tasks/{id}/steps", post(ops::update_tsk_step))
        .route("/api/tsk/tasks/{id}/reply", post(ops::reply_tsk_task))
        .route("/api/tsk/tasks/{id}/checks", post(ops::set_tsk_check))
        .route("/api/tsk/tasks/{id}/dispatch", post(ops::dispatch_tsk_task))
        .route("/api/vibexp/status", get(ops::get_vibexp_status))
        .route("/api/vibexp/teams", get(ops::vibexp_teams))
        .route("/api/vibexp/projects", get(ops::vibexp_projects).post(ops::vibexp_create_project))
        .route("/api/vibexp/scope", get(ops::vibexp_scope))
        .route("/api/vibexp/search", get(ops::vibexp_search))
        .route("/api/vibexp/feeds/{feed}/items", get(ops::vibexp_feed_items))
        .route("/api/vibexp/list/{kind}", get(ops::vibexp_list))
        .route("/api/vibexp/get/{kind}/{id}", get(ops::vibexp_get))
        .route(
            "/api/pinned-actions",
            get(projects::list_pinned_actions).post(projects::create_pinned_action),
        )
        .route("/api/pinned-actions/{id}", delete(projects::delete_pinned_action))
        .route("/api/runs", get(runs::list_runs).post(runs::create_run))
        .route("/api/runs/end-done/preview", post(runs::end_done_preview))
        .route("/api/runs/end-done", post(runs::end_done))
        .route("/api/runs/{id}", get(runs::get_run).patch(runs::update_run))
        .route("/api/runs/{id}/events", get(runs::get_run_events))
        .route("/api/runs/{id}/stream", get(runs::stream_run))
        .route("/api/runs/{id}/question-hint", get(runs::question_hint))
        .route("/api/runs/{id}/reply", post(runs::reply_run))
        .route("/api/runs/{id}/cancel", post(runs::cancel_run))
        .route("/api/runs/{id}/continue-with-engine", post(runs::continue_run_with_engine))
        .route("/api/runs/{id}/open-terminal", post(runs::open_run_terminal))
        .route("/api/dispatch/batch", post(runs::dispatch_batch))
        .route("/api/dispatch/batches", get(runs::list_batches))
        .route(
            "/api/coordinator-runs",
            get(runs::list_coordinator_runs).post(runs::create_coordinator_run),
        )
        .route("/api/coordinator-runs/defaults", get(runs::coordinator_defaults))
        .route("/api/coordinator-runs/{repo_dir}/{id}/pause", post(runs::pause_coordinator_run))
        .route("/api/coordinator-runs/{repo_dir}/{id}/resume", post(runs::resume_coordinator_run))
        .route("/api/coordinator-runs/{repo_dir}/{id}/settings", post(runs::update_coordinator_settings))
        .route("/api/coordinator-runs/{repo_dir}/{id}/agent-resolve", post(runs::resolve_coordinator_agent))
        .route("/api/coordinator-runs/{repo_dir}/{id}/issues/{issue}/action", post(runs::coordinator_issue_action))
        .route("/api/coordinator-runs/{repo_dir}/{id}/issues/{issue}/answer", post(runs::answer_coordinator_issue))
        .route(
            "/api/coordinator-runs/{repo_dir}/{id}/proxy",
            get(runs::get_coordinator_proxy)
                .post(runs::attach_coordinator_proxy)
                .delete(runs::detach_coordinator_proxy),
        )
        .route(
            "/api/runs/{id}/proxy",
            get(runs::get_run_proxy).post(runs::attach_run_proxy).delete(runs::detach_run_proxy),
        )
        .route("/api/run-proxies/{proxy_id}", delete(runs::delete_run_proxy))
        .route("/api/coordinator-proxies/{proxy_id}", delete(runs::delete_coordinator_proxy))
        .route("/api/pty/sessions", get(pty::list_pty_sessions).post(pty::create_pty_session))
        .route("/api/pty/sessions/{id}", delete(pty::delete_pty_session))
        .route("/api/pty/sessions/{id}/send", post(pty::send_pty_text))
        .route("/api/pty/sessions/{id}/interrupt", post(pty::interrupt_pty))
        .route("/ws/pty/{id}", get(pty::ws_pty))
        .route(
            "/api/slack/templates",
            get(slack::list_templates).post(slack::create_template),
        )
        .route(
            "/api/slack/templates/{id}",
            put(slack::update_template).delete(slack::delete_template),
        )
        .route("/api/slack/templates/{id}/draft", post(slack::draft_template))
        .route(
            "/api/slack/templates/{id}/dismiss-followup",
            post(slack::dismiss_template_followup),
        )
        .route("/api/mail/templates", get(mail::list_templates).post(mail::create_template))
        .route("/api/mail/templates/{id}", put(mail::update_template).delete(mail::delete_template))
        .route("/api/mail/accounts", get(mail::list_accounts))
        .route("/api/mail/config", get(mail::get_config))
        .route("/api/mail/config/accounts/{name}", put(mail::put_account).delete(mail::delete_account))
        .route("/api/mail/config/accounts/{name}/check", post(mail::check_account))
        .route("/api/mail/send", post(mail::send_mail))
        .route("/api/mail/sends", get(mail::list_sends))
        .route("/api/slack/search", get(slack::search_slack))
        .route("/api/slack/search/messages", get(slack::search_slack_messages))
        .route("/api/slack/transcript", get(slack::get_transcript))
        .route("/api/slack/saved", get(slack::list_saved).post(slack::add_saved))
        .route("/api/slack/saved/complete", post(slack::complete_saved))
        .route("/api/slack/conversation", get(slack::read_conversation))
        .route("/api/slack/react", post(slack::react_slack))
        .route("/api/slack/sweep", get(slack::sweep_list))
        .route("/api/slack/sweep/run", post(slack::sweep_run))
        .route("/api/slack/sweep/{id}/regenerate", post(slack::sweep_regenerate))
        .route("/api/slack/directory", get(slack::get_directory))
        .route("/api/slack/directory/refresh", post(slack::refresh_directory))
        .route("/api/slack/send", post(slack::send_slack))
        .route("/api/slack/history", get(slack::list_history))
        .route("/api/slack/history/{id}", patch(slack::edit_sent).delete(slack::delete_sent))
        .route("/api/slack/draft", post(slack::draft_slack))
        .route("/api/slack/mark-read", post(slack::mark_read_slack))
        .route("/api/slack/canvases", get(slack::list_canvases))
        .route("/api/slack/canvases/{id}", get(slack::get_canvas))
        .route("/api/slack/workspaces", get(slack::list_workspaces))
        .route("/api/slack/scheduled", get(slack::list_scheduled).post(slack::schedule_slack))
        .route("/api/slack/scheduled/{id}", delete(slack::cancel_scheduled))
        .route("/api/slack/triage", post(slack::triage_slack))
        .route("/api/slack/precheck", post(slack::precheck_slack))
        .route("/api/make/sources", get(make::list_sources))
        .route("/api/make/sources/{source}/targets", get(make::list_targets))
        .route("/api/make/run", post(make::run_target))
        .route("/api/make/jobs", get(make::list_jobs))
        .route("/api/make/jobs/{id}", get(make::get_job))
        .route("/api/make/jobs/{id}/cancel", post(make::cancel_job))
        .route("/api/make/jobs/{id}/diagnosis", get(make::job_diagnosis))
        .route("/api/frontdoor/chats", get(frontdoor::list_chats).post(frontdoor::create_chat))
        .route("/api/frontdoor/chats/{id}", delete(frontdoor::delete_chat))
        .route("/api/frontdoor/chats/{id}/messages", post(frontdoor::send_message))
        .route("/api/frontdoor/chats/{id}/cancel", post(frontdoor::cancel_chat))
        .route("/api/frontdoor/chats/{id}/retry-claude", post(frontdoor::retry_with_claude))
        .route("/api/frontdoor/chats/{id}/handoff", post(frontdoor::handoff_to_run))
        .route("/api/frontdoor/mention", post(frontdoor::mention))
        .route("/api/mentions/files", get(frontdoor::mention_files))
        .route(
            "/api/frontdoor/assets",
            post(frontdoor::upload_asset)
                .layer(DefaultBodyLimit::max(crate::services::frontdoor::MAX_ASSET_BYTES + 4096)),
        )
        .route("/api/frontdoor/assets/{id}", get(frontdoor::get_asset))
        .route("/api/frontdoor/hermes/status", get(frontdoor::hermes_status))
        .route("/api/frontdoor/hermes/sync", post(frontdoor::hermes_sync))
        .route("/api/frontdoor/hermes/benchmark", post(frontdoor::hermes_benchmark))
        .route("/api/frontdoor/hermes/stats", delete(frontdoor::hermes_reset_stats))
        .route("/api/frontdoor/hermes/keys", put(frontdoor::hermes_update_keys))
        .route("/api/frontdoor/hermes/config", put(frontdoor::hermes_update_config))
        .route("/api/frontdoor/hermes/custom", put(frontdoor::hermes_update_custom))
        .route("/api/frontdoor/hermes/custom/models", get(frontdoor::hermes_custom_models))
        .route(
            "/api/frontdoor/hermes/memory",
            get(frontdoor::hermes_get_memory)
                .put(frontdoor::hermes_update_memory)
                .delete(frontdoor::hermes_clear_memory),
        )
        .route("/api/frontdoor/hermes/skills", get(frontdoor::hermes_list_skills))
        .route("/api/mcp/confirmations", get(frontdoor::list_confirmations))
        .route("/api/mcp/confirmations/batch", post(frontdoor::batch_confirmations))
        .route("/api/mcp/confirmations/{token}/approve", post(frontdoor::approve))
        .route("/api/mcp/confirmations/{token}/deny", post(frontdoor::deny))
        .route("/api/mcp/calls", get(frontdoor::list_calls))
        .route_service("/mcp", crate::mcp::server::service(state.clone()))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            bearer_auth_middleware,
        ));

    let mut router = Router::new().merge(api_and_ws);

    if let Some(ref static_dir) = state.config.static_dir {
        if static_dir.is_dir() {
            let index = static_dir.join("index.html");
            router = router.fallback_service(
                ServeDir::new(static_dir).not_found_service(ServeFile::new(index)),
            );
        }
    }

    router
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn bearer_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let Some(expected) = state.config.bearer_token.as_deref() else {
        return Ok(next.run(req).await);
    };

    if let Some(auth_hdr) = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth_hdr.strip_prefix("Bearer ") {
            if token == expected {
                return Ok(next.run(req).await);
            }
        }
    }

    if let Some(query) = req.uri().query() {
        for pair in query.split('&') {
            if let Some(raw_token) = pair.strip_prefix("token=") {
                if let Some(token) = decode_percent(raw_token) {
                    if token == expected {
                        return Ok(next.run(req).await);
                    }
                }
            }
        }
    }

    Err(StatusCode::UNAUTHORIZED)
}

fn decode_percent(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod api_change_tests;

#[cfg(test)]
mod multi_host_tests;

#[cfg(test)]
mod transfer_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tempfile::TempDir;
    use tower::ServiceExt;

    use crate::{
        config::AppConfig,
        db,
        models::WorkbenchSettings,
        services::runner::make_run_record,
    };

    pub(super) async fn test_app(bearer_token: Option<&str>) -> (TempDir, AppState, Router) {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("test.db");
        let pool = db::init_pool(&db_path).await.unwrap();

        let vault_dir = tmp.path().join("vault");
        let meetings_dir = tmp.path().join("meetings");
        let workspace_dir = tmp.path().join("workspace");
        std::fs::create_dir_all(&vault_dir).unwrap();
        std::fs::create_dir_all(&meetings_dir).unwrap();
        std::fs::create_dir_all(&workspace_dir).unwrap();

        let iso_settings = WorkbenchSettings {
            workspace_roots: vec![workspace_dir.to_string_lossy().to_string()],
            obsidian_vault_path: vault_dir.to_string_lossy().to_string(),
            meeting_manager_folder: meetings_dir.to_string_lossy().to_string(),
            default_engine: "claude".to_string(),
            default_permission_mode: "accept-edits".to_string(),
            max_parallel: 2,
            mcp_make_allowlist: vec![],
            jev_enabled: false,
            auto_end_idle_sessions: true,
            auto_end_idle_minutes: 120,
            idle_nudge_enabled: true,
            idle_nudge_minutes: 5,
            idle_nudge_prompt: crate::models::default_idle_nudge_prompt(),
            quick_notes_obsidian_inbox: crate::models::default_quick_notes_obsidian_inbox(),
            dictation: crate::models::DictationSettings::default(),
            ..Default::default()
        };
        db::save_settings(&pool, &iso_settings).await.unwrap();

        let cfg = AppConfig {
            host: if bearer_token.is_some() {
                "0.0.0.0".to_string()
            } else {
                "127.0.0.1".to_string()
            },
            port: 14173,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: bearer_token.map(str::to_string),
        };
        let state = AppState::new(cfg, pool);
        let router = build_router(state.clone());
        (tmp, state, router)
    }

    pub(super) async fn json_body(res: Response) -> Value {
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    }

    #[tokio::test]
    async fn local_dictation_provider_is_selectable_and_reports_missing_model() {
        let (_tmp, _state, app) = test_app(None).await;
        let get = |uri: &str| {
            Request::builder().method("GET").uri(uri.to_string()).body(Body::empty()).unwrap()
        };

        let res = app.clone().oneshot(get("/api/settings")).await.unwrap();
        let mut settings = json_body(res).await;
        settings["dictation"]["provider"] = json!("local");
        settings["dictation"]["local_unload_timeout_secs"] = json!(300);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(settings.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let saved = json_body(res).await;
        assert_eq!(saved["dictation"]["local_unload_timeout_secs"], 300);

        // Picking TinyASR selects it and switches to live text; an unknown model is refused.
        for (model, want) in [("tinyasr-en", StatusCode::OK), ("nope", StatusCode::BAD_REQUEST)] {
            let mut s = settings.clone();
            s["dictation"]["local_model"] = json!(model);
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("PUT")
                        .uri("/api/settings")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(s.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), want, "{model}");
        }
        let status = json_body(app.clone().oneshot(get("/api/dictate/status")).await.unwrap()).await;
        assert_eq!(status["model"], "tinyasr-en");
        assert_eq!(status["mode"], "streaming");
        assert_eq!(status["local_models"].as_array().unwrap().len(), 2);
        let res = app.clone().oneshot(get("/api/dictate/local/model?model=nope")).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        settings["dictation"]["local_unload_timeout_secs"] = json!(-5);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(settings.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // No model on disk: not configured, no silent fallback, clear message.
        let res = app.clone().oneshot(get("/api/dictate/status")).await.unwrap();
        let status = json_body(res).await;
        assert_eq!(status["provider"], "local");
        assert_eq!(status["configured"], false);
        assert!(matches!(
            status["local"]["state"].as_str(),
            Some("not_downloaded" | "not_compiled")
        ));

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dictate/transcribe")
                    .header(header::CONTENT_TYPE, "audio/wav")
                    .body(Body::from(vec![0u8; 4000]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        let err = json_body(res).await["error"].as_str().unwrap().to_string();
        assert!(
            err.contains("download it in Settings or switch to Deepgram")
                || err.contains("not compiled"),
            "{err}"
        );

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dictate/local/warm")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn bearer_auth_middleware_enforces_header_and_url_decoded_query_token() {
        let (_tmp, _state, app) = test_app(Some("wb_tok+a/b=1%2")).await;

        // 1. Missing token -> 401
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/settings")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 2. Wrong token -> 401
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/settings")
                    .header(header::AUTHORIZATION, "Bearer wrong")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 3. Malformed percent-encoding in query -> 401
        for bad_q in ["?token=%ZZ", "?token=%2", "?token=%"] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/settings{bad_q}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        }

        // 4. Valid Bearer header -> 200
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/settings")
                    .header(header::AUTHORIZATION, "Bearer wb_tok+a/b=1%2")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 5. Valid URL-encoded query token (matching JS encodeURIComponent) -> 200
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/settings?foo=bar&token=wb_tok%2Ba%2Fb%3D1%252")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn validates_settings_slack_runs_projects_prs_ops_and_pty_status_codes() {
        let (tmp, _state, app) = test_app(None).await;

        // Settings validation
        let bad_settings = json!({
            "workspace_roots": [],
            "obsidian_vault_path": "",
            "meeting_manager_folder": "",
            "default_engine": "gpt4",
            "default_permission_mode": "accept-edits",
            "max_parallel": 2
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_settings.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let bad_perm = json!({
            "workspace_roots": [],
            "obsidian_vault_path": "",
            "meeting_manager_folder": "",
            "default_engine": "claude",
            "default_permission_mode": "yolo",
            "max_parallel": 2
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_perm.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let bad_parallel = json!({
            "workspace_roots": [],
            "obsidian_vault_path": "",
            "meeting_manager_folder": "",
            "default_engine": "claude",
            "default_permission_mode": "plan",
            "max_parallel": 0
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_parallel.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // Slack template validation: empty name/body -> 400, missing id -> 404
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/slack/templates")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "name": "   ",
                            "category": "daily",
                            "recipient_id": "",
                            "recipient_label": "",
                            "body_template": "hello"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/slack/templates/missing-id")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "name": "Valid",
                            "category": "daily",
                            "recipient_id": "",
                            "recipient_label": "",
                            "body_template": "Body"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        // Runs validation: empty prompt without skill_id -> 400; bad repo_path -> 400; missing run -> 404
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/runs")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "repo_path": tmp.path().to_string_lossy(),
                            "prompt": "   "
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/runs")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "repo_path": tmp.path().join("nope").to_string_lossy(),
                            "prompt": "do something"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/runs/does-not-exist")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/runs/does-not-exist/reply")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "message": "ok" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        // Projects & PRs validation
        let proj_dir = tmp.path().join("workspace/local-only");
        std::fs::create_dir_all(&proj_dir).unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projects")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "path": proj_dir.to_string_lossy() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let created_proj = json_body(res).await;
        let pid = created_proj["id"].as_str().unwrap().to_string();

        // Local-only project has no GitHub repo -> issues & prs return 200 []
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{pid}/issues"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(json_body(res).await, json!([]));

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{pid}/prs/1"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/projects/{pid}/prs/1/review"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "event": "BAD_EVENT", "body": "hi" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // Ops & PTY validation
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tsk/tasks")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "title": "  " }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tsk/tasks/T1/steps")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "action": "destroy", "value": "x" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/pty/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "cwd": tmp.path().to_string_lossy(), "command": "rm -rf" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // Notes move over HTTP uses filesystem for temp vault
        let note_path = tmp.path().join("vault/hello.md");
        std::fs::write(&note_path, "# Hello\nBody").unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notes/move")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "path": note_path.to_string_lossy(),
                            "new_name": "renamed-note",
                            "target_folder": "sub"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let moved = json_body(res).await;
        assert_eq!(moved["method"], "filesystem");
        assert!(tmp.path().join("vault/sub/renamed-note.md").is_file());
    }

    #[tokio::test]
    async fn stream_run_replays_existing_and_deduplicates_live_events_by_seq() {
        let (tmp, state, app) = test_app(None).await;
        let run = make_run_record(
            None,
            tmp.path().to_string_lossy().to_string(),
            None,
            "Stream Test".to_string(),
            "hello".to_string(),
            "claude".to_string(),
            "plan".to_string(),
            None,
            None,
            None,
            true,
        );
        let run_id = run.id.clone();
        state
            .runner
            .create_and_maybe_start(run, false)
            .await
            .unwrap();
        state
            .runner
            .record_event(&run_id, 1, "assistant", json!({ "text": "first" }), None)
            .await
            .unwrap();

        let res = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/runs/{run_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // Emit duplicate seq 1 and new seq 2 after stream endpoint subscribed
        state
            .runner
            .record_event(&run_id, 1, "assistant", json!({ "text": "dup-seq-1" }), None)
            .await
            .unwrap();
        state
            .runner
            .record_event(&run_id, 2, "assistant", json!({ "text": "second" }), None)
            .await
            .unwrap();

        let mut body = res.into_body();
        let mut collected = String::new();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        while !collected.contains("second") {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            assert!(!remaining.is_zero(), "timed out waiting for SSE event: {collected}");
            let chunk = tokio::time::timeout(remaining, body.frame())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            if let Ok(data) = chunk.into_data() {
                collected.push_str(&String::from_utf8_lossy(&data));
            }
        }

        assert!(collected.contains("first"));
        assert!(collected.contains("second"));
        assert!(!collected.contains("dup-seq-1"));
    }
}
