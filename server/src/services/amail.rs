//! Apple Mail through the `amail` CLI (github.com/masnun-siam/amail): a JXA script run by
//! `osascript`, one process per call, nothing resident. Every call passes `--json`; output carries
//! `schema_version` (must be [`SCHEMA_VERSION`]). Needs only macOS Automation permission for Mail,
//! granted to whatever launched the daemon (`amail doctor` reports it).
//!
//! Argument building is pure ([`read_args`], [`organise_args`], [`send_args`]) so it is tested
//! without the binary. Positional values (ids, search text) always follow `--`, so a model-supplied
//! value can never be read as a flag such as `--yes`.

use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;

pub const SCHEMA_VERSION: u64 = 1;
/// `amail list/search` stop scanning at 20s; sends can take a few seconds more.
const TIMEOUT: Duration = Duration::from_secs(45);

type R<T> = Result<T, String>;

fn s(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

fn b(args: &Value, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn req(args: &Value, key: &str) -> R<String> {
    s(args, key).ok_or_else(|| format!("'{key}' is required"))
}

/// String or string array → list (comma-joined lists are what amail takes for recipients).
fn list(args: &Value, key: &str) -> Vec<String> {
    match args.get(key) {
        Some(Value::String(v)) => v.split(',').map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect(),
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// Appends `--flag value` for each present string option.
fn opts(out: &mut Vec<String>, args: &Value, keys: &[(&str, &str)]) {
    for (key, flag) in keys {
        if let Some(v) = s(args, key) {
            out.push(format!("--{flag}"));
            out.push(v);
        }
    }
}

fn recipients(out: &mut Vec<String>, args: &Value) {
    for key in ["to", "cc", "bcc"] {
        let l = list(args, key);
        if !l.is_empty() {
            out.push(format!("--{key}"));
            out.push(l.join(","));
        }
    }
}

fn positional(out: &mut Vec<String>, values: Vec<String>) {
    out.push("--".into());
    out.extend(values);
}

fn ids(args: &Value) -> R<Vec<String>> {
    let mut v = list(args, "ids");
    if v.is_empty() {
        v = s(args, "id").into_iter().collect();
    }
    if v.is_empty() {
        return Err("'ids' (or 'id') is required".into());
    }
    Ok(v)
}

/// `mail_read` → amail argv.
pub fn read_args(args: &Value) -> R<Vec<String>> {
    let mode = req(args, "mode")?;
    let mut out = vec![mode.clone()];
    match mode.as_str() {
        "list" | "search" => {
            opts(&mut out, args, &[("account", "account"), ("mailbox", "mailbox"), ("since", "since"), ("from", "from"), ("subject", "subject")]);
            if let Some(n) = args.get("limit").and_then(Value::as_u64) {
                out.extend(["--limit".into(), n.clamp(1, 100).to_string()]);
            }
            if b(args, "unread") {
                out.push("--unread".into());
            }
            if b(args, "flagged") {
                out.push("--flagged".into());
            }
            if mode == "search" {
                let q = s(args, "query");
                if q.is_none() && s(args, "from").is_none() && s(args, "subject").is_none() {
                    return Err("search needs 'query', 'from' or 'subject'".into());
                }
                positional(&mut out, q.into_iter().collect());
            }
        }
        "show" => {
            if b(args, "headers") {
                out.push("--headers".into());
            }
            positional(&mut out, vec![req(args, "id")?]);
        }
        "unread" | "mailboxes" => opts(&mut out, args, &[("account", "account"), ("mailbox", "mailbox")]),
        "accounts" | "doctor" => {}
        m => return Err(format!("unknown mode '{m}'")),
    }
    Ok(out)
}

/// `mail_organise` (local tier: changes the user's own mailbox, sends nothing) → amail argv.
pub fn organise_args(args: &Value) -> R<Vec<String>> {
    let action = req(args, "action")?;
    let mut out = Vec::new();
    match action.as_str() {
        "mark_read" | "mark_unread" => {
            out.extend(["mark".into(), if action == "mark_read" { "--read" } else { "--unread" }.into()]);
            positional(&mut out, ids(args)?);
        }
        "flag" | "unflag" | "archive" => {
            out.push(action.clone());
            opts(&mut out, args, &[("to_mailbox", "to")]);
            positional(&mut out, ids(args)?);
        }
        "move" => {
            out.extend(["move".into(), "--to".into(), req(args, "to_mailbox")?]);
            positional(&mut out, ids(args)?);
        }
        "draft" => {
            out.push("draft".into());
            opts(&mut out, args, &[("subject", "subject"), ("body", "body"), ("account", "account")]);
            recipients(&mut out, args);
        }
        "reply_draft" | "forward_draft" => {
            let verb = action.trim_end_matches("_draft").to_string();
            out.extend([verb, "--draft".into()]);
            opts(&mut out, args, &[("body", "body"), ("account", "account")]);
            recipients(&mut out, args);
            if b(args, "all") {
                out.push("--all".into());
            }
            positional(&mut out, vec![req(args, "id")?]);
        }
        a => return Err(format!("unknown action '{a}'")),
    }
    Ok(out)
}

/// `mail_send` (outward: runs only after the user approved the confirmation card, so `--yes` is
/// always passed here) → amail argv.
pub fn send_args(args: &Value) -> R<Vec<String>> {
    let action = req(args, "action")?;
    let mut out = vec![action.clone()];
    match action.as_str() {
        "send" => {
            if list(args, "to").is_empty() {
                return Err("send needs 'to'".into());
            }
            opts(&mut out, args, &[("subject", "subject"), ("body", "body"), ("account", "account")]);
            if s(args, "subject").is_none() {
                return Err("send needs 'subject'".into());
            }
            recipients(&mut out, args);
        }
        "reply" | "forward" => {
            if action == "forward" && list(args, "to").is_empty() {
                return Err("forward needs 'to'".into());
            }
            opts(&mut out, args, &[("body", "body"), ("account", "account")]);
            recipients(&mut out, args);
            if b(args, "all") {
                out.push("--all".into());
            }
        }
        "delete" => {}
        a => return Err(format!("unknown action '{a}'")),
    }
    out.push("--yes".into());
    match action.as_str() {
        "reply" | "forward" => positional(&mut out, vec![req(args, "id")?]),
        "delete" => positional(&mut out, ids(args)?),
        _ => {}
    }
    Ok(out)
}

/// Turns amail's stdout/stderr into a tool result. A batch with some failed ids still prints its
/// per-id results on stdout (non-zero exit), so stdout JSON wins over the exit code.
fn parse_output(ok: bool, code: Option<i32>, stdout: &str, stderr: &str) -> R<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(stdout.trim()) {
        return check_schema(v);
    }
    if let Ok(v) = serde_json::from_str::<Value>(stderr.trim()) {
        if let Some(msg) = v.pointer("/error/message").and_then(Value::as_str) {
            let c = v.pointer("/error/code").and_then(Value::as_i64).unwrap_or(-1);
            return Err(format!("amail: {msg} (exit {c})"));
        }
    }
    let detail: String = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() }.chars().take(500).collect();
    if ok {
        Err(format!("amail printed non-JSON output: {detail}"))
    } else {
        Err(format!("amail failed (exit {}): {detail}", code.map_or("signal".into(), |c| c.to_string())))
    }
}

fn check_schema(v: Value) -> R<Value> {
    match v.get("schema_version").and_then(Value::as_u64) {
        Some(SCHEMA_VERSION) => Ok(v),
        other => Err(format!(
            "amail output schema_version {other:?}, Workbench expects {SCHEMA_VERSION}: update amail (brew upgrade amail) or Workbench"
        )),
    }
}

/// Why Apple Mail is off on this host (reported as `reason` next to `available: false`).
pub const MACOS_ONLY: &str = "macOS only";

/// Apple Mail (osascript) exists only on macOS.
pub fn available() -> bool {
    cfg!(target_os = "macos")
}

/// Runs `amail <args> --json`.
pub async fn run(args: Vec<String>) -> R<Value> {
    if !available() {
        return Err(format!("Apple Mail is unavailable: {MACOS_ONLY}"));
    }
    run_program("amail", args).await
}

async fn run_program(program: &str, mut args: Vec<String>) -> R<Value> {
    // `--json` must precede any `--` separator so amail reads it as a flag.
    args.insert(1.min(args.len()), "--json".into());
    let mut cmd = Command::new(program);
    cmd.args(&args).kill_on_drop(true);
    let output = tokio::time::timeout(TIMEOUT, cmd.output())
        .await
        .map_err(|_| format!("amail timed out after {}s", TIMEOUT.as_secs()))?
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "amail is not installed or not in PATH (brew install masnun-siam/tap/amail)".to_string()
            } else {
                format!("failed to run amail: {e}")
            }
        })?;
    parse_output(
        output.status.success(),
        output.status.code(),
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn v(xs: &[&str]) -> Vec<String> {
        xs.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn read_list_and_search() {
        assert_eq!(
            read_args(&json!({"mode": "list", "account": "Google", "limit": 500, "unread": true})).unwrap(),
            v(&["list", "--account", "Google", "--limit", "100", "--unread"])
        );
        assert_eq!(read_args(&json!({"mode": "search", "query": "--yes"})).unwrap(), v(&["search", "--", "--yes"]));
        assert_eq!(read_args(&json!({"mode": "search", "from": "stripe"})).unwrap(), v(&["search", "--from", "stripe", "--"]));
        assert!(read_args(&json!({"mode": "search"})).is_err());
        assert_eq!(read_args(&json!({"mode": "show", "id": "a:INBOX:1", "headers": true})).unwrap(), v(&["show", "--headers", "--", "a:INBOX:1"]));
        assert!(read_args(&json!({"mode": "send"})).is_err());
    }

    #[test]
    fn organise_never_sends() {
        assert_eq!(organise_args(&json!({"action": "mark_read", "ids": ["x:INBOX:1", "--yes"]})).unwrap(), v(&["mark", "--read", "--", "x:INBOX:1", "--yes"]));
        assert_eq!(organise_args(&json!({"action": "move", "id": "x:INBOX:1", "to_mailbox": "Archive"})).unwrap(), v(&["move", "--to", "Archive", "--", "x:INBOX:1"]));
        assert!(organise_args(&json!({"action": "move", "ids": ["x:INBOX:1"]})).is_err());
        let d = organise_args(&json!({"action": "draft", "to": ["a@x", "b@x"], "subject": "Hi", "body": "yo"})).unwrap();
        assert_eq!(d, v(&["draft", "--subject", "Hi", "--body", "yo", "--to", "a@x,b@x"]));
        let r = organise_args(&json!({"action": "reply_draft", "id": "x:INBOX:1", "body": "ok", "all": true})).unwrap();
        assert_eq!(r, v(&["reply", "--draft", "--body", "ok", "--all", "--", "x:INBOX:1"]));
        for a in [&d, &r] {
            assert!(!a.contains(&"--yes".to_string()));
        }
        assert!(organise_args(&json!({"action": "delete", "ids": ["x"]})).is_err());
    }

    #[test]
    fn send_always_confirmed_and_validated() {
        assert_eq!(
            send_args(&json!({"action": "send", "to": "a@x", "subject": "S", "body": "B"})).unwrap(),
            v(&["send", "--subject", "S", "--body", "B", "--to", "a@x", "--yes"])
        );
        assert!(send_args(&json!({"action": "send", "subject": "S"})).is_err());
        assert!(send_args(&json!({"action": "send", "to": "a@x"})).is_err());
        assert_eq!(send_args(&json!({"action": "reply", "id": "x:INBOX:1", "body": "t"})).unwrap(), v(&["reply", "--body", "t", "--yes", "--", "x:INBOX:1"]));
        assert!(send_args(&json!({"action": "forward", "id": "x:INBOX:1"})).is_err());
        assert_eq!(send_args(&json!({"action": "delete", "ids": ["a:B:1", "a:B:2"]})).unwrap(), v(&["delete", "--yes", "--", "a:B:1", "a:B:2"]));
    }

    #[test]
    fn output_parsing() {
        assert_eq!(parse_output(true, Some(0), r#"{"schema_version":1,"total":3}"#, "").unwrap()["total"], 3);
        // Batch partial failure: results on stdout, non-zero exit.
        assert_eq!(parse_output(false, Some(5), r#"{"schema_version":1,"ok":false,"results":[]}"#, "").unwrap()["ok"], false);
        let e = parse_output(false, Some(6), "", r#"{"schema_version":1,"error":{"code":6,"message":"needs --yes"}}"#).unwrap_err();
        assert_eq!(e, "amail: needs --yes (exit 6)");
        assert!(parse_output(true, Some(0), r#"{"schema_version":2}"#, "").unwrap_err().contains("schema_version"));
        assert!(parse_output(false, Some(1), "", "boom").unwrap_err().contains("boom"));
    }

    /// Real Mail.app round trip (read-only). Run with: cargo test -- --ignored amail_live
    #[tokio::test]
    #[ignore]
    async fn amail_live_read_only() {
        let d = run(read_args(&json!({"mode": "doctor"})).unwrap()).await.unwrap();
        assert_eq!(d["doctor"]["automation"], "granted", "{d}");
        let l = run(read_args(&json!({"mode": "list", "limit": 1})).unwrap()).await.unwrap();
        assert!(l["messages"].as_array().unwrap().len() <= 1);
        let e = run(read_args(&json!({"mode": "show", "id": "nope:INBOX:1"})).unwrap()).await.unwrap_err();
        assert!(e.contains("exit 5"), "{e}");
    }

    #[tokio::test]
    async fn missing_binary_is_a_clear_error() {
        let e = run_program("amail-definitely-not-installed", v(&["accounts"])).await.unwrap_err();
        assert!(e.contains("not installed"), "{e}");
    }
}
