//! Endpoint tests for the UX audit API changes (issue #4): Make output
//! masking, notes tree, conditional quick-note delete, project duplicates,
//! MCP calls status filter, Pulse `project_id` and Slack empty search.

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::tests::{json_body, test_app};
use crate::{
    mcp::pipeline::{self, Outcome},
    services::make,
    state::AppState,
};

/// A generated-style token: `wb_` + 64 hex.
const TOK: &str = "wb_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd";
/// A token whose URL-encoded forms differ from the raw one.
const SPECIAL_TOK: &str = "wb_tok+a/b=1%2 0123456789xyz9";
const TAIL: usize = 256 * 1024;

async fn send(app: &Router, method: Method, uri: &str, token: Option<&str>, body: Option<Value>) -> axum::response::Response {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        b = b.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    app.clone().oneshot(req).await.unwrap()
}

async fn get_json(app: &Router, uri: &str, token: Option<&str>) -> (StatusCode, Value) {
    let res = send(app, Method::GET, uri, token, None).await;
    let status = res.status();
    (status, json_body(res).await)
}

fn state_dir(state: &AppState) -> std::path::PathBuf {
    make::state_dir_for(&state.config.db_path)
}

/// Writes a job directory by hand (no `make` run).
fn write_job(state: &AppState, id: &str, pid: i32, exit_code: Option<i32>, log: &[u8]) -> std::path::PathBuf {
    let dir = make::jobs_dir(&state_dir(state)).join(id);
    std::fs::create_dir_all(&dir).unwrap();
    let meta = json!({
        "id": id, "source": "workbench", "source_name": "Workbench", "dir": "/tmp",
        "target": "leak", "pid": pid, "started_at": "2026-12-13T00:00:00Z"
    });
    std::fs::write(dir.join("meta.json"), meta.to_string()).unwrap();
    std::fs::write(dir.join("output.log"), log).unwrap();
    if let Some(c) = exit_code {
        std::fs::write(dir.join("exit_code"), format!("{c}\n")).unwrap();
    }
    dir
}

const DEAD_PID: i32 = 99_999_999;

fn encoded_forms(token: &str) -> (String, String) {
    let form: String = url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
    let comp = form.replace('+', "%20");
    (form, comp)
}

// ------------------------------------------------------------------ masking

#[tokio::test]
async fn finished_job_output_is_masked_and_log_scrubbed_once() {
    let (_tmp, state, app) = test_app(Some(SPECIAL_TOK)).await;
    let (form, comp) = encoded_forms(SPECIAL_TOK);
    assert_ne!(form, SPECIAL_TOK);
    let log = format!("$ make leak\nraw {SPECIAL_TOK}\nform {form}\ncomp {comp}\nend\n");
    let dir = write_job(&state, "20261213000000-aaaaaa", DEAD_PID, Some(0), log.as_bytes());

    let (st, v) = get_json(&app, "/api/make/jobs/20261213000000-aaaaaa", Some(SPECIAL_TOK)).await;
    assert_eq!(st, StatusCode::OK);
    let out = v["output"].as_str().unwrap();
    assert_eq!(out, "$ make leak\nraw ••••••xyz9\nform ••••••xyz9\ncomp ••••••xyz9\nend\n");

    let on_disk = std::fs::read_to_string(dir.join("output.log")).unwrap();
    assert_eq!(on_disk, out, "the rest of the log is byte-identical");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join("output.log")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    assert!(!dir.join("output.log.tmp").exists());

    // A second read changes nothing.
    let before = std::fs::metadata(dir.join("output.log")).unwrap().modified().unwrap();
    let (_, v2) = get_json(&app, "/api/make/jobs/20261213000000-aaaaaa", Some(SPECIAL_TOK)).await;
    assert_eq!(v2["output"], v["output"]);
    assert_eq!(std::fs::read_to_string(dir.join("output.log")).unwrap(), on_disk);
    assert_eq!(std::fs::metadata(dir.join("output.log")).unwrap().modified().unwrap(), before);
}

#[tokio::test]
async fn short_token_is_masked_without_suffix() {
    let short = "wb_explicit_tok";
    let (_tmp, state, app) = test_app(Some(short)).await;
    write_job(&state, "20261213000000-bbbbbb", DEAD_PID, Some(1), format!("url ?token={short}\n").as_bytes());
    let (_, v) = get_json(&app, "/api/make/jobs/20261213000000-bbbbbb", Some(short)).await;
    assert_eq!(v["output"], "url ?token=••••••\n");
}

#[tokio::test]
async fn running_job_is_masked_on_read_without_touching_its_log() {
    let (_tmp, state, app) = test_app(Some(TOK)).await;
    let log = format!("serving at http://x/?token={TOK}\n");
    let dir = write_job(&state, "20261213000000-cccccc", std::process::id() as i32, None, log.as_bytes());
    let (_, v) = get_json(&app, "/api/make/jobs/20261213000000-cccccc", Some(TOK)).await;
    assert_eq!(v["status"], "running");
    assert_eq!(v["output"], "serving at http://x/?token=••••••abcd\n");
    assert_eq!(std::fs::read_to_string(dir.join("output.log")).unwrap(), log);
}

#[tokio::test]
async fn lost_job_is_masked_on_read_only() {
    let (_tmp, state, app) = test_app(Some(TOK)).await;
    let log = format!("token {TOK}\n");
    let dir = write_job(&state, "20261213000000-dddddd", DEAD_PID, None, log.as_bytes());
    let (_, v) = get_json(&app, "/api/make/jobs/20261213000000-dddddd", Some(TOK)).await;
    assert_eq!(v["status"], "lost");
    assert_eq!(v["output"], "token ••••••abcd\n");
    assert_eq!(std::fs::read_to_string(dir.join("output.log")).unwrap(), log);
}

#[tokio::test]
async fn token_straddling_the_tail_window_never_leaks_a_fragment() {
    let (_tmp, state, app) = test_app(Some(TOK)).await;
    // The 256 KiB tail starts 20 bytes before the end of the token.
    let head = "start\n".to_string() + &"a".repeat(1000);
    let after = "\n".to_string() + &"y".repeat(TAIL - 21);
    let log = format!("{head}{TOK}{after}");
    assert!(log.len() - TAIL > head.len() && log.len() - TAIL < head.len() + TOK.len());
    write_job(&state, "20261213000000-eeeeee", std::process::id() as i32, None, log.as_bytes());
    let (_, v) = get_json(&app, "/api/make/jobs/20261213000000-eeeeee", Some(TOK)).await;
    let out = v["output"].as_str().unwrap();
    assert_eq!(v["output_truncated"], true);
    assert!(!out.contains(&TOK[TOK.len() - 20..TOK.len() - 4]), "a token fragment leaked");
    assert!(out.starts_with('y'));
}

#[cfg(unix)]
#[tokio::test]
async fn failed_scrub_is_logged_and_the_response_is_still_masked() {
    use std::os::unix::fs::PermissionsExt;
    let (_tmp, state, app) = test_app(Some(TOK)).await;
    let log = format!("x {TOK}\n");
    let dir = write_job(&state, "20261213000000-ffffff", DEAD_PID, Some(0), log.as_bytes());
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let (st, v) = get_json(&app, "/api/make/jobs/20261213000000-ffffff", Some(TOK)).await;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["output"], "x ••••••abcd\n");
    assert_eq!(std::fs::read_to_string(dir.join("output.log")).unwrap(), log);
}

#[tokio::test]
async fn no_token_configured_leaves_output_and_log_unchanged() {
    let (_tmp, state, app) = test_app(None).await;
    let log = format!("x {TOK}\n");
    let dir = write_job(&state, "20261213000000-gggggg", DEAD_PID, Some(0), log.as_bytes());
    let (_, v) = get_json(&app, "/api/make/jobs/20261213000000-gggggg", None).await;
    assert_eq!(v["output"], log.as_str());
    assert_eq!(std::fs::read_to_string(dir.join("output.log")).unwrap(), log);
}

#[tokio::test]
async fn job_list_has_no_output_and_mcp_and_diagnosis_are_masked() {
    let (_tmp, state, app) = test_app(Some(TOK)).await;
    let log = format!("error: bad token {TOK}\n");
    write_job(&state, "20261213000000-hhhhhh", std::process::id() as i32, None, log.as_bytes());
    write_job(&state, "20261213000001-iiiiii", DEAD_PID, Some(2), log.as_bytes());

    let (_, list) = get_json(&app, "/api/make/jobs", Some(TOK)).await;
    let list = list.as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|j| j.get("output").is_none()));

    let o = pipeline::invoke(&state, "external", "make_list", json!({ "what": "job", "job_id": "20261213000000-hhhhhh" })).await;
    match o {
        Outcome::Ok(v) => assert_eq!(v["output"], "error: bad token ••••••abcd\n"),
        other => panic!("expected the job, got {other:?}"),
    }

    let (target, text) = super::make::diagnosis_input(&state, "20261213000001-iiiiii").unwrap().unwrap();
    assert_eq!(target, "leak");
    assert_eq!(text, "error: bad token ••••••abcd\n");
    assert!(super::make::diagnosis_input(&state, "20261213000000-hhhhhh").unwrap().is_none());
}

#[tokio::test]
async fn startup_sweep_scrubs_finished_logs_only() {
    let (_tmp, state, _app) = test_app(Some(TOK)).await;
    let log = format!("old {TOK}\n");
    let done = write_job(&state, "20261213000000-jjjjjj", DEAD_PID, Some(0), log.as_bytes());
    let lost = write_job(&state, "20261213000000-kkkkkk", DEAD_PID, None, log.as_bytes());

    make::sweep_logs(&state_dir(&state), "");
    assert_eq!(std::fs::read_to_string(done.join("output.log")).unwrap(), log, "no token: no sweep");

    make::sweep_logs(&state_dir(&state), TOK);
    assert_eq!(std::fs::read_to_string(done.join("output.log")).unwrap(), "old ••••••abcd\n");
    assert_eq!(std::fs::read_to_string(lost.join("output.log")).unwrap(), log);
}

// --------------------------------------------------------------- notes tree

fn write(path: &std::path::Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn vault(tmp: &tempfile::TempDir) -> std::path::PathBuf {
    tmp.path().join("vault")
}

fn rel_paths(v: &Value) -> Vec<String> {
    let arr = v.as_array().or_else(|| v["entries"].as_array()).unwrap();
    let mut out: Vec<String> = arr.iter().map(|e| e["rel_path"].as_str().unwrap().to_string()).collect();
    out.sort();
    out
}

fn seed_vault(tmp: &tempfile::TempDir) {
    let v = vault(tmp);
    write(&v.join("a/visible.md"), "# Visible\nhello\n");
    write(&v.join("a/.hidden/y.md"), "# Y\nmermaid hidden\n");
    write(&v.join(".stversions/x.md"), "# X\nmermaid old version\n");
    write(&v.join("Projects/p.md"), "# P\nmermaid diagram here\n");
    write(&v.join("Projects/sub/q.md"), "# Q\nnothing\n");
    write(&v.join("node_modules/z.md"), "# Z\n");
    std::fs::create_dir_all(v.join("Empty")).unwrap();
}

#[tokio::test]
async fn notes_tree_hides_dot_folders_for_every_source() {
    let (tmp, state, app) = test_app(None).await;
    seed_vault(&tmp);
    let m = tmp.path().join("meetings");
    write(&m.join(".stversions/2026-01-01 0900 Old.md"), "old");
    write(&m.join("2026-12-01 1000 weekly.md"), "---\ntitle: Weekly sync\n---\nAgenda\n");
    write(&m.join("2026-12-02 1100 Standup.md"), "No frontmatter\n");

    // A project whose root itself sits under a dot-folder.
    let proj = tmp.path().join(".dotparent/proj");
    write(&proj.join("README.md"), "# Readme\n");
    write(&proj.join(".git/notes.md"), "x");
    write(&proj.join(".cache/c.md"), "x");
    sqlx::query("INSERT INTO projects (id, name, path, kind, discovered_auto, pinned, created_at) VALUES ('pn', 'proj', ?, 'repo', 0, 0, '2026-01-01T00:00:00Z')")
        .bind(proj.to_string_lossy().to_string())
        .execute(&state.pool)
        .await
        .unwrap();

    let (_, v) = get_json(&app, "/api/notes/tree?source=obsidian", None).await;
    assert_eq!(rel_paths(&v), ["Projects/p.md", "Projects/sub/q.md", "a/visible.md"]);

    let (_, v) = get_json(&app, "/api/notes/tree?source=meetings", None).await;
    assert_eq!(rel_paths(&v), ["2026-12-01 1000 weekly.md", "2026-12-02 1100 Standup.md"]);
    let arr = v.as_array().unwrap();
    let weekly = arr.iter().find(|e| e["name"] == "2026-12-01 1000 weekly.md").unwrap();
    assert_eq!(weekly["title"], "Weekly sync");
    assert_eq!(weekly["meeting_title"], "weekly");
    let standup = arr.iter().find(|e| e["name"] == "2026-12-02 1100 Standup.md").unwrap();
    assert!(standup.get("title").is_none());
    assert_eq!(standup["meeting_title"], "Standup");

    let (_, v) = get_json(&app, "/api/meetings", None).await;
    assert_eq!(rel_paths(&v), ["2026-12-01 1000 weekly.md", "2026-12-02 1100 Standup.md"]);

    let (_, v) = get_json(&app, "/api/notes/tree?source=project&project_id=pn", None).await;
    assert_eq!(rel_paths(&v), ["README.md"]);
}

#[tokio::test]
async fn notes_tree_folder_filter_and_escapes() {
    let (tmp, _state, app) = test_app(None).await;
    seed_vault(&tmp);
    let outside = tmp.path().join("outside");
    write(&outside.join("secret.md"), "secret");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, vault(&tmp).join("link")).unwrap();

    let (st, v) = get_json(&app, "/api/notes/tree?source=obsidian&folder=Projects", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rel_paths(&v), ["Projects/p.md", "Projects/sub/q.md"]);

    // Rejected even when the source root is not configured.
    let (st, _) = get_json(&app, "/api/notes/tree?source=project&project_id=missing&folder=../x", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let abs = urlencoding(&outside.to_string_lossy());
    for bad in ["../outside".to_string(), abs, "link".to_string(), "Projects/../../outside".to_string(), ".stversions".to_string()] {
        let (st, v) = get_json(&app, &format!("/api/notes/tree?source=obsidian&folder={bad}"), None).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "folder={bad}: {v}");
    }
}

fn urlencoding(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

#[tokio::test]
async fn notes_tree_envelope_lists_folders_and_mode() {
    let (tmp, _state, app) = test_app(None).await;
    seed_vault(&tmp);
    let (_, bare) = get_json(&app, "/api/notes/tree?source=obsidian&folder=Projects", None).await;
    assert!(bare.is_array());

    for uri in [
        "/api/notes/tree?source=obsidian&envelope=true",
        "/api/notes/tree?source=obsidian&envelope=true&q=zzz&limit=1",
        "/api/notes/tree?source=obsidian&envelope=true&folder=Projects",
    ] {
        let (_, v) = get_json(&app, uri, None).await;
        assert_eq!(v["folders"], json!(["a", "Empty", "Projects"]), "{uri}");
        assert_eq!(v["mode"], "files");
        assert!(v["entries"].is_array());
    }
    let (_, v) = get_json(&app, "/api/notes/tree?source=obsidian&envelope=true&folder=Projects", None).await;
    assert_eq!(rel_paths(&v), ["Projects/p.md", "Projects/sub/q.md"]);
}

async fn enable_vault_index(state: &AppState, ollama_url: &str) {
    let mut s = crate::db::get_settings(&state.pool).await.unwrap();
    s.vault_rag_enabled = true;
    s.vault_rag_ollama_url = ollama_url.to_string();
    crate::db::save_settings(&state.pool, &s).await.unwrap();
}

#[tokio::test]
async fn content_search_returns_ranked_notes_without_dot_folders() {
    let (tmp, state, app) = test_app(None).await;
    seed_vault(&tmp);
    write(&vault(&tmp).join("a/twice.md"), "# Twice\nmermaid one\n\n## Again\nmermaid two\n");

    // Off: 409.
    let res = send(&app, Method::GET, "/api/notes/tree?source=obsidian&scope=content&q=mermaid", None, None).await;
    assert_eq!(res.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(res).await, json!({ "error": "vault index unavailable" }));

    // On but empty index: 409.
    enable_vault_index(&state, "http://127.0.0.1:1").await;
    let (st, v) = get_json(&app, "/api/notes/tree?source=obsidian&scope=content&q=mermaid", None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(v, json!({ "error": "vault index unavailable" }));

    // Indexed (keyword only: nothing listens on the Ollama url).
    crate::services::vault_rag::sync_vault(&state, false).await;
    let (st, v) = get_json(&app, "/api/notes/tree?source=obsidian&scope=content&q=mermaid&envelope=true", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["mode"], "keyword");
    assert_eq!(v["folders"], json!(["a", "Empty", "Projects"]));
    let paths: Vec<&str> = v["entries"].as_array().unwrap().iter().map(|e| e["rel_path"].as_str().unwrap()).collect();
    assert_eq!(paths.len(), 2, "{paths:?}");
    assert!(paths.contains(&"Projects/p.md") && paths.contains(&"a/twice.md"));
    assert!(v["entries"].as_array().unwrap().iter().all(|e| !e["preview"].as_str().unwrap().is_empty()));

    // Bare array by default, also with scope=content and folder.
    let (_, bare) = get_json(&app, "/api/notes/tree?source=obsidian&scope=content&q=mermaid&folder=Projects", None).await;
    assert_eq!(rel_paths(&bare), ["Projects/p.md"]);

    // Content scope is Obsidian only.
    let (st, _) = get_json(&app, "/api/notes/tree?source=meetings&scope=content&q=mermaid", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = get_json(&app, "/api/notes/tree?source=project&project_id=x&scope=content&q=mermaid", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

/// A stand-in for Ollama's `/api/embed`: the same unit vector for every input.
async fn fake_ollama() -> String {
    use axum::{routing::post, Json};
    async fn embed(Json(body): Json<Value>) -> Json<Value> {
        let n = body["input"].as_array().map(|a| a.len()).unwrap_or(1);
        let mut v = vec![0.0f32; 8];
        v[0] = 1.0;
        Json(json!({ "embeddings": vec![v; n] }))
    }
    let app = Router::new().route("/api/embed", post(embed));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}")
}

#[tokio::test]
async fn content_search_reports_semantic_mode_when_vectors_work() {
    let (tmp, state, app) = test_app(None).await;
    seed_vault(&tmp);
    let url = fake_ollama().await;
    enable_vault_index(&state, &url).await;
    crate::services::vault_rag::sync_vault(&state, false).await;
    let (st, v) = get_json(&app, "/api/notes/tree?source=obsidian&scope=content&q=mermaid&envelope=true", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["mode"], "semantic");
    let paths = rel_paths(&v);
    assert!(paths.contains(&"Projects/p.md".to_string()));
    assert!(paths.iter().all(|p| !p.starts_with('.') && !p.contains("/.")), "{paths:?}");
    let mut dedup = paths.clone();
    dedup.dedup();
    assert_eq!(dedup, paths);
}

#[tokio::test]
async fn mcp_notes_find_keeps_the_plain_listing() {
    let (tmp, state, _app) = test_app(None).await;
    seed_vault(&tmp);
    let o = pipeline::invoke(&state, "external", "notes_find", json!({ "mode": "tree", "envelope": true, "folder": "Projects" })).await;
    match o {
        Outcome::Ok(Value::Array(a)) => assert_eq!(a.len(), 3),
        other => panic!("expected a bare array, got {other:?}"),
    }
}

// -------------------------------------------------------------- quick notes

async fn create_note(app: &Router, title: &str, body: &str) -> String {
    let res = send(app, Method::POST, "/api/quick-notes", None, Some(json!({ "title": title, "body": body }))).await;
    assert_eq!(res.status(), StatusCode::OK);
    json_body(res).await["id"].as_str().unwrap().to_string()
}

async fn delete_if_blank(app: &Router, id: &str) -> (StatusCode, Value) {
    let res = send(app, Method::DELETE, &format!("/api/quick-notes/{id}?if_blank=true"), None, None).await;
    let st = res.status();
    (st, json_body(res).await)
}

async fn note_exists(state: &AppState, id: &str) -> bool {
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM quick_notes WHERE id = ?")
        .bind(id)
        .fetch_one(&state.pool)
        .await
        .unwrap()
        == 1
}

#[tokio::test]
async fn blank_untouched_note_is_deleted_once() {
    let (_tmp, state, app) = test_app(None).await;
    for body in ["", "  \n\t "] {
        let id = create_note(&app, "Untitled note", body).await;
        let (st, v) = delete_if_blank(&app, &id).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v, json!({ "ok": true, "id": id }));
        assert!(!note_exists(&state, &id).await);
        let fts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM quick_notes_fts WHERE note_id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(fts, 0);
        let (st, _) = delete_if_blank(&app, &id).await;
        assert_eq!(st, StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn touched_or_titled_notes_are_never_conditionally_deleted() {
    let (_tmp, state, app) = test_app(None).await;
    let edits: Vec<(&str, Method, &str, Option<Value>)> = vec![
        ("body edit", Method::PATCH, "", Some(json!({ "body": "x" }))),
        ("title edit", Method::PATCH, "", Some(json!({ "title": "Untitled note" }))),
        ("append", Method::POST, "/append", Some(json!({ "text": "more" }))),
        ("trash", Method::POST, "/trash", None),
        ("promotion", Method::POST, "/promotions", Some(json!({ "kind": "task", "label": "T" }))),
    ];
    for (what, method, suffix, body) in edits {
        let id = create_note(&app, "Untitled note", "").await;
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        let res = send(&app, method, &format!("/api/quick-notes/{id}{suffix}"), None, body).await;
        assert!(res.status().is_success(), "{what}: {}", res.status());
        let (st, v) = delete_if_blank(&app, &id).await;
        assert_eq!(st, StatusCode::CONFLICT, "{what}");
        assert_eq!(v, json!({ "error": "note not blank" }));
        assert!(note_exists(&state, &id).await, "{what}");
    }

    // Edited back to blank, and trashed then restored: still touched.
    let id = create_note(&app, "Untitled note", "").await;
    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    send(&app, Method::PATCH, &format!("/api/quick-notes/{id}"), None, Some(json!({ "body": "x" }))).await;
    send(&app, Method::PATCH, &format!("/api/quick-notes/{id}"), None, Some(json!({ "body": "" }))).await;
    assert_eq!(delete_if_blank(&app, &id).await.0, StatusCode::CONFLICT);
    let id = create_note(&app, "Untitled note", "").await;
    send(&app, Method::POST, &format!("/api/quick-notes/{id}/trash"), None, None).await;
    send(&app, Method::POST, &format!("/api/quick-notes/{id}/restore"), None, None).await;
    assert_eq!(delete_if_blank(&app, &id).await.0, StatusCode::CONFLICT);

    // A checkbox toggle needs a checkbox, so the body is not blank anyway.
    let id = create_note(&app, "Untitled note", "- [ ] a").await;
    send(&app, Method::POST, &format!("/api/quick-notes/{id}/checkbox"), None, Some(json!({ "index": 0 }))).await;
    assert_eq!(delete_if_blank(&app, &id).await.0, StatusCode::CONFLICT);

    for (title, body) in [("Meeting", ""), ("Untitled note", "hello")] {
        let id = create_note(&app, title, body).await;
        assert_eq!(delete_if_blank(&app, &id).await.0, StatusCode::CONFLICT, "{title}/{body}");
        assert!(note_exists(&state, &id).await);
    }
}

#[tokio::test]
async fn plain_delete_is_unchanged_and_racing_edit_wins_or_loses_cleanly() {
    let (_tmp, state, app) = test_app(None).await;
    for q in ["", "?if_blank=false"] {
        let id = create_note(&app, "Meeting", "notes").await;
        let res = send(&app, Method::DELETE, &format!("/api/quick-notes/{id}{q}"), None, None).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert!(!note_exists(&state, &id).await);
    }

    for _ in 0..5 {
        let id = create_note(&app, "Untitled note", "").await;
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        let uri = format!("/api/quick-notes/{id}");
        let del_uri = format!("{uri}?if_blank=true");
        let (patch, del) = tokio::join!(
            send(&app, Method::PATCH, &uri, None, Some(json!({ "body": "edit" }))),
            send(&app, Method::DELETE, &del_uri, None, None),
        );
        match (patch.status(), del.status()) {
            (StatusCode::OK, StatusCode::CONFLICT) => {
                let body: String = sqlx::query_scalar("SELECT body FROM quick_notes WHERE id = ?")
                    .bind(&id)
                    .fetch_one(&state.pool)
                    .await
                    .unwrap();
                assert_eq!(body, "edit");
            }
            (StatusCode::NOT_FOUND, StatusCode::OK) => assert!(!note_exists(&state, &id).await),
            other => panic!("both or neither won: {other:?}"),
        }
    }
}

// ----------------------------------------------------------------- projects

async fn insert_project(state: &AppState, tmp: &tempfile::TempDir, id: &str, repo: Option<&str>, created: &str) {
    let path = tmp.path().join("workspace").join(id);
    std::fs::create_dir_all(&path).unwrap();
    sqlx::query("INSERT INTO projects (id, name, path, kind, github_repo, discovered_auto, pinned, created_at) VALUES (?, ?, ?, 'repo', ?, 0, 0, ?)")
        .bind(id)
        .bind(format!("name-{id}"))
        .bind(path.to_string_lossy().to_string())
        .bind(repo)
        .bind(created)
        .execute(&state.pool)
        .await
        .unwrap();
}

fn dup_of(list: &Value, id: &str) -> Value {
    list.as_array().unwrap().iter().find(|p| p["id"] == id).unwrap().get("duplicate_of").cloned().unwrap_or(Value::Null)
}

#[tokio::test]
async fn projects_on_one_repo_get_duplicate_of() {
    let (tmp, state, app) = test_app(None).await;
    insert_project(&state, &tmp, "a", Some("Org/Repo"), "2026-01-01T00:00:00Z").await;
    insert_project(&state, &tmp, "b", Some("org/repo.git"), "2026-02-01T00:00:00Z").await;
    insert_project(&state, &tmp, "none", None, "2026-03-01T00:00:00Z").await;
    insert_project(&state, &tmp, "solo", Some("org/other"), "2026-03-01T00:00:00Z").await;

    let (_, v) = get_json(&app, "/api/projects", None).await;
    assert_eq!(dup_of(&v, "a"), "b");
    assert_eq!(dup_of(&v, "b"), "a");
    assert_eq!(dup_of(&v, "none"), Value::Null);
    assert_eq!(dup_of(&v, "solo"), Value::Null);
    let a = v.as_array().unwrap().iter().find(|p| p["id"] == "a").unwrap();
    assert_eq!(a["github_repo"], "Org/Repo");
    assert_eq!(a["name"], "name-a");
    assert!(v.as_array().unwrap().iter().find(|p| p["id"] == "none").unwrap().get("duplicate_of").is_none());

    insert_project(&state, &tmp, "c", Some("ORG/REPO"), "2026-04-01T00:00:00Z").await;
    let (_, v) = get_json(&app, "/api/projects", None).await;
    assert_eq!(dup_of(&v, "a"), "b");
    assert_eq!(dup_of(&v, "b"), "a");
    assert_eq!(dup_of(&v, "c"), "a");

    match pipeline::invoke(&state, "external", "projects_list", json!({})).await {
        Outcome::Ok(m) => {
            assert_eq!(dup_of(&m, "c"), "a");
            assert_eq!(dup_of(&m, "none"), Value::Null);
        }
        other => panic!("expected projects, got {other:?}"),
    }
}

// ---------------------------------------------------------------- mcp calls

#[tokio::test]
async fn mcp_calls_filter_by_status() {
    let (_tmp, state, app) = test_app(None).await;
    for (client, status) in [
        ("external", "ok"),
        ("external", "error"),
        ("external", "needs_confirmation"),
        ("external", "denied"),
        ("frontdoor:c1", "ok"),
        ("frontdoor:c1", "error"),
    ] {
        crate::mcp::confirm::log_call(&state.pool, client, "projects_list", &json!({}), "read", false, status, None, 1).await;
    }
    let statuses = |v: &Value| -> Vec<String> {
        v.as_array().unwrap().iter().map(|c| c["status"].as_str().unwrap().to_string()).collect()
    };
    let (_, v) = get_json(&app, "/api/mcp/calls", None).await;
    assert_eq!(v.as_array().unwrap().len(), 6);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=ok", None).await;
    assert_eq!(statuses(&v), ["ok", "ok"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=error&client=frontdoor:c1", None).await;
    assert_eq!(statuses(&v), ["error"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=error&chat_id=c1&limit=5", None).await;
    assert_eq!(statuses(&v), ["error"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=ok&limit=1", None).await;
    assert_eq!(statuses(&v), ["ok"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=denied", None).await;
    assert_eq!(statuses(&v), ["denied"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=needs_confirmation", None).await;
    assert_eq!(statuses(&v), ["needs_confirmation"]);
    let (_, v) = get_json(&app, "/api/mcp/calls?status=pending", None).await;
    assert_eq!(statuses(&v), ["needs_confirmation"]);
    let (st, _) = get_json(&app, "/api/mcp/calls?status=bogus", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

// -------------------------------------------------------------------- pulse

async fn waiting_run(state: &AppState, project_id: &str, title: &str) {
    let run = crate::services::runner::make_run_record(
        Some(project_id.to_string()),
        "/tmp".into(),
        None,
        title.into(),
        "p".into(),
        "claude".into(),
        "plan".into(),
        None,
        None,
        None,
        true,
    );
    let id = run.id.clone();
    state.runner.create_and_maybe_start(run, false).await.unwrap();
    sqlx::query("UPDATE runs SET status = 'waiting_for_input' WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await
        .unwrap();
}

fn titles(v: &Value) -> Vec<String> {
    let mut t: Vec<String> = v["waiting_runs"].as_array().unwrap().iter().map(|r| r["title"].as_str().unwrap().to_string()).collect();
    t.sort();
    t
}

#[tokio::test]
async fn pulse_project_id_limits_and_caches_separately() {
    let (tmp, state, app) = test_app(None).await;
    let p1 = uuid::Uuid::new_v4().to_string();
    let p2 = uuid::Uuid::new_v4().to_string();
    insert_project(&state, &tmp, &p1, None, "2026-01-01T00:00:00Z").await;
    insert_project(&state, &tmp, &p2, None, "2026-01-02T00:00:00Z").await;
    waiting_run(&state, &p1, "run one").await;
    waiting_run(&state, &p2, "run two").await;

    let (st, v) = get_json(&app, &format!("/api/pulse?scope=all&project_id={p1}"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(titles(&v), ["run one"]);
    assert_eq!(v["project_id"], p1.as_str());
    assert_eq!(v["scope"], "all");
    assert!(v["prs"].as_array().unwrap().is_empty());
    assert!(v["dirty_repos"].as_array().unwrap().iter().all(|d| d["project_id"] == p1.as_str()));
    assert!(v["blocked_tasks"].is_array());
    let key1 = format!("project:{p1}");
    let first = super::pulse::cache_fetched_at(&key1).await.unwrap();

    // Without project_id: today's response (both runs, no project_id echo).
    for uri in ["/api/pulse?scope=all", "/api/pulse?scope=all&project_id="] {
        let (_, v) = get_json(&app, uri, None).await;
        assert_eq!(titles(&v), ["run one", "run two"], "{uri}");
        assert!(v.get("project_id").is_none());
        assert_eq!(v["scope"], "all");
    }
    let (_, v) = get_json(&app, "/api/pulse", None).await;
    assert_eq!(v["scope"], "pinned");
    assert!(v.get("project_id").is_none());

    // project_id wins over scope.
    let (_, v) = get_json(&app, &format!("/api/pulse?scope=pinned&project_id={p2}"), None).await;
    assert_eq!(titles(&v), ["run two"]);

    // Refreshing one project touches only its own entry.
    let key2 = format!("project:{p2}");
    let other_before = super::pulse::cache_fetched_at(&key2).await.unwrap();
    let res = send(&app, Method::POST, &format!("/api/pulse/refresh?project_id={p1}"), None, None).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(json_body(res).await["project_id"], p1.as_str());
    assert!(super::pulse::cache_fetched_at(&key1).await.unwrap() > first);
    assert_eq!(super::pulse::cache_fetched_at(&key2).await.unwrap(), other_before);

    let res = send(&app, Method::GET, "/api/pulse?project_id=nope", None, None).await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert_eq!(json_body(res).await, json!({ "error": "Project not found" }));
}

// -------------------------------------------------------------------- slack

#[cfg(unix)]
#[tokio::test]
async fn slack_search_route_returns_empty_list_or_plain_502() {
    use std::os::unix::fs::PermissionsExt;
    let (tmp, state, app) = test_app(None).await;
    let cli = |name: &str, script: &str| {
        let p = tmp.path().join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p.to_string_lossy().into_owned()
    };
    let empty = cli("empty", "echo '- Searching...'; echo 'No channels found'");
    let blank = cli("blank", "true");
    let failing = cli("failing", "echo 'TypeError at frame' >&2; exit 1");

    for (program, kind) in [(&empty, "channels"), (&blank, "channels"), (&empty, "people")] {
        state.slack.set_search_cli(program);
        let (st, v) = get_json(&app, &format!("/api/slack/search?kind={kind}&q=x"), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v, json!([]));
    }
    state.slack.set_search_cli(&failing);
    let (st, v) = get_json(&app, "/api/slack/search?kind=channels&q=x", None).await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert_eq!(v, json!({ "error": "Slack search failed. Check that slackcli is signed in." }));
}

#[tokio::test]
async fn project_issues_route_has_no_truncation_header_for_untruncated_list() {
    let (tmp, state, app) = test_app(None).await;
    insert_project(&state, &tmp, "norepo", None, "2026-01-01T00:00:00Z").await;
    let res = send(&app, Method::GET, "/api/projects/norepo/issues", None, None).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get("x-result-truncated").is_none());
    assert_eq!(json_body(res).await, json!([]));
    match pipeline::invoke(&state, "external", "issues_list", json!({ "project_id": "norepo" })).await {
        Outcome::Ok(v) => assert_eq!(v, json!([])),
        other => panic!("expected [], got {other:?}"),
    }
}

// ---- per-run model + effort ----

#[tokio::test]
async fn agents_report_model_and_effort_capabilities() {
    let (_tmp, _state, app) = test_app(None).await;
    let (st, v) = get_json(&app, "/api/agents", None).await;
    assert_eq!(st, StatusCode::OK);
    let caps = |id: &str| v.as_array().unwrap().iter().find(|a| a["id"] == id).unwrap()["capabilities"].clone();
    assert_eq!(caps("claude"), json!({ "usage": true, "models": true, "custom_model": true, "efforts": ["low", "medium", "high", "xhigh", "max"] }));
    assert_eq!(caps("agy"), json!({ "usage": true, "models": true, "custom_model": false, "efforts": ["none", "low", "medium", "high", "xhigh", "max"] }));
    assert_eq!(caps("opencode"), json!({ "usage": false, "models": true, "custom_model": false, "efforts": ["low", "medium", "high"] }));
    assert_eq!(caps("qwen"), json!({ "usage": false, "models": true, "custom_model": true, "efforts": ["none", "low", "medium", "high", "xhigh", "max"] }));
}

#[tokio::test]
async fn engine_models_route_lists_and_rejects_unknown_engines() {
    let (_tmp, state, app) = test_app(None).await;
    let (st, v) = get_json(&app, "/api/engines/claude/models?refresh=1", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["custom"], true);
    assert_eq!(v["error"], Value::Null);
    assert_eq!(v["models"][0], json!({ "id": "fable", "label": "Fable" }));
    assert_eq!(v["models"].as_array().unwrap().len(), 4);

    sqlx::query("INSERT INTO agent_endpoints (id, name, base_url, models_json, created_at, updated_at) VALUES ('ep', 'EP', 'http://x/v1', '[\"m1\"]', 'n', 'n')")
        .execute(&state.pool)
        .await
        .unwrap();
    let (_, v) = get_json(&app, "/api/engines/opencode/models", None).await;
    assert_eq!(v["custom"], false);
    let ids: Vec<&str> = v["models"].as_array().unwrap().iter().filter_map(|m| m["id"].as_str()).collect();
    assert!(ids.contains(&"ep/m1"), "{ids:?}");

    let (st, _) = get_json(&app, "/api/engines/bogus/models", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn invalid_effort_is_rejected_on_every_write_path() {
    let (_tmp, _state, app) = test_app(None).await;
    let res = send(&app, Method::POST, "/api/runs", None, Some(json!({ "prompt": "x", "repo_path": "/tmp", "engine": "opencode", "effort": "max" }))).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let body = json_body(res).await.to_string();
    assert!(body.contains("Invalid effort 'max' for opencode: must be one of low, medium, high"), "{body}");

    let res = send(&app, Method::POST, "/api/pinned-actions", None, Some(json!({ "title": "t", "skill_id": "s", "engine": "claude", "effort": "none" }))).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let res = send(&app, Method::POST, "/api/pinned-actions", None, Some(json!({ "title": "t", "skill_id": "s", "engine": "claude", "model": "opus", "effort": "high" }))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_body(res).await;
    assert_eq!((v["model"].as_str(), v["effort"].as_str()), (Some("opus"), Some("high")));
    let res = send(&app, Method::POST, "/api/pinned-actions", None, Some(json!({ "title": "t", "skill_id": "s", "engine": "claude", "model": " ", "effort": "" }))).await;
    let v = json_body(res).await;
    assert_eq!((v["model"].clone(), v["effort"].clone()), (Value::Null, Value::Null));

    let sched = |effort: &str| json!({ "name": "n", "cron_expr": "0 9 * * *", "engine": "claude", "model": "sonnet", "effort": effort });
    let res = send(&app, Method::POST, "/api/schedules", None, Some(sched("nope"))).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let res = send(&app, Method::POST, "/api/schedules", None, Some(sched("xhigh"))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_body(res).await;
    assert_eq!((v["model"].as_str(), v["effort"].as_str()), (Some("sonnet"), Some("xhigh")));
    let id = v["id"].as_str().unwrap().to_string();
    let res = send(&app, Method::PATCH, &format!("/api/schedules/{id}"), None, Some(json!({ "effort": "" }))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(json_body(res).await["effort"], Value::Null);
    let res = send(&app, Method::PATCH, &format!("/api/schedules/{id}"), None, Some(json!({ "effort": "none" }))).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    let res = send(&app, Method::POST, "/api/dispatch/batch", None, Some(json!({ "skill_id": "s", "engine": "qwen", "effort": "ultra", "issues": [{ "number": 1, "github_repo": "o/r" }] }))).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn settings_engine_defaults_validate_and_migrate_the_legacy_opencode_model() {
    let (_tmp, state, app) = test_app(None).await;
    sqlx::query("INSERT INTO agent_endpoints (id, name, base_url, models_json, created_at, updated_at) VALUES ('ep', 'EP', 'http://x/v1', '[\"m1\"]', 'n', 'n')")
        .execute(&state.pool)
        .await
        .unwrap();

    // Legacy stored value: copied into engine_defaults when loaded.
    let mut s = crate::db::get_settings(&state.pool).await.unwrap();
    s.opencode_default_model = "ep/m1".into();
    crate::db::save_settings(&state.pool, &s).await.unwrap();
    let (_, v) = get_json(&app, "/api/settings", None).await;
    assert_eq!(v["engine_defaults"]["opencode"]["model"], "ep/m1");

    // Writing goes to engine_defaults; the legacy field is reset so a cleared default stays cleared.
    let mut body = v.clone();
    body["engine_defaults"] = json!({ "claude": { "model": "opus", "effort": "high" }, "opencode": { "model": null, "effort": null } });
    body["opencode_default_model"] = json!("ep/m1");
    let res = send(&app, Method::PUT, "/api/settings", None, Some(body.clone())).await;
    assert_eq!(res.status(), StatusCode::OK);
    let (_, v) = get_json(&app, "/api/settings", None).await;
    assert_eq!(v["engine_defaults"], json!({ "claude": { "model": "opus", "effort": "high" } }));
    assert_eq!(v["opencode_default_model"], "");

    body["engine_defaults"] = json!({ "claude": { "effort": "none" } });
    let res = send(&app, Method::PUT, "/api/settings", None, Some(body.clone())).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    body["engine_defaults"] = json!({ "opencode": { "model": "ep/zzz" } });
    let res = send(&app, Method::PUT, "/api/settings", None, Some(body)).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}
