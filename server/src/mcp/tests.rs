use serde_json::{json, Value};
use tempfile::TempDir;

use super::{
    catalog::Tier,
    confirm,
    pipeline::{self, effective_tier, Outcome},
};
use crate::{config::AppConfig, db, models::WorkbenchSettings, state::AppState};

async fn app() -> (TempDir, AppState) {
    let tmp = TempDir::new().unwrap();
    let db_path = tmp.path().join("t.db");
    let pool = db::init_pool(&db_path).await.unwrap();
    db::save_settings(
        &pool,
        &WorkbenchSettings {
            workspace_roots: vec![],
            obsidian_vault_path: String::new(),
            meeting_manager_folder: String::new(),
            default_engine: "claude".into(),
            default_permission_mode: "plan".into(),
            max_parallel: 2,
            mcp_make_allowlist: vec!["build".into(), "test".into(), "status".into()],
            jev_enabled: false,
            auto_end_idle_sessions: true,
            auto_end_idle_minutes: 120,
            idle_nudge_enabled: true,
            idle_nudge_minutes: 5,
            idle_nudge_prompt: crate::models::default_idle_nudge_prompt(),
            idle_nudge_prompt_agy: crate::models::default_idle_nudge_prompt_agy(),
            quick_notes_obsidian_inbox: crate::models::default_quick_notes_obsidian_inbox(),
            dictation: crate::models::DictationSettings::default(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let cfg = AppConfig {
        host: "127.0.0.1".into(),
        port: 14999,
        db_path,
        config_path: None,
        static_dir: None,
        bearer_token: None,
    };
    (tmp, AppState::new(cfg, pool))
}

async fn max_parallel(state: &AppState) -> i64 {
    db::get_settings(&state.pool).await.unwrap().max_parallel
}

fn change(n: i64) -> Value {
    json!({ "settings": { "max_parallel": n } })
}

fn needs(o: Outcome) -> String {
    match o {
        Outcome::Needs { token, .. } => token,
        other => panic!("expected needs_confirmation, got {other:?}"),
    }
}

async fn expire(state: &AppState, token: &str) {
    sqlx::query("UPDATE mcp_confirmations SET expires_at = '2000-01-01T00:00:00+00:00' WHERE token = ?")
        .bind(token)
        .execute(&state.pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn outward_without_token_needs_confirmation_and_executes_nothing() {
    let (_t, st) = app().await;
    let out = pipeline::invoke(&st, "external", "settings_update", change(7)).await;
    let token = needs(out);
    assert_eq!(max_parallel(&st).await, 2, "nothing may execute without a confirmed token");
    let rows = confirm::list(&st.pool, None, Some("pending")).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].token, token);
    assert!(rows[0].summary.contains("max_parallel"));
    let calls = confirm::list_calls(&st.pool, 10, None, None, None).await.unwrap();
    assert_eq!(calls[0].status, "needs_confirmation");
    assert_eq!(calls[0].tier, "outward");
}

#[tokio::test]
async fn external_token_redeems_once_with_same_args_only() {
    let (_t, st) = app().await;
    let token = needs(pipeline::invoke(&st, "external", "settings_update", change(7)).await);

    // wrong args
    let mut bad = change(9);
    bad["confirm_token"] = json!(token);
    assert!(matches!(pipeline::invoke(&st, "external", "settings_update", bad).await, Outcome::Err(_)));
    // wrong tool
    let wrong = json!({ "source": "x", "target": "deploy", "confirm_token": token });
    assert!(matches!(pipeline::invoke(&st, "external", "make_run", wrong).await, Outcome::Err(_)));
    assert_eq!(max_parallel(&st).await, 2);

    // good redemption
    let mut ok = change(7);
    ok["confirm_token"] = json!(token);
    assert!(matches!(pipeline::invoke(&st, "external", "settings_update", ok.clone()).await, Outcome::Ok(_)));
    assert_eq!(max_parallel(&st).await, 7);

    // reuse
    let mut again = change(7);
    again["confirm_token"] = json!(token);
    db::save_settings(&st.pool, &WorkbenchSettings { max_parallel: 2, ..db::get_settings(&st.pool).await.unwrap() }).await.unwrap();
    assert!(matches!(pipeline::invoke(&st, "external", "settings_update", again).await, Outcome::Err(_)));
    assert_eq!(max_parallel(&st).await, 2, "a used token must not execute again");
}

#[tokio::test]
async fn expired_token_is_rejected() {
    let (_t, st) = app().await;
    let token = needs(pipeline::invoke(&st, "external", "settings_update", change(7)).await);
    expire(&st, &token).await;
    let mut a = change(7);
    a["confirm_token"] = json!(token);
    match pipeline::invoke(&st, "external", "settings_update", a).await {
        Outcome::Err(e) => assert!(e.contains("expired"), "{e}"),
        other => panic!("{other:?}"),
    }
    assert_eq!(max_parallel(&st).await, 2);
    // approving an expired one through the UI path is refused as well
    assert!(pipeline::approve(&st, &token).await.is_err());
}

#[tokio::test]
async fn frontdoor_token_cannot_be_redeemed_over_mcp_only_via_ui_approve() {
    let (_t, st) = app().await;
    let fd = "frontdoor:chat1";
    let token = needs(pipeline::invoke(&st, fd, "settings_update", change(7)).await);
    let mut a = change(7);
    a["confirm_token"] = json!(token);
    // by the front door itself and by any external client
    for client in [fd, "external"] {
        match pipeline::invoke(&st, client, "settings_update", a.clone()).await {
            Outcome::Err(_) => {}
            other => panic!("{client}: {other:?}"),
        }
    }
    assert_eq!(max_parallel(&st).await, 2);
    let denied = confirm::list_calls(&st.pool, 10, Some(fd), None, None).await.unwrap();
    assert!(denied.iter().any(|c| c.status == "denied"));

    // the UI approve path executes it, once
    let (row, result) = pipeline::approve(&st, &token).await.unwrap();
    assert_eq!(row.chat_id.as_deref(), Some("chat1"));
    assert!(result.get("error").is_none(), "{result}");
    assert_eq!(max_parallel(&st).await, 7);
    assert!(pipeline::approve(&st, &token).await.is_err());
    let calls = confirm::list_calls(&st.pool, 10, None, Some("chat1"), None).await.unwrap();
    assert!(calls.iter().any(|c| c.confirmed && c.status == "ok"));
}

#[tokio::test]
async fn deny_marks_denied_and_blocks_execution() {
    let (_t, st) = app().await;
    let token = needs(pipeline::invoke(&st, "frontdoor:c", "settings_update", change(7)).await);
    pipeline::deny(&st, &token).await.unwrap();
    assert!(pipeline::approve(&st, &token).await.is_err());
    assert_eq!(max_parallel(&st).await, 2);
}

#[tokio::test]
async fn identical_pending_call_reuses_the_token() {
    let (_t, st) = app().await;
    let a = needs(pipeline::invoke(&st, "frontdoor:c", "settings_update", change(7)).await);
    let b = needs(pipeline::invoke(&st, "frontdoor:c", "settings_update", change(7)).await);
    assert_eq!(a, b);
}

#[tokio::test]
async fn make_run_allowlist_tiering() {
    let (_t, st) = app().await;
    for (target, tier) in [("build", Tier::Local), ("test", Tier::Local), ("status", Tier::Local), ("deploy", Tier::Outward), ("up", Tier::Outward)] {
        let t = effective_tier(&st, "make_run", &json!({ "source": "workbench", "target": target })).await;
        assert_eq!(t, Some(tier), "{target}");
    }
    // the allowlist is a setting
    let mut s = db::get_settings(&st.pool).await.unwrap();
    s.mcp_make_allowlist = vec!["deploy".into()];
    db::save_settings(&st.pool, &s).await.unwrap();
    assert_eq!(effective_tier(&st, "make_run", &json!({ "target": "deploy" })).await, Some(Tier::Local));
    assert_eq!(effective_tier(&st, "make_run", &json!({ "target": "build" })).await, Some(Tier::Outward));
    // a non-allowlisted target without a token executes nothing
    let o = pipeline::invoke(&st, "external", "make_run", json!({ "source": "workbench", "target": "rebuild" })).await;
    assert!(matches!(o, Outcome::Needs { .. }));
}

#[tokio::test]
async fn run_start_bypass_or_auto_is_outward() {
    let (tmp, st) = app().await;
    for (mode, tier) in [
        (None, Tier::Local),
        (Some("accept-edits"), Tier::Local),
        (Some("acceptEdits"), Tier::Local),
        (Some("plan"), Tier::Local),
        (Some("auto"), Tier::Outward),
        (Some("bypass"), Tier::Outward),
        (Some("bypassPermissions"), Tier::Outward),
        (Some("weird"), Tier::Outward),
    ] {
        let mut a = json!({ "prompt": "x" });
        if let Some(m) = mode {
            a["permission_mode"] = json!(m);
        }
        assert_eq!(effective_tier(&st, "run_start", &a).await, Some(tier), "{mode:?}");
    }
    let a = json!({ "prompt": "do it", "repo_path": tmp.path().to_string_lossy(), "permission_mode": "bypassPermissions" });
    assert!(matches!(pipeline::invoke(&st, "external", "run_start", a).await, Outcome::Needs { .. }));
    let n: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM runs").fetch_one(&st.pool).await.unwrap();
    assert_eq!(n.0, 0, "no run may be created without confirmation");
}

#[tokio::test]
async fn run_start_without_mode_uses_settings_default() {
    let (tmp, st) = app().await;
    let mut s = db::get_settings(&st.pool).await.unwrap();
    for (default, needs_confirm) in [("plan", false), ("auto", true), ("bypass", true)] {
        s.default_permission_mode = default.into();
        db::save_settings(&st.pool, &s).await.unwrap();
        let a = super::exec::prepare(&st, "run_start", json!({ "prompt": "x" })).await.unwrap();
        assert_eq!(a["permission_mode"], json!(default));
        let tier = effective_tier(&st, "run_start", &a).await.unwrap();
        assert_eq!(tier == Tier::Outward, needs_confirm, "{default}");
    }
    let a = json!({ "prompt": "do it", "repo_path": tmp.path().to_string_lossy() });
    assert!(matches!(pipeline::invoke(&st, "external", "run_start", a).await, Outcome::Needs { .. }));
}

#[tokio::test]
async fn read_tool_runs_and_is_audited_and_unknown_tool_errors() {
    let (_t, st) = app().await;
    let o = pipeline::invoke(&st, "external", "projects_list", json!({})).await;
    assert!(matches!(o, Outcome::Ok(Value::Array(_))));
    assert!(matches!(pipeline::invoke(&st, "external", "nope", json!({})).await, Outcome::Err(_)));
    let calls = confirm::list_calls(&st.pool, 10, None, None, None).await.unwrap();
    assert!(calls.iter().any(|c| c.tool == "projects_list" && c.status == "ok" && c.tier == "read"));
}

#[test]
fn client_identity_from_header() {
    assert_eq!(confirm::client_from_header(Some("frontdoor:abc")), "frontdoor:abc");
    assert_eq!(confirm::client_from_header(Some("frontdoor:")), "external");
    assert_eq!(confirm::client_from_header(Some("whatever")), "external");
    assert_eq!(confirm::client_from_header(None), "external");
}

#[test]
fn frontdoor_context_block_and_args() {
    let c = crate::services::frontdoor::context_block(Some(&json!({ "page": "pr-review", "project": "bop-bd", "pr": 123, "skip": null })));
    let c = c.unwrap();
    assert!(c.starts_with("[context] "));
    assert!(c.contains("page=pr-review") && c.contains("pr=123") && c.contains("project=bop-bd"));
    assert!(crate::services::frontdoor::context_block(None).is_none());
}

#[tokio::test]
async fn coordinator_proxy_actions_are_outward_and_dispatch_after_confirmation() {
    let (_t, st) = app().await;
    let t = super::catalog::find("coordinator_control").unwrap();
    let actions = t.schema["properties"]["action"]["description"].to_string() + &t.schema["properties"]["action"].to_string();
    assert!(actions.contains("attach_proxy") && actions.contains("detach_proxy"));

    for action in ["attach_proxy", "detach_proxy"] {
        let args = json!({ "action": action, "repo_dir": "no-such-repo", "run_id": "no-such-run" });
        assert_eq!(effective_tier(&st, "coordinator_control", &args).await, Some(Tier::Outward));
        let token = needs(pipeline::invoke(&st, "external", "coordinator_control", args.clone()).await);
        let row = &confirm::list(&st.pool, None, Some("pending")).await.unwrap()[0];
        assert!(row.summary.contains("proxy owner") && row.summary.contains("no-such-repo/no-such-run"), "{}", row.summary);

        // With the token the call reaches the proxy handler (the run does not exist, so it is refused there).
        let mut ok = args.clone();
        ok["confirm_token"] = json!(token);
        match pipeline::invoke(&st, "external", "coordinator_control", ok).await {
            Outcome::Err(e) => assert!(e.contains("coordinator run no-such-repo/no-such-run"), "{action}: {e}"),
            other => panic!("expected a not-found error, got {other:?}"),
        }
        sqlx::query("DELETE FROM mcp_confirmations").execute(&st.pool).await.unwrap();
    }
    let bad = json!({ "action": "attach_proxies", "repo_dir": "a", "run_id": "b" });
    let token = needs(pipeline::invoke(&st, "external", "coordinator_control", bad.clone()).await);
    let mut bad = bad;
    bad["confirm_token"] = json!(token);
    assert!(matches!(pipeline::invoke(&st, "external", "coordinator_control", bad).await, Outcome::Err(e) if e.contains("unknown action")));
}

#[tokio::test]
async fn coordinator_status_carries_a_proxy_summary_per_run() {
    let (_t, st) = app().await;
    let o = pipeline::invoke(&st, "external", "coordinator_status", json!({})).await;
    match o {
        Outcome::Ok(v) => assert!(v["runs"].is_array()),
        other => panic!("{other:?}"),
    }
}

#[test]
fn fill_template_fills_vars_and_date_and_reports_missing() {
    let vars = json!({ "summary": "Shipped X", "n": 3 });
    let vars = vars.as_object().unwrap();
    let out = super::exec::fill_template("{{date}}: {{summary}} ({{n}})", vars, "11 December 2026").unwrap();
    assert_eq!(out, "11 December 2026: Shipped X (3)");
    let err = super::exec::fill_template("{{pr_url}} and {{who}}", vars, "d").unwrap_err();
    assert!(err.contains("pr_url") && err.contains("who"), "{err}");
}

#[test]
fn fill_template_escapes_values_inside_block_kit_json() {
    let vars = json!({ "summary": "Fixed \"login\"\nand more" });
    let tpl = r#"[{"type":"section","text":{"type":"mrkdwn","text":"*{{date}}* {{summary}}"}}]"#;
    let out = super::exec::fill_template(tpl, vars.as_object().unwrap(), "11 December 2026").unwrap();
    let parsed: Value = serde_json::from_str(&out).expect("still valid JSON");
    assert_eq!(parsed[0]["text"]["text"], "*11 December 2026* Fixed \"login\"\nand more");
}

#[tokio::test]
async fn standup_template_is_seeded() {
    let (_t, st) = app().await;
    match pipeline::invoke(&st, "external", "slack_templates_list", json!({ "id": "tpl-standup" })).await {
        Outcome::Ok(v) => {
            let body = v["body_template"].as_str().unwrap();
            for p in ["{{date}}", "{{yesterday}}", "{{today}}", "{{blockers}}"] {
                assert!(body.contains(p), "missing {p}");
            }
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn slack_react_and_thread_reply_need_confirmation() {
    let (_t, st) = app().await;
    match pipeline::invoke(&st, "external", "slack_react", json!({ "channel": "C1", "ts": "1.2", "emoji": ":eyes:" })).await {
        Outcome::Needs { summary, .. } => assert!(summary.contains(":eyes:"), "{summary}"),
        other => panic!("{other:?}"),
    }
    match pipeline::invoke(&st, "external", "slack_send", json!({ "recipient_id": "C1", "body": "on it", "thread_ts": "1.2" })).await {
        Outcome::Needs { summary, .. } => assert!(summary.contains("thread reply"), "{summary}"),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn slack_templates_write_and_list_round_trip() {
    let (_t, st) = app().await;
    let created = match pipeline::invoke(&st, "external", "slack_templates_write", json!({
        "action": "create", "name": "Standup", "body_template": "Today: {{plan}}"
    })).await {
        Outcome::Ok(v) => v,
        other => panic!("{other:?}"),
    };
    let id = created["id"].as_str().unwrap().to_string();

    let upd = pipeline::invoke(&st, "external", "slack_templates_write", json!({ "action": "update", "id": id, "category": "daily" })).await;
    match upd {
        Outcome::Ok(v) => {
            assert_eq!(v["category"], "daily");
            assert_eq!(v["body_template"], "Today: {{plan}}", "update keeps fields not given");
        }
        other => panic!("{other:?}"),
    }

    match pipeline::invoke(&st, "external", "slack_templates_list", json!({ "id": id })).await {
        Outcome::Ok(v) => assert_eq!(v["name"], "Standup"),
        other => panic!("{other:?}"),
    }
    assert!(matches!(pipeline::invoke(&st, "external", "slack_templates_write", json!({ "action": "delete", "id": id })).await, Outcome::Ok(_)));
    assert!(matches!(pipeline::invoke(&st, "external", "slack_templates_list", json!({ "id": id })).await, Outcome::Err(_)));
}

#[tokio::test]
async fn slack_send_with_template_confirms_the_filled_message() {
    let (_t, st) = app().await;
    let args = json!({ "template_id": "tpl-pr-review", "recipient_id": "C123", "vars": { "pr_url": "https://x/pr/1" } });
    match pipeline::invoke(&st, "external", "slack_send", args.clone()).await {
        Outcome::Needs { summary, .. } => assert!(summary.contains("https://x/pr/1"), "{summary}"),
        other => panic!("{other:?}"),
    }
    let rows = confirm::list(&st.pool, None, Some("pending")).await.unwrap();
    assert_eq!(rows[0].args["template_id"], "tpl-pr-review");
    assert!(rows[0].args.get("vars").is_none());

    // a template edited after confirmation no longer matches the token, so nothing is sent
    let token = rows[0].token.clone();
    sqlx::query("UPDATE slack_templates SET body_template = 'changed {{pr_url}}' WHERE id = 'tpl-pr-review'")
        .execute(&st.pool).await.unwrap();
    let mut redeem = args;
    redeem["confirm_token"] = json!(token);
    match pipeline::invoke(&st, "external", "slack_send", redeem).await {
        Outcome::Err(e) => assert!(e.contains("differ"), "{e}"),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn slack_send_template_errors_on_missing_vars_recipient_or_both_body() {
    let (_t, st) = app().await;
    let missing_var = json!({ "template_id": "tpl-pr-review", "recipient_id": "C1" });
    assert!(matches!(pipeline::invoke(&st, "external", "slack_send", missing_var).await, Outcome::Err(e) if e.contains("pr_url")));
    let no_recipient = json!({ "template_id": "tpl-good-morning" });
    assert!(matches!(pipeline::invoke(&st, "external", "slack_send", no_recipient).await, Outcome::Err(e) if e.contains("recipient_id")));
    let both = json!({ "template_id": "tpl-good-morning", "recipient_id": "C1", "body": "hi" });
    assert!(matches!(pipeline::invoke(&st, "external", "slack_send", both).await, Outcome::Err(_)));
    assert!(confirm::list(&st.pool, None, Some("pending")).await.unwrap().is_empty());
}

#[cfg(unix)]
fn fake_slackcli(dir: &std::path::Path, name: &str, script: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p.to_string_lossy().into_owned()
}

#[cfg(unix)]
#[tokio::test]
async fn slack_read_search_is_empty_on_no_match_and_errors_on_cli_failure() {
    let (t, st) = app().await;
    let empty = fake_slackcli(t.path(), "empty-cli", "echo '- Searching channels...'; echo 'No channels found'");
    st.slack.set_search_cli(&empty);
    let o = pipeline::invoke(&st, "external", "slack_read", json!({ "mode": "search", "q": "zzqq" })).await;
    match o {
        Outcome::Ok(v) => assert_eq!(v, json!([])),
        other => panic!("expected [], got {other:?}"),
    }

    let failing = fake_slackcli(t.path(), "failing-cli", "echo 'raw trace' >&2; exit 1");
    st.slack.set_search_cli(&failing);
    let o = pipeline::invoke(&st, "external", "slack_read", json!({ "mode": "search", "q": "zzqq" })).await;
    match o {
        Outcome::Err(e) => {
            assert!(e.contains("Slack search failed"), "{e}");
            assert!(!e.contains("raw trace"), "{e}");
        }
        other => panic!("expected an error, got {other:?}"),
    }
}

#[test]
fn call_status_filter_accepts_stored_values_and_pending_alias() {
    assert_eq!(confirm::call_status_filter("ok"), Some("ok"));
    assert_eq!(confirm::call_status_filter("error"), Some("error"));
    assert_eq!(confirm::call_status_filter("denied"), Some("denied"));
    assert_eq!(confirm::call_status_filter("needs_confirmation"), Some("needs_confirmation"));
    assert_eq!(confirm::call_status_filter("pending"), Some("needs_confirmation"));
    assert_eq!(confirm::call_status_filter("OK"), None);
    assert_eq!(confirm::call_status_filter("running"), None);
}

#[tokio::test]
async fn notify_is_local_and_binds_the_chat_from_the_caller_only() {
    let (_tmp, st) = app().await;
    let args = json!({ "title": "Deploy needs a decision", "body": "Pick blue or green.", "chat_id": "spoofed" });
    assert_eq!(effective_tier(&st, "notify", &args).await, Some(Tier::Local));

    let out = pipeline::invoke(&st, "frontdoor:chat-9", "notify", args.clone()).await;
    let Outcome::Ok(v) = out else { panic!("notify should run without confirmation") };
    assert_eq!(v["status"], "sent");
    let chat: Option<String> = sqlx::query_scalar("SELECT chat_id FROM notifications").fetch_one(&st.pool).await.unwrap();
    assert_eq!(chat.as_deref(), Some("chat-9"), "chat comes from the client header, not the args");

    let ext = pipeline::invoke(&st, "external", "notify", json!({ "title": "Other", "chat_id": "spoofed" })).await;
    assert!(matches!(ext, Outcome::Ok(_)));
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE chat_id IS NULL AND title = 'Other'")
        .fetch_one(&st.pool)
        .await
        .unwrap();
    assert_eq!(n, 1, "non-front-door callers get no chat link");

    let snap = st.attention.refresh(&st.pool, false).await.unwrap();
    assert!(snap.items.iter().any(|i| i.kind == "notification" && i.chat_id.as_deref() == Some("chat-9")));
}

#[tokio::test]
async fn slack_sweep_report_is_front_door_only_and_alerts_urgent_items() {
    let (_tmp, st) = app().await;
    let args = json!({
        "complete": true,
        "chat_id": "spoofed",
        "items": [
            { "channel_id": "C1", "ts": "1712345678.000100", "severity": "urgent", "summary": "Prod down", "channel_label": "#ops" },
            { "channel_id": "D2", "ts": "1712345679.000200", "severity": "action", "summary": "Review ask" }
        ]
    });
    assert_eq!(effective_tier(&st, "slack_sweep_report", &args).await, Some(Tier::Local));

    let ext = pipeline::invoke(&st, "external", "slack_sweep_report", args.clone()).await;
    assert!(matches!(ext, Outcome::Err(_)), "external callers are refused even with a chat_id arg");

    let out = pipeline::invoke(&st, "frontdoor:chat-7", "slack_sweep_report", args).await;
    let Outcome::Ok(v) = out else { panic!("front-door report should run without confirmation") };
    assert_eq!(v["added"], 2);
    let chat: Option<String> = sqlx::query_scalar("SELECT chat_id FROM slack_sweep_items WHERE channel_id = 'C1'")
        .fetch_one(&st.pool)
        .await
        .unwrap();
    assert_eq!(chat.as_deref(), Some("chat-7"), "chat comes from the client, not the args");

    let snap = st.attention.refresh(&st.pool, false).await.unwrap();
    let sweep: Vec<_> = snap.items.iter().filter(|i| i.kind == "slack_sweep").collect();
    assert_eq!(sweep.len(), 1, "only the urgent item alerts");
    assert!(sweep[0].notify);
}

#[tokio::test]
async fn mail_templates_write_list_and_send_confirms_the_filled_email() {
    let (_t, st) = app().await;
    let created = match pipeline::invoke(&st, "external", "mail_templates_write", json!({
        "action": "create", "name": "Intro", "category": "client", "account": "Google",
        "to_addrs": "{{email}}", "subject": "Hello {{client|there}}", "body_template": "Hi {{client|there}}, {{date}}"
    })).await {
        Outcome::Ok(v) => v,
        other => panic!("{other:?}"),
    };
    let id = created["id"].as_str().unwrap().to_string();
    match pipeline::invoke(&st, "external", "mail_templates_write", json!({ "action": "update", "id": id, "category": "intro" })).await {
        Outcome::Ok(v) => {
            assert_eq!(v["category"], "intro");
            assert_eq!(v["subject"], "Hello {{client|there}}", "update keeps fields not given");
        }
        other => panic!("{other:?}"),
    }
    match pipeline::invoke(&st, "external", "mail_templates_list", json!({})).await {
        Outcome::Ok(v) => assert_eq!(v.as_array().unwrap().len(), 1),
        other => panic!("{other:?}"),
    }

    let args = json!({ "action": "send", "template_id": id, "vars": { "email": "ann@example.com", "client": "Ann" } });
    match pipeline::invoke(&st, "external", "mail_send", args).await {
        Outcome::Needs { summary, .. } => assert!(summary.contains("Hello Ann"), "{summary}"),
        other => panic!("{other:?}"),
    }
    let rows = confirm::list(&st.pool, None, Some("pending")).await.unwrap();
    assert_eq!(rows[0].args["to"], json!(["ann@example.com"]));
    assert_eq!(rows[0].args["account"], "Google");
    assert!(rows[0].args.get("vars").is_none() && rows[0].args.get("template_id").is_none());

    // a missing variable (no default) is an error before any confirmation
    let e = pipeline::invoke(&st, "external", "mail_send", json!({ "action": "send", "template_id": id })).await;
    assert!(matches!(e, Outcome::Err(m) if m.contains("email")));
    assert_eq!(confirm::list(&st.pool, None, Some("pending")).await.unwrap().len(), 1);

    assert!(matches!(pipeline::invoke(&st, "external", "mail_templates_write", json!({ "action": "delete", "id": id })).await, Outcome::Ok(_)));
    assert!(matches!(pipeline::invoke(&st, "external", "mail_templates_list", json!({ "id": id })).await, Outcome::Err(_)));
}
