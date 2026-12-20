//! Project transfer end to end against the stub `hc` and `ssh` (see `services::hc_stub`): the
//! "remote" machine is a folder on this machine, reached through the stubs.

use std::{path::Path, process::Command};

use axum::http::{Method, StatusCode};
use serde_json::{json, Value};

use super::tests::{json_body, test_app};
use crate::{
    services::{hc_stub, hosts},
    state::AppState,
};

async fn send(app: &axum::Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let b = axum::http::Request::builder().method(method).uri(uri);
    let req = match body {
        Some(v) => b.header(axum::http::header::CONTENT_TYPE, "application/json").body(axum::body::Body::from(v.to_string())).unwrap(),
        None => b.body(axum::body::Body::empty()).unwrap(),
    };
    let res = tower::ServiceExt::oneshot(app.clone(), req).await.unwrap();
    let status = res.status();
    (status, json_body(res).await)
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(p: &Path, content: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, content).unwrap();
}

/// A repo with a pushed commit, an unpushed commit (when `unpushed`), an uncommitted change, an
/// untracked file, an ignored `.env`, and ignored generated folders.
fn make_repo(root: &Path, name: &str, origin: Option<&str>, unpushed: bool) -> std::path::PathBuf {
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q"]);
    write(&dir.join(".gitignore"), ".env\nnode_modules/\ntarget/\n");
    write(&dir.join("a.txt"), "one\n");
    write(&dir.join("build/keep.txt"), "tracked in build\n");
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "first"]);
    if let Some(o) = origin {
        git(&dir, &["remote", "add", "origin", o]);
        git(&dir, &["push", "-q", "-u", "origin", "main"]);
    }
    if unpushed {
        write(&dir.join("b.txt"), "local commit\n");
        git(&dir, &["add", "b.txt"]);
        git(&dir, &["commit", "-q", "-m", "second (unpushed)"]);
    }
    write(&dir.join("a.txt"), "one\nuncommitted\n");
    write(&dir.join("u.txt"), "untracked\n");
    write(&dir.join(".env"), "SECRET=1\n");
    write(&dir.join("node_modules/pkg/index.js"), "x\n");
    write(&dir.join("sub/target/out.o"), "x\n");
    // Ignored through the repo's private exclude file, which a clone does not have.
    write(&dir.join(".git/info/exclude"), "private.txt\n");
    write(&dir.join("private.txt"), "mine\n");
    dir
}

struct Env {
    tmp: std::path::PathBuf,
    rroot: std::path::PathBuf,
    state: AppState,
    app: axum::Router,
}

async fn setup(tmp: &tempfile::TempDir, state: AppState, app: axum::Router) -> Env {
    let rroot = tmp.path().join("rroot");
    std::fs::create_dir_all(&rroot).unwrap();
    std::fs::write(
        hc_stub::dir().join("machines.json"),
        json!({ "machines": [{ "id": "h1", "name": "testbox", "state": "connected", "target": "u@testbox", "via": false }] }).to_string(),
    )
    .unwrap();
    sqlx::query("INSERT INTO hosts (id, name, home, workspace_roots_json, created_at) VALUES ('h1', 'testbox', ?, ?, 'now')")
        .bind(tmp.path().join("rhome").to_string_lossy().to_string())
        .bind(json!([rroot.to_string_lossy()]).to_string())
        .execute(&state.pool)
        .await
        .unwrap();
    hosts::set_view("h1", "testbox", "connected");
    Env { tmp: tmp.path().to_path_buf(), rroot, state, app }
}

async fn add_project(state: &AppState, id: &str, path: &str) {
    sqlx::query("INSERT INTO projects (id, name, path, kind, discovered_auto, pinned, created_at) VALUES (?, ?, ?, 'repo', 0, 0, 'now')")
        .bind(id)
        .bind(id)
        .bind(path)
        .execute(&state.pool)
        .await
        .unwrap();
}

async fn wait_done(app: &axum::Router, id: &str) -> Value {
    for _ in 0..400 {
        let (_, t) = send(app, Method::GET, &format!("/api/transfers/{id}"), None).await;
        if t["status"] == "done" || t["status"] == "failed" {
            return t;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("transfer did not finish");
}

fn porcelain(dir: &Path) -> usize {
    git(dir, &["status", "--porcelain"]).lines().count()
}

fn assert_copy(src: &Path, dst: &Path) {
    assert_eq!(git(dst, &["rev-parse", "HEAD"]), git(src, &["rev-parse", "HEAD"]));
    assert_eq!(git(dst, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    assert_eq!(std::fs::read_to_string(dst.join("a.txt")).unwrap(), "one\nuncommitted\n", "uncommitted change");
    assert_eq!(std::fs::read_to_string(dst.join("u.txt")).unwrap(), "untracked\n");
    assert_eq!(std::fs::read_to_string(dst.join(".env")).unwrap(), "SECRET=1\n", "ignored .env");
    assert_eq!(std::fs::read_to_string(dst.join("private.txt")).unwrap(), "mine\n");
    assert!(!git(dst, &["status", "--porcelain"]).contains("private.txt"), ".git/info/exclude must travel");
    assert!(!dst.join("node_modules").exists(), "node_modules must not travel");
    assert!(!dst.join("sub/target").exists(), "nested target must not travel");
    assert_eq!(std::fs::read_to_string(dst.join("build/keep.txt")).unwrap(), "tracked in build\n");
    assert_eq!(porcelain(dst), porcelain(src));
}

#[tokio::test]
async fn copy_clones_the_remote_and_carries_local_work() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let bare = e.tmp.join("origin.git");
    git(&e.tmp, &["init", "-q", "--bare", "origin.git"]);
    let ws = e.tmp.join("workspace");
    let src = make_repo(&ws, "proj", Some(&format!("file://{}", bare.display())), true);
    add_project(&e.state, "p1", &src.to_string_lossy()).await;

    let (st, pv) = send(&e.app, Method::GET, "/api/projects/p1/transfer-preview?from=local&to=testbox", None).await;
    assert_eq!(st, StatusCode::OK, "{pv}");
    assert_eq!(pv["blockers"], json!([]), "{pv}");
    assert_eq!(pv["dest_path"], json!(e.rroot.join("proj").to_string_lossy()));
    assert_eq!(pv["branch"], "main");
    assert_eq!((pv["dirty_files"].as_i64(), pv["untracked_files"].as_i64(), pv["unpushed_commits"].as_i64()), (Some(1), Some(1), Some(1)));

    let (st, t) = send(&e.app, Method::POST, "/api/projects/p1/transfers", Some(json!({ "from": "local", "to": "h1", "mode": "copy" }))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{t}");
    let t = wait_done(&e.app, t["id"].as_str().unwrap()).await;
    assert_eq!(t["status"], "done", "{t}");
    let log = t["log"].as_str().unwrap();
    assert!(log.contains("git clone") && log.contains("on no remote"), "{log}");
    assert_eq!(t["warnings"], json!([]), "{t}");
    assert_copy(&src, &e.rroot.join("proj"));
    assert_eq!(t["source_head"], json!(git(&src, &["rev-parse", "HEAD"])));

    let loc: (String,) = sqlx::query_as("SELECT path FROM project_locations WHERE project_id = 'p1' AND host_id = 'h1'").fetch_one(&e.state.pool).await.unwrap();
    assert_eq!(Path::new(&loc.0).canonicalize().unwrap(), e.rroot.join("proj").canonicalize().unwrap());
    // A copy does not offer to delete the original, and does not change the default machine.
    assert_eq!(t["source_deletable"], false);
    let (st, _) = send(&e.app, Method::POST, &format!("/api/transfers/{}/delete-source", t["id"].as_str().unwrap()), None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (_, list) = send(&e.app, Method::GET, "/api/projects/p1/transfers", None).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    // A second transfer to the machine is refused: it already has a checkout.
    let (st, err) = send(&e.app, Method::POST, "/api/projects/p1/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "copy" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{err}");
}

#[tokio::test]
async fn no_remote_is_a_full_copy_including_git() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let src = make_repo(&e.tmp.join("workspace"), "plain", None, false);
    add_project(&e.state, "p2", &src.to_string_lossy()).await;
    let (_, t) = send(&e.app, Method::POST, "/api/projects/p2/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "copy", "dest_path": e.rroot.join("custom/plain").to_string_lossy() }))).await;
    let t = wait_done(&e.app, t["id"].as_str().unwrap()).await;
    assert_eq!(t["status"], "done", "{t}");
    assert!(t["log"].as_str().unwrap().contains("full copy"));
    assert_copy(&src, &e.rroot.join("custom/plain"));
}

#[tokio::test]
async fn a_failed_clone_falls_back_to_a_full_copy_with_a_warning() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let src = make_repo(&e.tmp.join("workspace"), "gone", None, false);
    git(&src, &["remote", "add", "origin", "file:///definitely/not/here.git"]);
    add_project(&e.state, "p3", &src.to_string_lossy()).await;
    let (_, t) = send(&e.app, Method::POST, "/api/projects/p3/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "copy" }))).await;
    let t = wait_done(&e.app, t["id"].as_str().unwrap()).await;
    assert_eq!(t["status"], "done", "{t}");
    let w = t["warnings"].as_array().unwrap();
    assert_eq!(w.len(), 1, "{t}");
    assert!(w[0].as_str().unwrap().contains("falling back to a full copy"));
    assert_copy(&src, &e.rroot.join("gone"));
}

#[tokio::test]
async fn move_then_delete_original_and_the_guards() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let bare = e.tmp.join("origin.git");
    git(&e.tmp, &["init", "-q", "--bare", "origin.git"]);
    let ws = e.tmp.join("workspace");
    let src = make_repo(&ws, "mv", Some(&format!("file://{}", bare.display())), false);
    add_project(&e.state, "p4", &src.to_string_lossy()).await;

    // An active run on the original blocks a move, not a copy preview.
    sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, activity, created_at) VALUES ('r1', ?, 't', 'p', 'claude', 'interactive', 'plan', 'interactive', 'working', 'now')")
        .bind(src.to_string_lossy().to_string())
        .execute(&e.state.pool)
        .await
        .unwrap();
    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p4/transfer-preview?from=local&to=testbox", None).await;
    assert_eq!(pv["active_runs"], 1);
    assert_eq!(pv["blockers"], json!([]));
    assert!(pv["move_blocker"].as_str().unwrap().contains("active run"));
    let (st, err) = send(&e.app, Method::POST, "/api/projects/p4/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "move" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{err}");
    sqlx::query("UPDATE runs SET activity = 'idle' WHERE id = 'r1'").execute(&e.state.pool).await.unwrap();

    // A non-empty destination is a blocker.
    write(&e.rroot.join("mv/other.txt"), "x");
    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p4/transfer-preview?from=local&to=testbox", None).await;
    assert!(pv["blockers"][0].as_str().unwrap().contains("not empty"), "{pv}");
    std::fs::remove_dir_all(e.rroot.join("mv")).unwrap();
    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p4/transfer-preview?from=local&to=local", None).await;
    assert!(pv["blockers"][0].as_str().unwrap().contains("same machine"));

    let (st, t) = send(&e.app, Method::POST, "/api/projects/p4/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "move" }))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{t}");
    let id = t["id"].as_str().unwrap().to_string();
    let t = wait_done(&e.app, &id).await;
    assert_eq!(t["status"], "done", "{t}");
    assert_eq!(t["source_deletable"], true, "{t}");
    assert_copy(&src, &e.rroot.join("mv"));
    let d: (Option<String>,) = sqlx::query_as("SELECT default_host_id FROM projects WHERE id = 'p4'").fetch_one(&e.state.pool).await.unwrap();
    assert_eq!(d.0.as_deref(), Some("h1"));

    // An active run on the original refuses the delete; an idle one does not.
    sqlx::query("UPDATE runs SET activity = 'working' WHERE id = 'r1'").execute(&e.state.pool).await.unwrap();
    let (st, _) = send(&e.app, Method::POST, &format!("/api/transfers/{id}/delete-source"), None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert!(src.exists());
    sqlx::query("UPDATE runs SET activity = 'idle' WHERE id = 'r1'").execute(&e.state.pool).await.unwrap();
    // The folder to delete must hold the project (guard: marker).
    let (st, t2) = send(&e.app, Method::POST, &format!("/api/transfers/{id}/delete-source"), None).await;
    assert_eq!(st, StatusCode::OK, "{t2}");
    assert_eq!(t2["source_deleted"], true);
    assert!(!src.exists());
    // The hub path of the project became the machine's `hc://` form.
    let p: (String,) = sqlx::query_as("SELECT path FROM projects WHERE id = 'p4'").fetch_one(&e.state.pool).await.unwrap();
    assert!(p.0.starts_with("hc://h1/"), "{}", p.0);
    let (st, _) = send(&e.app, Method::POST, &format!("/api/transfers/{id}/delete-source"), None).await;
    assert_eq!(st, StatusCode::CONFLICT);
}

#[tokio::test]
async fn moving_with_unpushed_commits_cannot_delete_the_original() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let src = make_repo(&e.tmp.join("workspace"), "keep", None, true);
    add_project(&e.state, "p5", &src.to_string_lossy()).await;
    let (_, t) = send(&e.app, Method::POST, "/api/projects/p5/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "move" }))).await;
    let id = t["id"].as_str().unwrap().to_string();
    let t = wait_done(&e.app, &id).await;
    assert_eq!(t["status"], "done", "{t}");
    assert_eq!(t["source_deletable"], false);
    assert!(t["delete_blocker"].as_str().unwrap().contains("no remote"));
    let (st, _) = send(&e.app, Method::POST, &format!("/api/transfers/{id}/delete-source"), None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert!(src.exists());
    assert_eq!(git(&e.rroot.join("keep"), &["log", "--format=%s", "-1"]), "second (unpushed)");
}

#[tokio::test]
async fn remote_only_project_copied_to_the_hub_gets_a_real_path() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let rsrc = make_repo(&e.rroot, "far", None, false);
    let rp = rsrc.to_string_lossy().to_string();
    add_project(&e.state, "p6", &format!("hc://h1{rp}")).await;
    sqlx::query("INSERT INTO project_locations (project_id, host_id, path, last_scanned_at) VALUES ('p6', 'h1', ?, 'now')").bind(&rp).execute(&e.state.pool).await.unwrap();

    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p6/transfer-preview?from=testbox&to=local", None).await;
    let ws = e.tmp.join("workspace");
    assert_eq!(pv["blockers"], json!([]), "{pv}");
    assert_eq!(pv["dest_path"], json!(ws.join("far").to_string_lossy()), "{pv}");

    let (st, t) = send(&e.app, Method::POST, "/api/projects/p6/transfers", Some(json!({ "from": "testbox", "to": "local", "mode": "move" }))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{t}");
    let id = t["id"].as_str().unwrap().to_string();
    let t = wait_done(&e.app, &id).await;
    assert_eq!(t["status"], "done", "{t}");
    assert_copy(&rsrc, &ws.join("far"));
    let p: (String, Option<String>) = sqlx::query_as("SELECT path, default_host_id FROM projects WHERE id = 'p6'").fetch_one(&e.state.pool).await.unwrap();
    assert_eq!(Path::new(&p.0).canonicalize().unwrap(), ws.join("far").canonicalize().unwrap());
    assert!(p.1.is_none(), "a move to the hub makes the hub the default");
    // The remote original has no commits on a remote: not deletable (no remote at all).
    assert_eq!(t["source_deletable"], false);
}

#[tokio::test]
async fn offline_or_non_ssh_machines_are_blockers() {
    let _g = hc_stub::lock().await;
    let (tmp, state, app) = test_app(None).await;
    let e = setup(&tmp, state, app).await;
    let src = make_repo(&e.tmp.join("workspace"), "off", None, false);
    add_project(&e.state, "p7", &src.to_string_lossy()).await;
    std::fs::write(
        hc_stub::dir().join("machines.json"),
        json!({ "machines": [{ "id": "h1", "name": "testbox", "state": "connected", "target": "u@testbox", "via": "jump" }] }).to_string(),
    )
    .unwrap();
    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p7/transfer-preview?from=local&to=testbox", None).await;
    assert!(pv["blockers"].as_array().unwrap().iter().any(|b| b.as_str().unwrap().contains("plain ssh")), "{pv}");
    std::fs::write(hc_stub::dir().join("machines.json"), json!({ "machines": [{ "id": "h1", "name": "testbox", "state": "disconnected", "target": "u@testbox" }] }).to_string()).unwrap();
    let (_, pv) = send(&e.app, Method::GET, "/api/projects/p7/transfer-preview?from=local&to=testbox", None).await;
    assert!(pv["blockers"].as_array().unwrap().iter().any(|b| b.as_str().unwrap().contains("offline")), "{pv}");
    let (st, _) = send(&e.app, Method::POST, "/api/projects/p7/transfers", Some(json!({ "from": "local", "to": "testbox", "mode": "copy" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}
