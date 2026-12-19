//! Multi-host runs end to end against a stub `hc` (see `services::hc_stub`).

use axum::http::{Method, StatusCode};
use serde_json::{json, Value};

use super::tests::{json_body, test_app};
use crate::{
    models::RunRecord,
    services::{hc_stub, hosts, queue},
    state::AppState,
};

async fn send(app: &axum::Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let b = axum::http::Request::builder().method(method).uri(uri);
    let req = match body {
        Some(v) => b
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(axum::body::Body::from(v.to_string()))
            .unwrap(),
        None => b.body(axum::body::Body::empty()).unwrap(),
    };
    let res = tower::ServiceExt::oneshot(app.clone(), req).await.unwrap();
    let status = res.status();
    (status, json_body(res).await)
}

/// Host `h1` ("testbox", home = `<tmp>/rhome`) with fresh, healthy health, connected in the
/// stub, and a project that exists only there at `<tmp>/rproj`.
async fn setup(state: &AppState, tmp: &std::path::Path) -> (String, String) {
    let home = tmp.join("rhome");
    let proj = tmp.join("rproj");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&proj).unwrap();
    let home = home.to_string_lossy().to_string();
    let proj = proj.to_string_lossy().to_string();
    hc_stub::set_machines("testbox", "h1", "connected");
    let health = hosts::parse_health(
        &format!("HOME={home}\nOS=Linux\ntool.claude=1\ntool.git=1\nclaude_logged_in=1\n"),
        "connected",
    );
    sqlx::query("INSERT INTO hosts (id, name, home, health_json, max_parallel, created_at) VALUES ('h1', 'testbox', ?, ?, 1, 'now')")
        .bind(&home)
        .bind(serde_json::to_string(&health).unwrap())
        .execute(&state.pool)
        .await
        .unwrap();
    hosts::set_view("h1", "testbox", "connected");
    sqlx::query("INSERT INTO projects (id, name, path, kind, discovered_auto, pinned, created_at) VALUES ('rp', 'rproj', ?, 'repo', 1, 0, 'now')")
        .bind(format!("hc://h1{proj}"))
        .execute(&state.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO project_locations (project_id, host_id, path, last_scanned_at) VALUES ('rp', 'h1', ?, 'now')")
        .bind(&proj)
        .execute(&state.pool)
        .await
        .unwrap();
    (home, proj)
}

#[tokio::test]
async fn create_run_launches_on_the_remote_machine() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let (home, proj) = setup(&state, tmp.path()).await;

    let (status, run) = send(&app, Method::POST, "/api/runs", Some(json!({ "project_id": "rp", "prompt": "hello", "engine": "claude" }))).await;
    assert_eq!(status, StatusCode::OK, "{run}");
    assert_eq!(run["host_id"], "h1");
    assert_eq!(run["host_name"], "testbox");
    assert_eq!(run["host_state"], "connected");
    assert_eq!(run["repo_path"], json!(proj));
    assert_eq!(run["status"], "interactive");
    assert_eq!(run["pty_session_id"], "testbox/t7");
    let id = run["id"].as_str().unwrap().to_string();

    // hc run --on testbox, in the remote folder, with the agent's argv.
    let calls = hc_stub::calls();
    let launch = calls.iter().find(|c| c.starts_with("run ")).expect("hc run was called");
    assert!(launch.contains("--on testbox"), "{launch}");
    assert!(launch.contains(&format!("--cwd {proj}")), "{launch}");
    assert!(launch.contains("-- claude ") && launch.contains("--session-id"), "{launch}");
    // The run dir was mirrored to the machine's home.
    assert!(std::path::Path::new(&home).join(".workbench/runs").join(&id).is_dir());

    // The run lists with its machine, filters by it, and the project picked it as default.
    let (_, runs) = send(&app, Method::GET, "/api/runs?host=testbox", None).await;
    assert_eq!(runs.as_array().unwrap().len(), 1);
    let (_, runs) = send(&app, Method::GET, "/api/runs?host=local", None).await;
    assert!(runs.as_array().unwrap().is_empty());
    let (_, runs) = send(&app, Method::GET, "/api/runs?host=h1", None).await;
    assert_eq!(runs.as_array().unwrap().len(), 1);

    // An explicit machine remembers itself as the project default.
    let (status, _) = send(&app, Method::POST, "/api/runs", Some(json!({ "project_id": "rp", "prompt": "again", "host": "testbox", "queue": true }))).await;
    assert_eq!(status, StatusCode::OK);
    let d: (Option<String>,) = sqlx::query_as("SELECT default_host_id FROM projects WHERE id = 'rp'").fetch_one(&state.pool).await.unwrap();
    assert_eq!(d.0.as_deref(), Some("h1"));

    let _ = std::fs::remove_dir_all(crate::services::adapters::run_dir(&id).unwrap());
}

#[tokio::test]
async fn create_run_refuses_unlaunchable_machines_and_hub_only_kinds() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    setup(&state, tmp.path()).await;

    // Not on the hub: the remote-only project has no local checkout.
    let (status, body) = send(&app, Method::POST, "/api/runs", Some(json!({ "project_id": "rp", "prompt": "x", "host": "local" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(body["error"].as_str().unwrap().contains("no checkout"));

    // Opencode is not installed there.
    sqlx::query("UPDATE hosts SET health_json = ? WHERE id = 'h1'")
        .bind(serde_json::to_string(&hosts::parse_health("HOME=/h\ntool.claude=1\ntool.opencode=0\nclaude_logged_in=1\n", "connected")).unwrap())
        .execute(&state.pool)
        .await
        .unwrap();
    let (status, body) = send(&app, Method::POST, "/api/runs", Some(json!({ "project_id": "rp", "prompt": "x", "engine": "opencode" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "opencode is not installed on testbox");

    // Disabled machine.
    sqlx::query("UPDATE hosts SET enabled = 0 WHERE id = 'h1'").execute(&state.pool).await.unwrap();
    let (status, body) = send(&app, Method::POST, "/api/runs", Some(json!({ "project_id": "rp", "prompt": "x" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "testbox is disabled");

    // Worktree-creating kinds are local-only.
    let (status, body) = send(&app, Method::POST, "/api/tsk/tasks/abc/dispatch", Some(json!({ "host": "testbox" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "tsk runs are local-only for now");
    let (status, body) = send(&app, Method::POST, "/api/coordinator-runs", Some(json!({ "project_id": "rp", "source": "x", "host": "testbox" }))).await;
    assert!(status == StatusCode::BAD_REQUEST || status == StatusCode::UNPROCESSABLE_ENTITY, "{status} {body}");
}

#[tokio::test]
async fn hosts_api_lists_updates_and_scans() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    setup(&state, tmp.path()).await;

    let (status, list) = send(&app, Method::GET, "/api/hosts", None).await;
    assert_eq!(status, StatusCode::OK);
    let list = list.as_array().unwrap();
    assert_eq!(list[0]["id"], "local");
    assert_eq!(list[1]["name"], "testbox");
    assert_eq!(list[1]["state"], "connected");
    assert_eq!(list[1]["removed"], false);
    assert_eq!(list[1]["health"]["claude_logged_in"], true);

    let (status, h) = send(&app, Method::PATCH, "/api/hosts/testbox", Some(json!({ "max_parallel": 3, "workspace_roots": ["/srv/code/"], "default_engine": "qwen" }))).await;
    assert_eq!(status, StatusCode::OK, "{h}");
    assert_eq!(h["max_parallel"], 3);
    assert_eq!(h["workspace_roots"], json!(["/srv/code"]));
    assert_eq!(h["default_engine"], "qwen");
    let (status, _) = send(&app, Method::PATCH, "/api/hosts/h1", Some(json!({ "workspace_roots": ["relative"] }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // A machine hc stops listing is kept, flagged removed.
    std::fs::write(hc_stub::dir().join("machines.json"), r#"{"machines":[]}"#).unwrap();
    let (_, list) = send(&app, Method::GET, "/api/hosts", None).await;
    assert_eq!(list[1]["removed"], true);
    assert_eq!(list[1]["state"], "removed");
}

#[tokio::test]
async fn projects_list_carries_locations() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let (_, proj) = setup(&state, tmp.path()).await;
    let (status, list) = send(&app, Method::GET, "/api/projects", None).await;
    assert_eq!(status, StatusCode::OK);
    let p = list.as_array().unwrap().iter().find(|p| p["id"] == "rp").unwrap();
    let locs = p["locations"].as_array().unwrap();
    // Remote-only: no local entry.
    assert_eq!(locs.len(), 1);
    assert_eq!(locs[0]["host_id"], "h1");
    assert_eq!(locs[0]["host_name"], "testbox");
    assert_eq!(locs[0]["path"], json!(proj));
    // Local-path consumers refuse it.
    let (status, _) = send(&app, Method::GET, "/api/projects/rp/git-status", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, one) = send(&app, Method::GET, "/api/projects/rp", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(one["locations"][0]["host_name"], "testbox");
}

fn queued_run(id: &str, host: Option<&str>, created: &str) -> RunRecord {
    let mut r = crate::services::runner::make_run_record(None, "/tmp".into(), None, id.into(), "p".into(), "claude".into(), "plan".into(), None, None, None, true);
    r.id = id.into();
    r.host_id = host.map(String::from);
    r.created_at = created.into();
    r
}

async fn insert(state: &AppState, r: &RunRecord, status: &str, activity: Option<&str>) {
    sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, activity, host_id, created_at) VALUES (?, '/tmp', ?, 'p', 'claude', 'interactive', 'plan', ?, ?, ?, ?)")
        .bind(&r.id)
        .bind(&r.title)
        .bind(status)
        .bind(activity)
        .bind(&r.host_id)
        .bind(&r.created_at)
        .execute(&state.pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn queue_caps_are_per_machine() {
    let _g = hc_stub::lock().await;
    let (tmp, state, _app) = test_app(None).await;
    setup(&state, tmp.path()).await; // h1: max_parallel 1, connected
    let none = std::collections::HashSet::new();

    // h1 is full (one working run): its older queued run is passed over for the hub's.
    insert(&state, &queued_run("busy", Some("h1"), "2026-01-01T00:00:00Z"), "interactive", Some("working")).await;
    insert(&state, &queued_run("remote-q", Some("h1"), "2026-01-02T00:00:00Z"), "queued", None).await;
    insert(&state, &queued_run("local-q", None, "2026-01-03T00:00:00Z"), "queued", None).await;
    let next = queue::next_eligible(&state.pool, &state.runner, &none).await.unwrap().unwrap();
    assert_eq!(next.id, "local-q");

    // The machine's slot frees when its run goes idle: now the older remote run goes first.
    sqlx::query("UPDATE runs SET activity = 'idle' WHERE id = 'busy'").execute(&state.pool).await.unwrap();
    let next = queue::next_eligible(&state.pool, &state.runner, &none).await.unwrap().unwrap();
    assert_eq!(next.id, "remote-q");

    // An offline machine takes nothing.
    hosts::set_view("h1", "testbox", "disconnected");
    let next = queue::next_eligible(&state.pool, &state.runner, &none).await.unwrap().unwrap();
    assert_eq!(next.id, "local-q");
    hosts::set_view("h1", "testbox", "connected");

    // Remote runs do not use the hub's slots.
    assert_eq!(state.runner.active_count_for(None).await, 0);
    assert_eq!(state.runner.active_count_for(Some("h1")).await, 0);
}

#[tokio::test]
async fn reconcile_skips_runs_on_offline_machines() {
    let _g = hc_stub::lock().await;
    let (tmp, state, _app) = test_app(None).await;
    setup(&state, tmp.path()).await;
    let mut remote = queued_run("rr", Some("h1"), "2026-01-01T00:00:00Z");
    remote.pty_session_id = Some("testbox/t9".into());
    insert(&state, &remote, "interactive", Some("working")).await;
    sqlx::query("UPDATE runs SET pty_session_id = 'testbox/t9' WHERE id = 'rr'").execute(&state.pool).await.unwrap();
    insert(&state, &queued_run("lr", None, "2026-01-01T00:00:00Z"), "interactive", Some("working")).await;

    // Machine offline: its run is left alone (terminal "missing" proves nothing); the hub's
    // run, whose terminal is also not listed, is completed.
    hc_stub::set_machines("testbox", "h1", "disconnected");
    hosts::set_view("h1", "testbox", "disconnected");
    state.runner.reconcile_terminals().await.unwrap();
    let st = |id: &'static str| {
        let pool = state.pool.clone();
        async move { sqlx::query_as::<_, (String,)>("SELECT status FROM runs WHERE id = ?").bind(id).fetch_one(&pool).await.unwrap().0 }
    };
    assert_eq!(st("rr").await, "interactive");
    assert_eq!(st("lr").await, "completed");
    let (_, run) = send(&_app, Method::GET, "/api/runs/rr", None).await;
    assert_eq!(run["host_state"], "offline");

    // Back online and the terminal really gone: it completes.
    hc_stub::set_machines("testbox", "h1", "connected");
    hosts::set_view("h1", "testbox", "connected");
    state.runner.reconcile_terminals().await.unwrap();
    assert_eq!(st("rr").await, "completed");
}
