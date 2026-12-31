//! Email over IMAP/SMTP through the Himalaya CLI (github.com/pimalaya/himalaya, v3 or later): one
//! process per call, nothing resident. Accounts come from the config file `mail_config` writes.
//!
//! Himalaya ids are IMAP UIDs, unique within one mailbox, so the ids handed out here are
//! `account:mailbox:uid`. Option values are passed as `--flag=value` and positionals follow `--`,
//! so a model-supplied value can never be read as a flag such as `--send`. Bodies go through stdin,
//! which keeps them out of `ps`.

use std::{path::PathBuf, process::Stdio, time::Duration};

use serde_json::{json, Value};
use tokio::{io::AsyncWriteExt, process::Command};

use super::mail_config::{self, MailAccountView};

const TIMEOUT: Duration = Duration::from_secs(45);
/// A send talks to SMTP and then files the copy over IMAP; killing it half-way leaves its outcome
/// unknown, so it gets longer.
const SEND_TIMEOUT: Duration = Duration::from_secs(90);
const MIN_MAJOR: u64 = 3;
/// Exit code for "done, except for the items listed in `errors`".
const PARTIAL: i32 = 3;

pub const NOT_INSTALLED: &str =
    "Himalaya is not installed or not in PATH (brew install himalaya, or github.com/pimalaya/himalaya/releases)";
pub const NO_ACCOUNTS: &str = "no mail account is set up (add one in Settings > Mail accounts)";

type R<T> = Result<T, String>;

// ---------------------------------------------------------------- arguments

fn s(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

fn b(args: &Value, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn req(args: &Value, key: &str) -> R<String> {
    s(args, key).ok_or_else(|| format!("'{key}' is required"))
}

/// String (comma-separated) or string array → list.
fn list(args: &Value, key: &str) -> Vec<String> {
    match args.get(key) {
        Some(Value::String(v)) => v.split(',').map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect(),
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// One message: `account:mailbox:uid`. The mailbox may itself contain colons.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MsgId {
    account: String,
    mailbox: String,
    uid: String,
}

impl MsgId {
    fn parse(id: &str) -> R<Self> {
        let parsed = id.split_once(':').and_then(|(account, rest)| {
            let (mailbox, uid) = rest.rsplit_once(':')?;
            (!account.is_empty() && !mailbox.is_empty() && !uid.is_empty() && uid.bytes().all(|c| c.is_ascii_digit()))
                .then(|| MsgId { account: account.into(), mailbox: mailbox.into(), uid: uid.into() })
        });
        parsed.ok_or_else(|| format!("'{id}' is not a message id from mail_read (account:mailbox:n)"))
    }

    fn of(args: &Value) -> R<Self> {
        Self::parse(&req(args, "id")?)
    }

    /// `ids` (or `id`), grouped by account and mailbox: Himalaya acts on one mailbox per call.
    fn groups(args: &Value) -> R<Vec<(String, String, Vec<String>)>> {
        let mut ids = list(args, "ids");
        if ids.is_empty() {
            ids = s(args, "id").into_iter().collect();
        }
        if ids.is_empty() {
            return Err("'ids' (or 'id') is required".into());
        }
        let mut out: Vec<(String, String, Vec<String>)> = Vec::new();
        for id in ids {
            let m = Self::parse(&id)?;
            match out.iter_mut().find(|g| g.0 == m.account && g.1 == m.mailbox) {
                Some(g) => g.2.push(m.uid),
                None => out.push((m.account, m.mailbox, vec![m.uid])),
            }
        }
        Ok(out)
    }
}

/// One Himalaya invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Call {
    account: String,
    args: Vec<String>,
    stdin: Option<String>,
}

fn strings(xs: &[&str]) -> Vec<String> {
    xs.iter().map(|x| x.to_string()).collect()
}

/// A quoted search phrase. The query language has no escape for `"`, so quotes become spaces.
fn phrase(v: &str) -> R<String> {
    let v = v.replace(['"', '\n', '\r'], " ");
    match v.trim() {
        "" => Err("the search text is empty".into()),
        v => Ok(format!("\"{v}\"")),
    }
}

/// `24h`, `7d`, `2w`, `YYYY-MM-DD` or `all` → a date term.
fn since_term(since: &str) -> R<Option<String>> {
    if since == "all" {
        return Ok(None);
    }
    let relative = since.strip_suffix(['h', 'd', 'w']).is_some_and(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|c| c.is_ascii_digit()));
    if relative || chrono::NaiveDate::parse_from_str(since, "%Y-%m-%d").is_ok() {
        return Ok(Some(format!("date:{since}..")));
    }
    Err(format!("'since' must be like 24h, 7d, 2w, YYYY-MM-DD or all, not '{since}'"))
}

/// `mail_read` list/search → the search query (empty = everything).
fn search_query(args: &Value) -> R<String> {
    let mut terms: Vec<String> = since_term(&s(args, "since").unwrap_or_else(|| "7d".into()))?.into_iter().collect();
    for (key, term) in [("unread", "is:unread"), ("flagged", "is:flagged")] {
        if b(args, key) {
            terms.push(term.into());
        }
    }
    for key in ["from", "subject"] {
        if let Some(v) = s(args, key) {
            terms.push(format!("{key}:{}", phrase(&v)?));
        }
    }
    if let Some(q) = s(args, "query") {
        let q = phrase(&q)?;
        terms.push(format!("(subject:{q} or from:{q})"));
    }
    Ok(terms.join(" "))
}

fn limit(args: &Value) -> usize {
    args.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 100) as usize
}

fn search_call(args: &Value, account: &str) -> R<Call> {
    let mailbox = s(args, "mailbox").unwrap_or_else(|| "inbox".into());
    let mut argv = strings(&["envelope", "search", "--sort=newest-first"]);
    argv.push(format!("--mailbox={mailbox}"));
    argv.push(format!("--page-size={}", limit(args)));
    argv.extend(["--".into(), search_query(args)?]);
    Ok(Call { account: account.into(), args: argv, stdin: None })
}

/// Where a composed message goes. Only [`send_call`] may pick `Send`.
#[derive(Clone, Copy, PartialEq)]
enum Route {
    Draft,
    Send,
}

/// compose / reply / forward → argv. The body travels on stdin.
fn compose_call(verb: &str, args: &Value, account: &str, route: Route) -> R<Call> {
    let mut argv = strings(&["message", verb]);
    argv.push(if route == Route::Send { "--send" } else { "--save=drafts" }.into());
    if verb == "compose" {
        if let Some(subject) = s(args, "subject") {
            argv.push(format!("--subject={}", subject.replace(['\r', '\n'], " ")));
        }
    }
    for key in ["to", "cc", "bcc"] {
        argv.extend(list(args, key).into_iter().map(|a| format!("--{key}={a}")));
    }
    let mut account = account.to_string();
    if verb != "compose" {
        let id = MsgId::of(args)?;
        if verb == "reply" && b(args, "all") {
            argv.push("--all".into());
        }
        argv.push(format!("--mailbox={}", id.mailbox));
        argv.extend(["--".into(), id.uid]);
        account = id.account;
    }
    let body = args.get("body").and_then(Value::as_str).unwrap_or_default().to_string();
    Ok(Call { account, args: argv, stdin: Some(body) })
}

/// Flag, move and delete → one call per account and mailbox.
fn batch_calls(action: &str, args: &Value) -> R<Vec<Call>> {
    let (verb, opts, mailbox_flag): (&[&str], Vec<String>, &str) = match action {
        "mark_read" => (&["flag", "add"], strings(&["--flag=seen"]), "mailbox"),
        "mark_unread" => (&["flag", "remove"], strings(&["--flag=seen"]), "mailbox"),
        "flag" => (&["flag", "add"], strings(&["--flag=flagged"]), "mailbox"),
        "unflag" => (&["flag", "remove"], strings(&["--flag=flagged"]), "mailbox"),
        "move" => (&["message", "move"], vec![format!("--to={}", req(args, "to_mailbox")?)], "from"),
        "archive" => {
            (&["message", "move"], vec![format!("--to={}", s(args, "to_mailbox").unwrap_or_else(|| "archive".into()))], "from")
        }
        "delete" => (&["message", "delete"], vec![], "mailbox"),
        a => return Err(format!("unknown action '{a}'")),
    };
    Ok(MsgId::groups(args)?
        .into_iter()
        .map(|(account, mailbox, uids)| {
            let mut argv = strings(verb);
            argv.extend(opts.clone());
            argv.push(format!("--{mailbox_flag}={mailbox}"));
            argv.push("--".into());
            argv.extend(uids);
            Call { account, args: argv, stdin: None }
        })
        .collect())
}

// ---------------------------------------------------------------- output

/// Himalaya's stdout → its JSON. Failures are an object with `error`, `code` and `sources`.
/// Exit 3 means the work was done except for the items in `errors`, so it is not a failure.
fn parse_output(code: Option<i32>, stdout: &str, stderr: &str) -> R<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(stdout.trim()) {
        if let Some(msg) = v.get("error").and_then(Value::as_str) {
            return Err(format!("himalaya: {}", with_sources(msg, &v)));
        }
        if matches!(code, Some(0 | PARTIAL)) {
            return Ok(v);
        }
    }
    let detail: String = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() }.chars().take(500).collect();
    let code = code.map_or("signal".into(), |c| c.to_string());
    Err(format!("himalaya failed (exit {code}; Workbench needs version {MIN_MAJOR} or later): {detail}"))
}

fn with_sources(msg: &str, v: &Value) -> String {
    let sources = v.get("sources").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    std::iter::once(msg).chain(sources).collect::<Vec<_>>().join(": ")
}

/// The `errors` of a partly done command, with full message ids when the mailbox is known.
fn item_errors(v: &Value, prefix: Option<&str>) -> Vec<Value> {
    let items = v.get("errors").and_then(Value::as_array).into_iter().flatten();
    items
        .map(|e| {
            let msg = with_sources(e.get("error").and_then(Value::as_str).unwrap_or("failed"), e);
            match (e.get("id").and_then(Value::as_str), prefix) {
                (Some(id), Some(p)) => json!({ "id": format!("{p}:{id}"), "error": msg }),
                _ => json!({ "error": msg }),
            }
        })
        .collect()
}

fn address(a: &Value) -> Option<String> {
    let email = a.get("email")?.as_str()?;
    Some(match a.get("name").and_then(Value::as_str) {
        Some(n) if !n.is_empty() => format!("{n} <{email}>"),
        _ => email.to_string(),
    })
}

fn addresses(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(address).collect()
}

/// One envelope as `mail_read` returns it.
fn envelope(e: &Value, account: &str, mailbox: &str) -> Value {
    let has = |flag: &str| {
        e.get("flags").and_then(Value::as_array).is_some_and(|f| f.iter().any(|x| x.get("iana").and_then(Value::as_str) == Some(flag)))
    };
    json!({
        "id": format!("{account}:{mailbox}:{}", e.get("id").and_then(Value::as_str).unwrap_or_default()),
        "account": account,
        "mailbox": mailbox,
        "subject": e.get("subject").and_then(Value::as_str).unwrap_or_default(),
        "from": addresses(e.get("from")).join(", "),
        "to": addresses(e.get("to")),
        "date": e.get("date"),
        "unread": !has("seen"),
        "flagged": has("flagged"),
    })
}

fn sent_at(m: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(m.get("date")?.as_str()?).ok()
}

/// Readable text of an HTML-only message: no scripts or styles, a line per block, common entities.
fn html_to_text(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while let Some(open) = html[i..].find('<').map(|p| p + i) {
        out.push_str(&html[i..open].replace(['\r', '\n'], " "));
        let rest = &lower[open..];
        let name: String = rest[1..].chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '!' | '-')).collect();
        // Skipped whole: their content is not text.
        let end = match name.as_str() {
            "style" | "script" | "head" | "title" => {
                let close = format!("</{name}");
                rest.find(&close).and_then(|p| rest[p..].find('>').map(|q| p + q))
            }
            n if n.starts_with("!--") => rest.find("-->").map(|p| p + 2),
            _ => rest.find('>'),
        };
        if matches!(name.trim_start_matches('/'), "br" | "p" | "div" | "tr" | "li" | "table" | "h1" | "h2" | "h3" | "h4") {
            out.push('\n');
        }
        match end {
            Some(e) => i = open + e + 1,
            None => {
                i = html.len();
                break;
            }
        }
    }
    out.push_str(&html[i..].replace(['\r', '\n'], " "));
    for (entity, c) in
        [("&nbsp;", " "), ("&#160;", " "), ("&zwnj;", ""), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&amp;", "&")]
    {
        out = out.replace(entity, c);
    }
    let lines = out.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "));
    let mut text: Vec<String> = Vec::new();
    for l in lines {
        if !(l.is_empty() && text.last().map_or(true, |p| p.is_empty())) {
            text.push(l);
        }
    }
    text.join("\n").trim().to_string()
}

/// `message read` → the message with a plain-text body.
fn full_message(v: &Value, id: &MsgId, headers: bool) -> Value {
    let mut m = envelope(v, &id.account, &id.mailbox);
    m["cc"] = json!(addresses(v.pointer("/headers/cc")));
    m["body"] = match (v.get("text").and_then(Value::as_str), v.get("html").and_then(Value::as_str)) {
        (Some(t), _) if !t.trim().is_empty() => json!(t.replace("\r\n", "\n")),
        (_, Some(h)) => json!(html_to_text(h)),
        _ => json!(""),
    };
    let parts = v.get("parts").and_then(Value::as_array).into_iter().flatten();
    m["attachments"] = parts
        .filter(|p| p.get("role").and_then(Value::as_str) == Some("attachment"))
        .map(|p| json!({ "filename": p.get("filename"), "mime": p.get("mime"), "size": p.get("size") }))
        .collect();
    if headers {
        m["headers"] = v.get("headers").cloned().unwrap_or(Value::Null);
    }
    m
}

/// `3.0.0` from `himalaya v3.0.0 +gmail +imap …`.
fn parse_version(out: &str) -> Option<semver::Version> {
    out.split_whitespace().find_map(|w| semver::Version::parse(w.trim_start_matches('v')).ok())
}

// ---------------------------------------------------------------- client

/// The CLI and the config file it reads.
pub struct Himalaya {
    program: PathBuf,
    config: PathBuf,
}

impl Himalaya {
    pub fn local() -> R<Self> {
        Ok(Self { program: "himalaya".into(), config: mail_config::default_path()? })
    }

    #[cfg(test)]
    pub fn with(program: PathBuf, config: PathBuf) -> Self {
        Self { program, config }
    }

    pub fn config_path(&self) -> &std::path::Path {
        &self.config
    }

    pub fn accounts(&self) -> R<Vec<MailAccountView>> {
        mail_config::accounts(&self.config)
    }

    /// The installed version, `None` when Himalaya is missing or does not answer.
    pub async fn version(&self) -> Option<semver::Version> {
        let mut cmd = Command::new(&self.program);
        cmd.arg("--version").stdin(Stdio::null()).kill_on_drop(true);
        let out = tokio::time::timeout(Duration::from_secs(5), cmd.output()).await.ok()?.ok()?;
        parse_version(&String::from_utf8_lossy(&out.stdout))
    }

    /// Why mail cannot be used on this hub, or `None` when it can.
    pub async fn unavailable_reason(&self) -> Option<String> {
        match self.version().await {
            None => return Some(NOT_INSTALLED.into()),
            Some(v) if v.major < MIN_MAJOR => return Some(format!("Himalaya {v} is too old: version {MIN_MAJOR} or later is needed")),
            Some(_) => {}
        }
        match self.accounts() {
            Err(e) => Some(e),
            Ok(a) if a.is_empty() => Some(NO_ACCOUNTS.into()),
            Ok(_) => None,
        }
    }

    /// The accounts to act on: the one asked for (by name or address), or all of them.
    fn pick(&self, wanted: Option<String>) -> R<Vec<String>> {
        let all = self.accounts()?;
        if all.is_empty() {
            return Err(NO_ACCOUNTS.into());
        }
        let Some(w) = wanted else { return Ok(all.into_iter().map(|a| a.name).collect()) };
        let hit = all.iter().find(|a| a.name == w).or_else(|| all.iter().find(|a| a.email.eq_ignore_ascii_case(&w)));
        hit.map(|a| vec![a.name.clone()]).ok_or_else(|| {
            let names: Vec<&str> = all.iter().map(|a| a.name.as_str()).collect();
            format!("no mail account '{w}' (accounts: {})", names.join(", "))
        })
    }

    /// The account a new message is sent from: the one asked for, the default, or the only one.
    fn sender(&self, wanted: Option<String>) -> R<String> {
        if wanted.is_none() {
            let all = self.accounts()?;
            if let Some(a) = all.iter().find(|a| a.default) {
                return Ok(a.name.clone());
            }
            if all.len() > 1 {
                return Err("no default mail account: name one in 'account', or pick a default in Settings > Mail accounts".into());
            }
        }
        Ok(self.pick(wanted)?.remove(0))
    }

    async fn run(&self, call: Call, timeout: Duration) -> R<Value> {
        let mut cmd = Command::new(&self.program);
        cmd.arg(format!("--config={}", self.config.display()))
            .arg(format!("--account={}", call.account))
            .arg("--json")
            .args(&call.args)
            // Bitwarden's CLI fails at once instead of prompting for the master password.
            .env("BW_NOINTERACTION", "true")
            .stdin(if call.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                NOT_INSTALLED.to_string()
            } else {
                format!("failed to run himalaya: {e}")
            }
        })?;
        let pipe = child.stdin.take();
        let feed = async {
            if let (Some(mut pipe), Some(text)) = (pipe, &call.stdin) {
                // A command that fails early closes the pipe; its own error says why.
                let _ = pipe.write_all(text.as_bytes()).await;
            }
        };
        let work = async { tokio::join!(feed, child.wait_with_output()).1 };
        let out = tokio::time::timeout(timeout, work)
            .await
            .map_err(|_| {
                format!("himalaya timed out after {}s (is the password command waiting for an unlock?)", timeout.as_secs())
            })?
            .map_err(|e| format!("failed to run himalaya: {e}"))?;
        parse_output(out.status.code(), &String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr))
    }

    fn call(account: &str, args: Vec<String>) -> Call {
        Call { account: account.into(), args, stdin: None }
    }

    /// Runs one call per account at once. Fails only when every account failed; otherwise the
    /// failures come back beside the results.
    async fn each(&self, calls: Vec<Call>) -> R<(Vec<(String, Value)>, Vec<Value>)> {
        let results = futures::future::join_all(calls.into_iter().map(|c| async move { (c.account.clone(), self.run(c, TIMEOUT).await) })).await;
        let (mut ok, mut errors) = (Vec::new(), Vec::new());
        for (account, r) in results {
            match r {
                Ok(v) => ok.push((account, v)),
                Err(e) => errors.push(json!({ "account": account, "error": e })),
            }
        }
        if ok.is_empty() {
            let all: Vec<String> = errors
                .iter()
                .map(|e| format!("{}: {}", e["account"].as_str().unwrap_or_default(), e["error"].as_str().unwrap_or_default()))
                .collect();
            return Err(all.join("; "));
        }
        Ok((ok, errors))
    }

    /// `mail_read`.
    pub async fn read(&self, args: &Value) -> R<Value> {
        let mode = req(args, "mode")?;
        match mode.as_str() {
            "list" | "search" => {
                if mode == "search" && ["query", "from", "subject"].iter().all(|k| s(args, k).is_none()) {
                    return Err("search needs 'query', 'from' or 'subject'".into());
                }
                let mailbox = s(args, "mailbox").unwrap_or_else(|| "inbox".into());
                let calls = self.pick(s(args, "account"))?.iter().map(|a| search_call(args, a)).collect::<R<Vec<_>>>()?;
                let (results, mut errors) = self.each(calls).await?;
                let mut messages = Vec::new();
                for (account, v) in &results {
                    messages.extend(v["envelopes"].as_array().into_iter().flatten().map(|e| envelope(e, account, &mailbox)));
                    errors.extend(item_errors(v, Some(&format!("{account}:{mailbox}"))));
                }
                messages.sort_by_key(|m| std::cmp::Reverse(sent_at(m)));
                messages.truncate(limit(args));
                Ok(json!({ "messages": messages, "errors": errors }))
            }
            "show" => {
                let id = MsgId::of(args)?;
                let argv = vec!["message".into(), "read".into(), format!("--mailbox={}", id.mailbox), "--".into(), id.uid.clone()];
                let v = self.run(Self::call(&id.account, argv), TIMEOUT).await?;
                Ok(json!({ "message": full_message(&v, &id, b(args, "headers")) }))
            }
            "unread" => {
                let mailbox = s(args, "mailbox").unwrap_or_else(|| "INBOX".into());
                let calls = self
                    .pick(s(args, "account"))?
                    .iter()
                    .map(|a| Self::call(a, vec!["imap".into(), "status".into(), "--".into(), mailbox.clone()]))
                    .collect();
                let (results, errors) = self.each(calls).await?;
                let counts: Vec<Value> = results
                    .iter()
                    .map(|(a, v)| json!({ "account": a, "mailbox": mailbox, "unread": v["unseen"], "total": v["messages"] }))
                    .collect();
                let total: u64 = counts.iter().filter_map(|c| c["unread"].as_u64()).sum();
                Ok(json!({ "total": total, "counts": counts, "errors": errors }))
            }
            "mailboxes" => {
                let calls = self.pick(s(args, "account"))?.iter().map(|a| Self::call(a, strings(&["mailbox", "list"]))).collect();
                let (results, errors) = self.each(calls).await?;
                let mailboxes: Vec<Value> = results
                    .iter()
                    .flat_map(|(a, v)| {
                        let boxes = v["mailboxes"].as_array().into_iter().flatten();
                        boxes.map(move |m| json!({ "account": a, "name": m["name"], "role": m["role"] }))
                    })
                    .collect();
                Ok(json!({ "mailboxes": mailboxes, "errors": errors }))
            }
            "accounts" => Ok(json!({ "accounts": self.account_list()? })),
            "doctor" => {
                let version = self.version().await;
                let mut checks = Vec::new();
                if version.is_some() {
                    let accounts = self.accounts()?;
                    checks = futures::future::join_all(accounts.iter().map(|a| async {
                        self.check(&a.name).await.unwrap_or_else(|e| json!({ "account": a.name, "ok": false, "error": e }))
                    }))
                    .await;
                }
                Ok(json!({ "doctor": {
                    "problem": self.unavailable_reason().await,
                    "version": version.map(|v| v.to_string()),
                    "config": self.config.display().to_string(),
                    "accounts": checks,
                } }))
            }
            m => Err(format!("unknown mode '{m}'")),
        }
    }

    /// The accounts as `mail_read` and the Mail page list them.
    pub fn account_list(&self) -> R<Vec<Value>> {
        let accounts = self.accounts()?.into_iter();
        Ok(accounts
            .map(|a| json!({ "id": a.name, "name": a.name, "type": "imap", "enabled": true, "emails": [a.email], "default": a.default }))
            .collect())
    }

    /// Signs in to one account's IMAP and SMTP servers, sending nothing.
    pub async fn check(&self, account: &str) -> R<Value> {
        let v = self.run(Self::call(account, strings(&["account", "check"])), TIMEOUT).await?;
        let backends: Vec<Value> = v
            .pointer("/accounts/0/backends")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|x| json!({ "backend": x["backend"], "ok": x["ok"], "error": x["error"] }))
            .collect();
        let ok = !backends.is_empty() && backends.iter().all(|x| x["ok"] == true);
        Ok(json!({ "account": account, "ok": ok, "backends": backends }))
    }

    /// `mail_organise` (local tier): changes the user's own mailbox, sends nothing.
    pub async fn organise(&self, args: &Value) -> R<Value> {
        let action = req(args, "action")?;
        let verb = match action.as_str() {
            "draft" => "compose",
            "reply_draft" => "reply",
            "forward_draft" => "forward",
            "delete" => return Err("unknown action 'delete' (use mail_send)".into()),
            a => return self.batch(batch_calls(a, args)?).await,
        };
        let receipt = self.compose(verb, args, Route::Draft).await?;
        match receipt["saved"].as_bool() {
            Some(true) => Ok(json!({ "ok": true, "drafted": true })),
            _ => Err("himalaya did not save the draft".into()),
        }
    }

    /// `mail_send` (outward: runs only after the user approved the confirmation card).
    pub async fn send(&self, args: &Value) -> R<Value> {
        let action = req(args, "action")?;
        let verb = match action.as_str() {
            "send" => "compose",
            "reply" | "forward" => action.as_str(),
            "delete" => return self.batch(batch_calls("delete", args)?).await,
            a => return Err(format!("unknown action '{a}'")),
        };
        if verb != "reply" && list(args, "to").is_empty() {
            return Err(format!("{action} needs 'to'"));
        }
        if verb == "compose" && s(args, "subject").is_none() {
            return Err("send needs 'subject'".into());
        }
        let receipt = self.compose(verb, args, Route::Send).await?;
        if receipt["sent"] != true {
            return Err("himalaya did not send the message".into());
        }
        // The message is out: a failed Sent copy is a warning, never a failure to retry.
        let warnings: Vec<Value> = item_errors(&receipt, None).into_iter().map(|e| e["error"].clone()).collect();
        Ok(json!({ "ok": true, "sent": true, "warnings": warnings }))
    }

    async fn compose(&self, verb: &str, args: &Value, route: Route) -> R<Value> {
        let wanted = s(args, "account");
        let account = if verb == "compose" {
            self.sender(wanted)?
        } else {
            let id = MsgId::of(args)?;
            if wanted.is_some() && self.pick(wanted)?[0] != id.account {
                return Err(format!("a {verb} goes out from the account holding the message ('{}'): drop 'account'", id.account));
            }
            id.account
        };
        let call = compose_call(verb, args, &account, route)?;
        match route {
            Route::Draft => self.run(call, TIMEOUT).await,
            Route::Send => self.run(call, SEND_TIMEOUT).await.map_err(|e| {
                if e.contains("timed out") {
                    format!("{e}. The email may have gone out: check Sent before trying again")
                } else {
                    e
                }
            }),
        }
    }

    /// Fails only when nothing was changed.
    async fn batch(&self, calls: Vec<Call>) -> R<Value> {
        let (mut done, mut errors) = (0, Vec::new());
        for call in calls {
            let sep = call.args.iter().position(|a| a == "--").unwrap_or(call.args.len());
            let mailbox = call.args[sep - 1].split_once('=').map(|x| x.1).unwrap_or_default();
            let prefix = format!("{}:{mailbox}", call.account);
            match self.run(call, TIMEOUT).await {
                Ok(v) => {
                    done += v["count"].as_u64().unwrap_or(0);
                    errors.extend(item_errors(&v, Some(&prefix)));
                }
                Err(e) => errors.push(json!({ "error": format!("{prefix}: {e}") })),
            }
        }
        if done == 0 && !errors.is_empty() {
            let all: Vec<&str> = errors.iter().filter_map(|e| e["error"].as_str()).collect();
            return Err(all.join("; "));
        }
        Ok(json!({ "ok": errors.is_empty(), "count": done, "errors": errors }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    /// A fake `himalaya`: logs its argv (one per line) and stdin, then prints `$DIR/<account>.json`
    /// (or `out.json`) and exits with `$DIR/exit` (default 0).
    fn fake(out: &str, exit: i32) -> (TempDir, Himalaya) {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new().unwrap();
        let d = tmp.path().display();
        let bin = tmp.path().join("himalaya");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" >> {d}/argv\ncat >> {d}/stdin\nacc=${{2#--account=}}\n\
             if [ -f \"{d}/$acc.json\" ]; then cat \"{d}/$acc.json\"; else cat {d}/out.json; fi\nexit {exit}\n"
        );
        std::fs::write(&bin, script).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(tmp.path().join("out.json"), out).unwrap();
        let config = tmp.path().join("config.toml");
        for name in ["home", "work"] {
            mail_config::upsert(&config, name, &mail_config::tests::input(&format!("{name}@example.com"))).unwrap();
        }
        let h = Himalaya::with(bin, config);
        (tmp, h)
    }

    /// The logged argv without the leading --config, --account and --json.
    fn argv(tmp: &TempDir) -> Vec<String> {
        let log = std::fs::read_to_string(tmp.path().join("argv")).unwrap();
        log.lines().filter(|l| !l.starts_with("--config=") && *l != "--json").map(str::to_string).collect()
    }

    const RECEIPT: &str = r#"{"id":"1","saved":true,"sent":true,"queued":false,"errors":[]}"#;

    #[test]
    fn queries() {
        let q = |v: Value| search_query(&v);
        assert_eq!(q(json!({})).unwrap(), "date:7d..");
        assert_eq!(q(json!({ "since": "all" })).unwrap(), "");
        assert_eq!(
            q(json!({ "since": "2026-12-01", "unread": true, "from": "stripe", "query": "a\" or is:read" })).unwrap(),
            r#"date:2026-12-01.. is:unread from:"stripe" (subject:"a  or is:read" or from:"a  or is:read")"#,
            "quotes cannot close the phrase"
        );
        assert!(q(json!({ "query": "\"\"" })).is_err());
        for bad in ["yesterday", "d", "7d.. is:read", "2026-13-01"] {
            assert!(q(json!({ "since": bad })).is_err(), "{bad}");
        }
    }

    #[test]
    fn ids_keep_colons_in_the_mailbox_and_reject_the_rest() {
        let m = MsgId::parse("work:a:b:12").unwrap();
        assert_eq!((m.account.as_str(), m.mailbox.as_str(), m.uid.as_str()), ("work", "a:b", "12"));
        for bad in ["", "12", "work:12", "work::12", "work:INBOX:--send", "work:INBOX:"] {
            assert!(MsgId::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn batches_are_grouped_by_mailbox() {
        let calls = batch_calls("mark_read", &json!({ "ids": ["a:INBOX:1", "b:INBOX:2", "a:INBOX:3"] })).unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].args, ["flag", "add", "--flag=seen", "--mailbox=INBOX", "--", "1", "3"]);
        let mv = batch_calls("move", &json!({ "id": "a:INBOX:1", "to_mailbox": "--x" })).unwrap();
        assert_eq!(mv[0].args, ["message", "move", "--to=--x", "--from=INBOX", "--", "1"]);
        assert!(batch_calls("move", &json!({ "id": "a:INBOX:1" })).is_err());
        assert_eq!(batch_calls("archive", &json!({ "id": "a:INBOX:1" })).unwrap()[0].args[2], "--to=archive");
    }

    #[tokio::test]
    async fn list_merges_accounts_newest_first_and_keeps_failures() {
        let env = |id: &str, date: &str, flags: &str| {
            format!(
                r#"{{"id":"{id}","flags":[{flags}],"subject":"S{id}","from":[{{"name":"Ann","email":"ann@x.co"}}],"to":[{{"name":null,"email":"me@x.co"}}],"date":"{date}"}}"#
            )
        };
        let (tmp, h) = fake("{}", 0);
        let home = format!(r#"{{"envelopes":[{}],"errors":[]}}"#, env("1", "2026-12-01T00:00:00Z", r#"{"raw":"\\Seen","iana":"seen"}"#));
        let work = format!(r#"{{"envelopes":[{}],"errors":[]}}"#, env("9", "2026-12-01T05:00:00+06:00", ""));
        std::fs::write(tmp.path().join("home.json"), home).unwrap();
        std::fs::write(tmp.path().join("work.json"), work).unwrap();
        let v = h.read(&json!({ "mode": "list" })).await.unwrap();
        let m = v["messages"].as_array().unwrap();
        assert_eq!((m[0]["id"].as_str(), m[1]["id"].as_str()), (Some("home:inbox:1"), Some("work:inbox:9")), "sorted by instant, not text");
        assert_eq!((&m[0]["unread"], &m[1]["unread"], &m[0]["from"]), (&json!(false), &json!(true), &json!("Ann <ann@x.co>")));

        std::fs::write(tmp.path().join("work.json"), r#"{"code":null,"error":"login failed","sources":["bad password"]}"#).unwrap();
        let v = h.read(&json!({ "mode": "list" })).await.unwrap();
        assert_eq!(v["messages"].as_array().unwrap().len(), 1);
        assert_eq!(v["errors"][0], json!({ "account": "work", "error": "himalaya: login failed: bad password" }));
        let e = h.read(&json!({ "mode": "list", "account": "work@example.com" })).await.unwrap_err();
        assert!(e.contains("work: himalaya: login failed"), "{e}");
        let e = h.read(&json!({ "mode": "list", "account": "Google" })).await.unwrap_err();
        assert!(e.contains("no mail account 'Google' (accounts: home, work)"), "{e}");
        assert!(h.read(&json!({ "mode": "search" })).await.is_err());
    }

    #[tokio::test]
    async fn show_returns_text_or_stripped_html() {
        let out = r#"{"id":"5","flags":[],"subject":"Hi","from":[],"to":[],"date":null,"headers":{"cc":[{"name":null,"email":"c@x.co"}]},
            "text":null,"html":"<head><title>x</title></head><style>p{}</style><p>Hello&nbsp;<b>Ann</b></p><p>5 &lt; 6</p>",
            "parts":[{"role":"body","mime":"text/html"},{"role":"attachment","filename":"a.pdf","mime":"application/pdf","size":9}]}"#;
        let (tmp, h) = fake(out, 0);
        let v = h.read(&json!({ "mode": "show", "id": "work:Sent Mail:5" })).await.unwrap();
        let m = &v["message"];
        assert_eq!(m["body"], "Hello Ann\n\n5 < 6");
        assert_eq!((&m["cc"][0], &m["attachments"][0]["filename"]), (&json!("c@x.co"), &json!("a.pdf")));
        assert!(m.get("headers").is_none());
        assert_eq!(argv(&tmp), ["--account=work", "message", "read", "--mailbox=Sent Mail", "--", "5"]);
    }

    #[tokio::test]
    async fn organise_never_sends() {
        let (tmp, h) = fake(r#"{"id":"1","saved":true,"sent":false,"queued":false,"errors":[]}"#, 0);
        let body = json!({ "action": "draft", "to": ["a@x.co", "b@x.co"], "subject": "--send", "body": "--send" });
        assert_eq!(h.organise(&body).await.unwrap()["drafted"], true);
        h.organise(&json!({ "action": "reply_draft", "id": "work:INBOX:1", "all": true, "body": "ok" })).await.unwrap();
        let log = argv(&tmp);
        assert_eq!(
            log,
            [
                "--account=home", "message", "compose", "--save=drafts", "--subject=--send", "--to=a@x.co", "--to=b@x.co",
                "--account=work", "message", "reply", "--save=drafts", "--all", "--mailbox=INBOX", "--", "1"
            ]
        );
        assert_eq!(std::fs::read_to_string(tmp.path().join("stdin")).unwrap(), "--sendok", "bodies travel on stdin only");
        assert!(h.organise(&json!({ "action": "delete", "id": "work:INBOX:1" })).await.is_err());
        assert!(h.organise(&json!({ "action": "send", "to": "a@x.co", "subject": "S" })).await.is_err());
    }

    #[tokio::test]
    async fn send_validates_before_running_and_uses_the_right_account() {
        let (tmp, h) = fake(RECEIPT, 0);
        for bad in [
            json!({ "action": "send", "subject": "S" }),
            json!({ "action": "send", "to": "a@x.co" }),
            json!({ "action": "forward", "id": "work:INBOX:1" }),
            json!({ "action": "reply", "id": "nope" }),
            json!({ "action": "reply", "id": "work:INBOX:1", "account": "home" }),
        ] {
            assert!(h.send(&bad).await.is_err(), "{bad}");
        }
        assert!(!tmp.path().join("argv").exists(), "nothing ran");
        let r = h.send(&json!({ "action": "send", "to": "a@x.co", "subject": "Hi\nBcc: evil@x.co", "body": "B", "account": "work" })).await.unwrap();
        assert_eq!(r, json!({ "ok": true, "sent": true, "warnings": [] }));
        assert_eq!(argv(&tmp), ["--account=work", "message", "compose", "--send", "--subject=Hi Bcc: evil@x.co", "--to=a@x.co"]);
    }

    #[tokio::test]
    async fn a_sent_message_whose_copy_failed_is_sent() {
        let out = r#"{"id":null,"saved":false,"sent":true,"queued":false,"errors":[{"id":null,"code":"mailbox-not-found","error":"Message sent, but saving a copy to Sent failed","sources":["no such mailbox"]}]}"#;
        let (_tmp, h) = fake(out, PARTIAL);
        let r = h.send(&json!({ "action": "send", "to": "a@x.co", "subject": "S" })).await.unwrap();
        assert_eq!(r["warnings"][0], "Message sent, but saving a copy to Sent failed: no such mailbox");
    }

    #[tokio::test]
    async fn batch_reports_partial_and_total_failure() {
        let missing = r#"{"id":"99","code":"message-not-found","error":"Message not found in the mailbox","sources":[]}"#;
        let (_tmp, h) = fake(&format!(r#"{{"count":1,"errors":[{missing}]}}"#), PARTIAL);
        let r = h.organise(&json!({ "action": "flag", "ids": ["work:INBOX:1", "work:INBOX:99"] })).await.unwrap();
        assert_eq!((&r["ok"], &r["count"], &r["errors"][0]["id"]), (&json!(false), &json!(1), &json!("work:INBOX:99")));
        let (_tmp, h) = fake(&format!(r#"{{"count":0,"errors":[{missing}]}}"#), PARTIAL);
        assert!(h.send(&json!({ "action": "delete", "id": "work:INBOX:99" })).await.unwrap_err().contains("not found"));
    }

    #[test]
    fn output_parsing() {
        assert_eq!(parse_output(Some(0), r#"{"count":3}"#, "").unwrap()["count"], 3);
        let e = parse_output(Some(1), r#"{"code":"x","error":"Account `a` not found","sources":[]}"#, "").unwrap_err();
        assert_eq!(e, "himalaya: Account `a` not found");
        // An older Himalaya does not know the flags and prints plain text.
        assert!(parse_output(Some(2), "", "error: unexpected argument").unwrap_err().contains("version 3 or later"));
        assert_eq!(parse_version("himalaya v3.0.0 +imap +smtp\nbuild: linux").unwrap().major, 3);
        assert!(parse_version("nope").is_none());
    }

    #[tokio::test]
    async fn missing_binary_or_accounts_is_a_clear_error() {
        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.toml");
        let h = Himalaya::with("himalaya-definitely-not-installed".into(), config.clone());
        assert_eq!(h.read(&json!({ "mode": "list" })).await.unwrap_err(), NO_ACCOUNTS);
        mail_config::upsert(&config, "work", &mail_config::tests::input("w@example.com")).unwrap();
        assert!(h.read(&json!({ "mode": "list" })).await.unwrap_err().contains(NOT_INSTALLED));
        assert_eq!(h.unavailable_reason().await.as_deref(), Some(NOT_INSTALLED));
    }
}
