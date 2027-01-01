//! Whole-app tests: keys in, requests and screens out.
use std::sync::{Arc, Mutex};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    api::{Api, ApiError},
    app::*,
    external, still_open, ui,
};

const SIZES: [(u16, u16); 2] = [(45, 20), (140, 40)];

fn press(a: &mut App, keys: &str) -> Vec<Cmd> {
    keys.chars()
        .flat_map(|c| {
            code(
                a,
                if c == '\n' {
                    KeyCode::Enter
                } else {
                    KeyCode::Char(c)
                },
            )
        })
        .collect()
}
fn code(a: &mut App, c: KeyCode) -> Vec<Cmd> {
    a.update(Msg::Key(KeyEvent::from(c))).0
}
fn got(a: &mut App, l: Load, v: Value) -> Vec<Cmd> {
    a.update(Msg::Got(l, Ok(v))).0
}
fn sends(cmds: &[Cmd]) -> Vec<Send> {
    cmds.iter()
        .filter_map(|c| {
            if let Cmd::Send(s) = c {
                Some(s.clone())
            } else {
                None
            }
        })
        .collect()
}
fn screen(a: &mut App, (w, h): (u16, u16)) -> String {
    let mut t = Terminal::new(TestBackend::new(w, h)).unwrap();
    t.draw(|f| ui::draw(f, a)).unwrap();
    let b = t.backend().buffer().clone();
    (0..h)
        .map(|y| (0..w).map(|x| b[(x, y)].symbol()).collect::<String>() + "\n")
        .collect()
}

fn question(n: usize, multi: bool) -> Value {
    json!({ "source": "AskUserQuestion", "question": format!("Which {n}?"), "multi_select": multi, "current": n,
        "options": [{"label":"Red","description":"warm"},{"label":"Blue"},{"label":"Green"}],
        "questions": [{"question":"Which 0?"},{"question":"Which 1?"}], "raw": {"_tool_use_id":"tu"} })
}
fn run(id: &str, q: Option<Value>) -> Value {
    json!({ "id": id, "title": format!("Run {id}"), "engine": "claude", "mode": "interactive", "status": "interactive",
        "activity": "working", "project_id": "p1", "pty_session_id": "t7", "created_at": "2026-12-31T10:00:00Z",
        "pending_question_json": q.map(|q| q.to_string()) })
}

fn app() -> App {
    let mut a = App::new();
    a.start();
    got(
        &mut a,
        Load::Projects,
        json!([{"id":"p1","name":"workbench","path":"/w","github_repo":"o/w"}]),
    );
    got(
        &mut a,
        Load::Agents,
        json!([{"id":"claude","label":"Claude Code"},{"id":"qwen","label":"Qwen"}]),
    );
    got(
        &mut a,
        Load::Runs,
        json!([run("r1", None), run("r2", Some(question(0, false)))]),
    );
    got(
        &mut a,
        Load::Attention,
        json!({"items":[
        {"key":"k1","kind":"run_failed","severity":"warning","title":"Run \u{1b}[31mbroke","subtitle":"exit 1","run_id":"r1","timestamp":"2026-12-31T10:00:00Z"},
        {"key":"k2","kind":"mcp_confirmation","severity":"urgent","title":"dup"},
        {"key":"k3","kind":"pr_failing_ci","severity":"info","title":"CI","pr_number":5,"project_id":"p1","pr_url":"https://github.com/o/w/pull/5"}]}),
    );
    got(
        &mut a,
        Load::Confirmations,
        json!([{"token":"tok/1","tool":"slack_send","args":{"channel":"general","text":"hi"},
        "summary":"Send hi to #general","client":"hermes","chat_id":"c1","risk_level":2.0}]),
    );
    a
}

fn pr_detail() -> Value {
    json!({"github_repo":"o/w","detail":{"number":5,"title":"Fix it","state":"OPEN","headRefOid":"abcdef1234567890",
        "headRefName":"fix","baseRefName":"main","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","body":"# Why\nbecause",
        "author":{"login":"ann"},"statusCheckRollup":[{"name":"unit","conclusion":"FAILURE"},{"name":"lint","conclusion":"SUCCESS"}],
        "comments":[{"author":{"login":"bob"},"body":"nice","createdAt":"2026-12-31T10:00:00Z"}]},
        "diff_files":[{"old_path":"a.rs","new_path":"a.rs","status":"modified","additions":1,"deletions":1,
            "hunks":[{"header":"@@ -1 +1 @@","lines":[{"kind":"del","content":"old"},{"kind":"add","content":"new"}]}]},
            {"old_path":"b.rs","new_path":"b.rs","status":"added","hunks":[]}],
        "inline_comments":[{"user":{"login":"cy"},"path":"a.rs","line":1,"body":"hm","created_at":"2026-12-31T11:00:00Z"}]})
}
fn open_pr(a: &mut App) {
    press(a, "3");
    got(
        a,
        Load::Prs("p1".into()),
        json!([{"number":5,"title":"Fix it","github_repo":"o/w","state":"OPEN"}]),
    );
    press(a, "\n");
    let id = a.pr_open.clone().unwrap();
    got(a, Load::Pr(id), pr_detail());
}

#[test]
fn every_screen_draws_at_phone_and_laptop_size() {
    for size in SIZES {
        let mut a = app();
        let s = screen(&mut a, size);
        assert!(
            s.contains("Send hi to #general") && s.contains("Run broke") && !s.contains("dup"),
            "{s}"
        );
        press(&mut a, "2");
        let s = screen(&mut a, size);
        assert!(
            s.find("Run r2") < s.find("Run r1"),
            "waiting runs come first\n{s}"
        );
        press(&mut a, "\n");
        a.update(Msg::Stream("r2".into(), json!({"kind":"event","event":{"seq":1,"event_type":"assistant","payload_json":"{\"text\":\"hello there\"}"}})));
        let s = screen(&mut a, size);
        assert!(
            s.contains("hello there") && s.contains("Press a to answer"),
            "{s}"
        );
        press(&mut a, "a");
        let s = screen(&mut a, size);
        assert!(
            s.contains("Question 1 of 2") && s.contains("1 Red") && s.contains("warm"),
            "{s}"
        );
        code(&mut a, KeyCode::Esc);
        press(&mut a, "t");
        got(
            &mut a,
            Load::Sessions,
            json!([{"id":"t7","backend":"hc","command":"claude","cwd":"/w","state":"live"}]),
        );
        assert!(screen(&mut a, size).contains("t7"));
        open_pr(&mut a);
        for want in ["Fix it", "✗ unit", "hm", "-old"] {
            let s = screen(&mut a, size);
            assert!(s.contains(want), "{want}\n{s}");
            press(&mut a, "l");
        }
        press(&mut a, "4");
        got(
            &mut a,
            Load::Notes,
            json!([{"id":"n1","title":"Groceries","body":"milk","tags":["home"]}]),
        );
        press(&mut a, "\n");
        assert!(screen(&mut a, size).contains("milk"));
        press(&mut a, "5");
        got(
            &mut a,
            Load::Tasks,
            json!([{"id":"x","number":3,"title":"Ship","status":"blocked","steps":[{"short_id":"s1","text":"one","done":true}],"block":{"why":"keys"}}]),
        );
        press(&mut a, "\n");
        let s = screen(&mut a, size);
        assert!(s.contains("✓ one") && s.contains("Why        keys"), "{s}");
        press(&mut a, "6");
        got(
            &mut a,
            Load::Chats,
            json!([{"id":"c1","title":"Chat","engine":"hermes","status":"completed"}]),
        );
        press(&mut a, "\n");
        assert!(screen(&mut a, size).contains("Needs approval"));
        press(&mut a, "?");
        assert!(screen(&mut a, size).contains("switch panel"));
    }
    screen(&mut app(), (10, 3));
}

#[test]
fn composer_keeps_the_cursor_visible_at_any_size() {
    for (w, h) in [(20, 6), (45, 20), (140, 40)] {
        let mut a = app();
        press(&mut a, "2r");
        a.update(Msg::Paste("long line of text\r\n".repeat(30)));
        press(&mut a, "end");
        let mut t = Terminal::new(TestBackend::new(w, h)).unwrap();
        t.draw(|f| ui::draw(f, &mut a)).unwrap();
        let p = t.get_cursor_position().unwrap();
        assert!(p.x < w && p.y < h - 1 && p.y > 0, "{p:?} at {w}x{h}");
    }
}

#[test]
fn single_answer_is_guarded_and_next_question_opens() {
    let mut a = app();
    let s = sends(&press(&mut a, "2aj\n"));
    assert_eq!(s.len(), 1);
    assert_eq!(s[0].path, "/api/runs/r2/reply");
    assert_eq!(
        s[0].body,
        Some(json!({"message":"Blue","option_indices":[1]}))
    );
    assert_eq!(s[0].guard, Some(("r2".into(), "tu#0#Which 0?".into())));
    a.update(Msg::Sent(
        s[0].clone(),
        Ok(run("r2", Some(question(1, true)))),
    ));
    // Now the multi-select one: nothing picked sends nothing.
    assert!(sends(&press(&mut a, "\n")).is_empty());
    let s = sends(&press(&mut a, "31\n"));
    assert_eq!(
        s[0].body,
        Some(json!({"message":"Red, Green","option_indices":[0,2]}))
    );
}

#[test]
fn answer_closes_when_the_question_changes() {
    let mut a = app();
    press(&mut a, "2a");
    got(
        &mut a,
        Load::Runs,
        json!([run("r2", Some(question(1, false)))]),
    );
    assert!(a.overlay.is_none());
}

#[test]
fn custom_answer_and_permission() {
    let mut a = app();
    let s = sends(&press(&mut a, "2acpurple\n"));
    assert_eq!(
        s[0].body,
        Some(json!({"message":"purple","custom_answer":true}))
    );
    assert!(s[0].guard.is_some());
    let mut q = question(0, false);
    q["source"] = json!("claude_permission");
    got(&mut a, Load::Runs, json!([run("r2", Some(q))]));
    press(&mut a, "ac");
    assert!(matches!(a.overlay, Some(Overlay::Answer(_))));
}

#[test]
fn selection_follows_the_item() {
    let mut a = app();
    press(&mut a, "2j");
    assert_eq!(a.selected(), "r1");
    got(
        &mut a,
        Load::Runs,
        json!([run("r3", None), run("r1", None), run("r2", None)]),
    );
    assert_eq!(a.selected(), "r1");
}

#[test]
fn outward_actions_need_a_yes() {
    let mut a = app();
    // Enter must not confirm.
    assert!(sends(&press(&mut a, "y\n")).is_empty());
    let c = screen(&mut a, (45, 20));
    assert!(c.contains("slack_send") && c.contains("Risk: 2"), "{c}");
    let s = sends(&press(&mut a, "y"));
    assert_eq!(s[0].path, "/api/mcp/confirmations/tok%2F1/approve");
    // Cancelled: nothing goes out.
    assert!(sends(&press(&mut a, "2xn")).is_empty());
    assert_eq!(sends(&press(&mut a, "xy"))[0].path, "/api/runs/r2/cancel");

    open_pr(&mut a);
    assert!(sends(&press(&mut a, "m1")).is_empty());
    let s = sends(&press(&mut a, "y"));
    assert_eq!(s[0].path, "/api/projects/p1/prs/5/merge");
    assert_eq!(
        s[0].body,
        Some(
            json!({"repo":"o/w","method":"squash","expected_head_sha":"abcdef1234567890","delete_branch":false})
        )
    );
    assert!(sends(&press(&mut a, "cLGTM\n")).is_empty());
    assert_eq!(
        sends(&press(&mut a, "y"))[0].body,
        Some(json!({"repo":"o/w","body":"LGTM"}))
    );
    press(&mut a, "y\n");
    assert_eq!(
        sends(&press(&mut a, "y"))[0].body.as_ref().unwrap()["event"],
        "APPROVE"
    );
}

#[test]
fn a_hidden_part_of_a_confirmation_is_announced() {
    let mut a = app();
    let args: Value = (0..60)
        .map(|i| (format!("key{i}"), json!(i)))
        .collect::<serde_json::Map<_, _>>()
        .into();
    got(
        &mut a,
        Load::Confirmations,
        json!([{"token":"t","tool":"x","args":args,"summary":"s"}]),
    );
    press(&mut a, "y");
    assert!(screen(&mut a, (45, 20)).contains("more lines"));
}

#[test]
fn failed_send_keeps_the_text_and_is_not_repeated() {
    let mut a = app();
    let s = sends(&press(&mut a, "2rhi there\n"));
    assert_eq!(s[0].body, Some(json!({"message":"hi there"})));
    // The same action cannot run twice at once.
    assert!(sends(&press(&mut a, "ragain\n")).is_empty());
    let (cmds, _) = a.update(Msg::Sent(s[0].clone(), Err(ApiError::NoAnswer)));
    assert!(sends(&cmds).is_empty());
    assert!(
        a.notice
            .as_ref()
            .unwrap()
            .0
            .contains("may still have gone through")
    );
    press(&mut a, "r");
    let Some(Overlay::Input(i)) = &a.overlay else {
        panic!()
    };
    assert_eq!(i.text, "hi there\nagain");
}

#[test]
fn drafts_survive_escape_and_go_after_success() {
    let mut a = app();
    press(&mut a, "2rhalf");
    code(&mut a, KeyCode::Esc);
    let s = sends(&press(&mut a, "r done\n"));
    assert_eq!(s[0].body, Some(json!({"message":"half done"})));
    a.update(Msg::Sent(s[0].clone(), Ok(json!({}))));
    press(&mut a, "r");
    let Some(Overlay::Input(i)) = &a.overlay else {
        panic!()
    };
    assert_eq!(i.text, "");
}

#[test]
fn composer_edits_multibyte_text() {
    let mut a = app();
    press(&mut a, "2rné日");
    code(&mut a, KeyCode::Left);
    code(&mut a, KeyCode::Backspace);
    a.update(Msg::Key(KeyEvent::new(
        KeyCode::Char('j'),
        KeyModifiers::CONTROL,
    )));
    let s = sends(&press(&mut a, "\n"));
    assert_eq!(s[0].body, Some(json!({"message":"n\n日"})));
    press(&mut a, "nw");
    a.update(Msg::Key(KeyEvent::new(
        KeyCode::Char('w'),
        KeyModifiers::CONTROL,
    )));
}

#[test]
fn new_run_goes_through_project_agent_prompt() {
    let mut a = app();
    let s = sends(&press(&mut a, "2n12fix it\n"));
    assert_eq!(
        s[0].body,
        Some(json!({"project_id":"p1","engine":"qwen","prompt":"fix it"}))
    );
    let (cmds, _) = a.update(Msg::Sent(s[0].clone(), Ok(run("r9", None))));
    assert!(cmds.contains(&Cmd::Follow(Some("r9".into()))));
}

#[test]
fn terminal_attach() {
    let mut a = app();
    let s = sends(&press(&mut a, "2o"));
    assert_eq!(s[0].path, "/api/runs/r2/open-terminal");
    let (cmds, _) = a.update(Msg::Sent(s[0].clone(), Ok(run("r2", None))));
    assert!(cmds.contains(&Cmd::Attach("t7".into())));
    // Something is being written by the time it is ready: do not take the screen away.
    let s = sends(&press(&mut a, "o"));
    press(&mut a, "r");
    let (cmds, _) = a.update(Msg::Sent(s[0].clone(), Ok(run("r2", None))));
    assert!(!cmds.iter().any(|c| matches!(c, Cmd::Attach(_))));
    code(&mut a, KeyCode::Esc);
    press(&mut a, "t");
    got(
        &mut a,
        Load::Sessions,
        json!([{"id":"x","backend":"local"}]),
    );
    assert!(press(&mut a, "\n").is_empty());
}

#[test]
fn runs_footer_says_how_to_leave_a_terminal() {
    let mut a = app();
    press(&mut a, "2");
    assert!(screen(&mut a, (140, 40)).contains("terminal o (Ctrl+\\ returns)"));
    assert!(screen(&mut a, (45, 20)).contains("terminal o  menu Space"));
}

#[test]
fn inbox_links_open_their_subject() {
    let mut a = app();
    press(&mut a, "jo");
    assert_eq!((a.view, a.run_open.id.as_str()), (View::Runs, "r1"));
    press(&mut a, "1jjo");
    assert_eq!(
        a.pr_open.as_ref().map(|p| (p.repo.as_str(), p.number)),
        Some(("o/w", 5))
    );
    // `d` on an ordinary item dismisses it, without a dialog.
    assert_eq!(
        sends(&press(&mut a, "1kd"))[0].body,
        Some(json!({"key":"k1"}))
    );
}

#[test]
fn unchanged_polls_do_not_redraw() {
    let mut a = app();
    press(&mut a, "2");
    let v = json!([run("r1", None), run("r2", Some(question(0, false)))]);
    assert!(!a.update(Msg::Got(Load::Runs, Ok(v.clone()))).1);
    assert!(a.update(Msg::Got(Load::Runs, Err(ApiError::Offline))).1);
    assert!(!a.update(Msg::Got(Load::Runs, Err(ApiError::Offline))).1);
    assert!(screen(&mut a, (45, 20)).contains("not reachable"));
    assert!(a.update(Msg::Got(Load::Runs, Ok(v))).1);
    assert!(a.trouble.is_none());
    assert!(!a.update(Msg::Poll).1);
}

#[test]
fn transcript_follows_until_scrolled_up() {
    let mut a = app();
    press(&mut a, "2\n");
    let push = |a: &mut App, n: i64| {
        let p = json!({"text": format!("line {n}")}).to_string();
        a.update(Msg::Stream(
            "r2".into(),
            json!({"kind":"event","event":{"seq":n,"event_type":"assistant","payload_json":p}}),
        ));
        screen(a, (45, 20))
    };
    (1..40).for_each(|n| {
        push(&mut a, n);
    });
    assert!(a.follow);
    press(&mut a, "kkkkkk");
    let at = a.scroll;
    assert!(!push(&mut a, 40).contains("line 40"));
    assert_eq!(a.scroll, at);
    press(&mut a, "G");
    assert!(push(&mut a, 41).contains("Press a"));
}

#[test]
fn filter_narrows_and_clears() {
    let mut a = app();
    press(&mut a, "2/r1\n");
    assert_eq!(a.entries().len(), 1);
    code(&mut a, KeyCode::Esc);
    assert_eq!(a.entries().len(), 2);
}

#[test]
fn panels_fill_at_startup_and_stay_quiet_about_it() {
    let mut a = App::new();
    let cmds = a.start();
    for l in [Load::Notes, Load::Tasks, Load::Chats] {
        assert!(cmds.contains(&Cmd::Get(l)));
    }
    // PRs follow once the most recent project is known.
    let p = json!([{"id":"p1","name":"workbench","github_repo":"o/w"}]);
    assert!(got(&mut a, Load::Projects, p).is_empty());
    let cmds = got(&mut a, Load::Runs, json!([run("r1", None)]));
    assert_eq!(cmds, [Cmd::Get(Load::Prs("p1".into()))]);
    // A list nobody asked for yet does not complain; a visit does.
    let fail = || Err(ApiError::Status(500, "no tsk".into()));
    a.update(Msg::Got(Load::Tasks, fail()));
    assert!(a.notice.is_none() && a.trouble.is_none());
    assert!(press(&mut a, "5").contains(&Cmd::Get(Load::Tasks)));
    a.update(Msg::Got(Load::Tasks, fail()));
    assert!(a.notice.is_some());
    // What the daemon missed while it was away is asked for again.
    a.update(Msg::Got(Load::Notes, Err(ApiError::Offline)));
    let cmds = got(&mut a, Load::Attention, json!({"items":[]}));
    assert!(cmds.contains(&Cmd::Get(Load::Notes)));
}

#[test]
fn detail_sums_up_the_selected_item_until_it_is_opened() {
    let mut a = app();
    press(&mut a, "2\n");
    code(&mut a, KeyCode::Esc);
    assert!(a.preview().is_none());
    // Moving fetches nothing.
    assert!(press(&mut a, "j").is_empty());
    let s = screen(&mut a, (140, 40));
    assert!(
        s.contains("claude · Run r1") && s.contains("Enter opens the transcript"),
        "{s}"
    );
    press(&mut a, "\n");
    assert!(!screen(&mut a, (140, 40)).contains("Enter opens"));
}

// --- against a stub daemon ---

type Log = Arc<Mutex<Vec<(String, String)>>>;

/// Answers each request with `reply(request line)`; logs request line and raw request.
async fn stub(
    reply: impl Fn(&str) -> (u16, Value) + std::marker::Send + Sync + 'static,
) -> (String, Log) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let log = Log::default();
    let seen = log.clone();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut raw = vec![];
            loop {
                let mut b = [0; 4096];
                let n = s.read(&mut b).await.unwrap_or(0);
                raw.extend_from_slice(&b[..n]);
                let t = String::from_utf8_lossy(&raw).to_string();
                let Some((head, body)) = t.split_once("\r\n\r\n") else {
                    if n == 0 { break } else { continue }
                };
                let len = head
                    .to_lowercase()
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: ")?.parse::<usize>().ok());
                if body.len() < len.unwrap_or(0) && n > 0 {
                    continue;
                }
                let first = head
                    .lines()
                    .next()
                    .unwrap()
                    .trim_end_matches(" HTTP/1.1")
                    .to_string();
                let (code, v) = reply(&first);
                seen.lock().unwrap().push((first, t));
                if code > 0 {
                    let v = v.to_string();
                    let r = format!(
                        "HTTP/1.1 {code} X\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{v}",
                        v.len()
                    );
                    let _ = s.write_all(r.as_bytes()).await;
                }
                break;
            }
        }
    });
    (url, log)
}

#[tokio::test]
async fn api_errors_and_token() {
    let (url, log) = stub(|r| match r {
        "GET /ok" => (200, json!([1])),
        "POST /cut" => (0, Value::Null),
        _ => (409, json!({"error":"busy"})),
    })
    .await;
    let api = Api::new(&url, Some("secret".into())).unwrap();
    assert_eq!(api.get("/ok").await, Ok(json!([1])));
    assert_eq!(
        api.get("/x").await,
        Err(ApiError::Status(409, "busy".into()))
    );
    // Cut off after sending: reported as unknown, and sent exactly once.
    assert_eq!(
        api.call(reqwest::Method::POST, "/cut", Some(json!({})))
            .await,
        Err(ApiError::NoAnswer)
    );
    let dead = Api::new("http://127.0.0.1:1", None).unwrap();
    assert_eq!(dead.get("/").await, Err(ApiError::Offline));
    let log = log.lock().unwrap();
    assert_eq!(log.iter().filter(|l| l.0 == "POST /cut").count(), 1);
    assert!(log.iter().all(
        |l| l.1.to_lowercase().contains("authorization: bearer secret") && !l.0.contains("secret")
    ));
}

#[tokio::test]
async fn guard_blocks_a_changed_question() {
    let (url, _) = stub(|_| (200, run("r2", Some(question(1, false))))).await;
    let api = Api::new(&url, None).unwrap();
    let mut a = app();
    let mut s = sends(&press(&mut a, "2a1\n")).remove(0);
    assert!(still_open(&api, &s).await.is_err());
    s.guard = Some(("r2".into(), "tu#1#Which 1?".into()));
    assert!(still_open(&api, &s).await.is_ok());
}

#[tokio::test]
async fn note_edits_never_overwrite_or_get_lost() {
    // SAFETY: no other test reads these variables.
    unsafe {
        std::env::remove_var("VISUAL");
        std::env::set_var("EDITOR", "printf ' more' >>");
    }
    let note = |at: &str| json!({"id":"n1","body":"text","updated_at":at});
    let (url, log) = stub(move |_| (200, note("2"))).await;
    let api = Api::new(&url, None).unwrap();
    let same = serde_json::from_value(note("2")).unwrap();
    assert_eq!(
        external::edit(&api, &same).await.unwrap(),
        Some(("Note saved".into(), false))
    );
    let last = log.lock().unwrap().last().unwrap().clone();
    assert!(last.0 == "PATCH /api/quick-notes/n1" && last.1.ends_with(r#"{"body":"text more"}"#));
    let old = serde_json::from_value(note("1")).unwrap();
    let (msg, bad) = external::edit(&api, &old).await.unwrap().unwrap();
    assert!(bad && msg.contains("changed elsewhere"));
    let kept = msg.split("Your text: ").nth(1).unwrap();
    assert_eq!(std::fs::read_to_string(kept).unwrap(), "text more");
    std::fs::remove_file(kept).unwrap();
}
