//! Mail accounts for Himalaya, edited in Settings › Mail accounts and stored where Himalaya reads
//! them: `~/.config/himalaya/config.toml`. The file is the only store, so hand edits show up here.
//!
//! Passwords never pass through Workbench: each account keeps a shell command that prints its
//! password (`rbw get …`, `bw get password …`), which Himalaya runs on every connection. Keys this
//! module does not know are kept on save; a file Workbench did not write is backed up first.

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use toml::{Table, Value};

type R<T> = Result<T, String>;

const HEADER: &str = "# Managed by Workbench (Settings > Mail accounts). Comments are not kept on save.\n";
/// SASL mechanisms that take a username and a password.
const AUTH: &[&str] = &["plain", "login", "scram-sha-256"];
/// (`mailbox.alias` key, field) pairs are filled from the server's own roles when left empty.
const ROLES: &[&str] = &["sent", "drafts", "trash", "archive"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    Tls,
    Starttls,
    /// Cleartext: accepted for a loopback server only.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailServer {
    pub host: String,
    pub port: u16,
    pub security: Security,
}

/// Mailbox names overriding the roles the server announces. Empty = the server's own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MailboxNames {
    pub sent: String,
    pub drafts: String,
    pub trash: String,
    pub archive: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailAccountInput {
    pub email: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub default: bool,
    pub login: String,
    #[serde(default = "default_auth")]
    pub auth: String,
    pub password_command: String,
    pub imap: MailServer,
    pub smtp: MailServer,
    #[serde(default)]
    pub mailboxes: MailboxNames,
    /// Copy sent mail to the Sent mailbox. Off for providers that file it themselves (Gmail).
    #[serde(default = "yes")]
    pub save_copy: bool,
}

fn default_auth() -> String {
    "plain".into()
}

fn yes() -> bool {
    true
}

/// One account as the file has it; servers are absent when the file gives none Workbench can show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MailAccountView {
    pub name: String,
    pub email: String,
    pub display_name: String,
    pub default: bool,
    pub login: String,
    pub auth: String,
    pub password_command: String,
    /// The file holds a password in the clear (never returned): the UI asks for a command instead.
    pub raw_password: bool,
    pub imap: Option<MailServer>,
    pub smtp: Option<MailServer>,
    pub mailboxes: MailboxNames,
    pub save_copy: bool,
}

pub fn default_path() -> R<PathBuf> {
    Ok(dirs::home_dir().ok_or("no home directory")?.join(".config/himalaya/config.toml"))
}

// ---------------------------------------------------------------- reading

fn load(path: &Path) -> R<Table> {
    match std::fs::read_to_string(path) {
        Ok(s) => s.parse::<Table>().map_err(|e| format!("{} is not valid TOML: {}", path.display(), e.message())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Table::new()),
        Err(e) => Err(format!("could not read {}: {e}", path.display())),
    }
}

fn get<'a>(t: &'a Table, keys: &[&str]) -> Option<&'a Value> {
    let (last, parents) = keys.split_last()?;
    parents.iter().try_fold(t, |t, k| t.get(*k)?.as_table())?.get(*last)
}

fn text(t: &Table, keys: &[&str]) -> String {
    get(t, keys).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// A command as one shell line; Himalaya also takes an argv array.
fn command_line(v: &Value) -> String {
    let quote = |a: &str| {
        if !a.is_empty() && a.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c)) {
            a.to_string()
        } else {
            format!("'{}'", a.replace('\'', r"'\''"))
        }
    };
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(Value::as_str).map(quote).collect::<Vec<_>>().join(" "),
        _ => String::new(),
    }
}

/// `imap.server` + `imap.starttls` → host, port and security. A bare host means implicit TLS.
fn read_server(acc: &Table, proto: &str) -> Option<MailServer> {
    let raw = text(acc, &[proto, "server"]);
    let raw = if raw.contains("://") { raw } else { format!("{proto}s://{raw}") };
    let url = url::Url::parse(&raw).ok()?;
    let host = url.host_str().filter(|h| !h.is_empty())?.to_string();
    let starttls = get(acc, &[proto, "starttls"]).and_then(Value::as_bool).unwrap_or(false);
    let security = match url.scheme() {
        s if s == format!("{proto}s") => Security::Tls,
        s if s == proto && starttls => Security::Starttls,
        s if s == proto => Security::None,
        _ => return None,
    };
    let default_port = match (proto, security) {
        ("imap", Security::Tls) => 993,
        ("imap", _) => 143,
        (_, Security::Tls) => 465,
        _ => 25,
    };
    Some(MailServer { host, port: url.port().unwrap_or(default_port), security })
}

fn view(name: &str, acc: &Table) -> MailAccountView {
    let sasl = ["imap", "smtp"].iter().find_map(|p| get(acc, &[p, "sasl"])?.as_table()?.iter().next());
    let creds = sasl.and_then(|(_, v)| v.as_table()).cloned().unwrap_or_default();
    let role = |r: &str| text(acc, &["mailbox", "alias", r]);
    MailAccountView {
        name: name.to_string(),
        email: text(acc, &["email"]),
        display_name: text(acc, &["display-name"]),
        default: get(acc, &["default"]).and_then(Value::as_bool).unwrap_or(false),
        login: text(&creds, &["username"]),
        auth: sasl.map_or_else(default_auth, |(k, _)| k.clone()),
        password_command: get(&creds, &["password", "command"]).map(command_line).unwrap_or_default(),
        raw_password: get(&creds, &["password", "raw"]).is_some(),
        imap: read_server(acc, "imap"),
        smtp: read_server(acc, "smtp"),
        mailboxes: MailboxNames { sent: role("sent"), drafts: role("drafts"), trash: role("trash"), archive: role("archive") },
        save_copy: get(acc, &["message", "send", "save-copy"]).and_then(Value::as_bool).unwrap_or(true),
    }
}

/// Every account in the file, by name. No file = no accounts.
pub fn accounts(path: &Path) -> R<Vec<MailAccountView>> {
    let doc = load(path)?;
    let Some(accs) = doc.get("accounts").and_then(Value::as_table) else { return Ok(Vec::new()) };
    Ok(accs.iter().filter_map(|(n, v)| Some(view(n, v.as_table()?))).collect())
}

// ---------------------------------------------------------------- writing

fn valid_name(name: &str) -> bool {
    name.len() <= 64
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

fn is_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

fn validate(input: &MailAccountInput) -> R<()> {
    if !super::mail_templates::is_valid_email(&input.email) {
        return Err("Enter a valid email address".into());
    }
    if input.login.trim().is_empty() {
        return Err("Login is required".into());
    }
    if !AUTH.contains(&input.auth.as_str()) {
        return Err(format!("Sign-in method must be one of {}", AUTH.join(", ")));
    }
    let cmd = input.password_command.trim();
    if cmd.is_empty() || cmd.contains(['\n', '\r']) {
        return Err("Password command is required, on one line".into());
    }
    for (label, s) in [("IMAP", &input.imap), ("SMTP", &input.smtp)] {
        let host = s.host.trim();
        if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c)) {
            return Err(format!("{label} server must be a host name, without a scheme or port"));
        }
        if s.port == 0 {
            return Err(format!("{label} port is required"));
        }
        if s.security == Security::None && !is_loopback(host) {
            return Err(format!("{label} without encryption is allowed for a server on this machine only"));
        }
    }
    Ok(())
}

/// The sub-table at `key`, created when missing (or when something else sits there).
fn sub<'a>(t: &'a mut Table, key: &str) -> &'a mut Table {
    let v = t.entry(key).or_insert_with(|| Value::Table(Table::new()));
    if !v.is_table() {
        *v = Value::Table(Table::new());
    }
    v.as_table_mut().expect("just made a table")
}

fn put_text(t: &mut Table, key: &str, value: &str) {
    match value.trim() {
        "" => drop(t.remove(key)),
        v => drop(t.insert(key.into(), v.into())),
    }
}

fn apply(acc: &mut Table, input: &MailAccountInput) {
    put_text(acc, "email", &input.email);
    put_text(acc, "display-name", &input.display_name);
    for (proto, s) in [("imap", &input.imap), ("smtp", &input.smtp)] {
        let t = sub(acc, proto);
        let scheme = if s.security == Security::Tls { format!("{proto}s") } else { proto.to_string() };
        t.insert("server".into(), format!("{scheme}://{}:{}", s.host.trim(), s.port).into());
        t.insert("starttls".into(), (s.security == Security::Starttls).into());
        let mut creds = Table::new();
        creds.insert("username".into(), input.login.trim().into());
        sub(&mut creds, "password").insert("command".into(), input.password_command.trim().into());
        let mut sasl = Table::new();
        sasl.insert(input.auth.clone(), creds.into());
        t.insert("sasl".into(), sasl.into());
    }
    let m = &input.mailboxes;
    let alias = sub(sub(acc, "mailbox"), "alias");
    for (role, name) in ROLES.iter().zip([&m.sent, &m.drafts, &m.trash, &m.archive]) {
        put_text(alias, role, name);
    }
    let send = sub(sub(acc, "message"), "send");
    // A mailbox name there already means "yes, into this one": keep it.
    if !(input.save_copy && send.get("save-copy").is_some_and(Value::is_str)) {
        send.insert("save-copy".into(), input.save_copy.into());
    }
}

/// Exactly one default: `wanted`, else the current one, else the first account.
fn settle_default(accs: &mut Table, wanted: Option<&str>) {
    let is_default = |v: &Value| v.get("default").and_then(Value::as_bool) == Some(true);
    let name = wanted
        .map(str::to_string)
        .or_else(|| accs.iter().find(|(_, v)| is_default(v)).map(|(k, _)| k.clone()))
        .or_else(|| accs.keys().next().cloned());
    for (k, v) in accs.iter_mut() {
        if let Some(t) = v.as_table_mut() {
            if Some(k) == name.as_ref() {
                t.insert("default".into(), true.into());
            } else {
                t.remove("default");
            }
        }
    }
}

fn save(path: &Path, doc: &Table) -> R<()> {
    let err = |e: std::io::Error| format!("could not write {}: {e}", path.display());
    // A symlinked config (dotfiles) stays a symlink: write its target.
    let path = &std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let dir = path.parent().ok_or("config path has no folder")?;
    std::fs::create_dir_all(dir).map_err(err)?;
    if std::fs::read_to_string(path).is_ok_and(|s| !s.starts_with(HEADER)) {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        std::fs::copy(path, dir.join(format!("config.toml.{stamp}.bak"))).map_err(err)?;
    }
    let body = toml::to_string_pretty(doc).map_err(|e| e.to_string())?;
    // tempfile creates it 0600, and the rename makes the swap atomic.
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    std::io::Write::write_all(&mut tmp, format!("{HEADER}\n{body}").as_bytes()).map_err(err)?;
    tmp.persist(path).map_err(|e| err(e.error))?;
    Ok(())
}

static WRITE: Mutex<()> = Mutex::new(());

/// Creates or updates one account.
pub fn upsert(path: &Path, name: &str, input: &MailAccountInput) -> R<()> {
    validate(input)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut doc = load(path)?;
    let accs = sub(&mut doc, "accounts");
    if !accs.contains_key(name) && !valid_name(name) {
        return Err("Account name may use letters, digits, '-', '_' and '.', starting with a letter or digit".into());
    }
    apply(sub(accs, name), input);
    settle_default(accs, input.default.then_some(name));
    save(path, &doc)
}

/// Removes one account; `false` when the file has no such account.
pub fn remove(path: &Path, name: &str) -> R<bool> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut doc = load(path)?;
    let accs = sub(&mut doc, "accounts");
    if accs.remove(name).is_none() {
        return Ok(false);
    }
    settle_default(accs, None);
    save(path, &doc)?;
    Ok(true)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use tempfile::TempDir;

    pub fn input(email: &str) -> MailAccountInput {
        MailAccountInput {
            email: email.into(),
            display_name: "Ann".into(),
            default: false,
            login: email.into(),
            auth: "plain".into(),
            password_command: "rbw get mail".into(),
            imap: MailServer { host: "imap.example.com".into(), port: 993, security: Security::Tls },
            smtp: MailServer { host: "smtp.example.com".into(), port: 587, security: Security::Starttls },
            mailboxes: MailboxNames { archive: "[Gmail]/All Mail".into(), ..Default::default() },
            save_copy: false,
        }
    }

    #[test]
    fn round_trips_and_writes_what_himalaya_reads() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("himalaya/config.toml");
        assert!(accounts(&path).unwrap().is_empty());
        upsert(&path, "work", &input("ann@example.com")).unwrap();

        let v = accounts(&path).unwrap().remove(0);
        let want = input("ann@example.com");
        assert!(v.default, "the first account becomes the default");
        assert_eq!((v.name.as_str(), &v.email, &v.login, &v.password_command), ("work", &want.email, &want.login, &want.password_command));
        assert_eq!((v.imap.unwrap(), v.smtp.unwrap(), v.mailboxes, v.save_copy), (want.imap, want.smtp, want.mailboxes, false));

        let doc = load(&path).unwrap();
        let acc = doc["accounts"]["work"].as_table().unwrap();
        assert_eq!(text(acc, &["imap", "server"]), "imaps://imap.example.com:993");
        assert_eq!(text(acc, &["smtp", "server"]), "smtp://smtp.example.com:587");
        assert_eq!(get(acc, &["smtp", "starttls"]).unwrap().as_bool(), Some(true));
        assert_eq!(text(acc, &["smtp", "sasl", "plain", "password", "command"]), "rbw get mail");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn one_default_survives_edits_and_deletes() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("c.toml");
        let default = |p: &Path| accounts(p).unwrap().into_iter().filter(|a| a.default).map(|a| a.name).collect::<Vec<_>>();
        upsert(&path, "a", &input("a@example.com")).unwrap();
        upsert(&path, "b", &input("b@example.com")).unwrap();
        assert_eq!(default(&path), ["a"]);
        upsert(&path, "b", &MailAccountInput { default: true, ..input("b@example.com") }).unwrap();
        assert_eq!(default(&path), ["b"]);
        assert!(remove(&path, "b").unwrap());
        assert_eq!(default(&path), ["a"]);
        assert!(!remove(&path, "b").unwrap());
    }

    #[test]
    fn hand_written_file_is_backed_up_and_unknown_keys_kept() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.toml");
        let old = r#"
            theme = "x"
            [accounts.me]
            email = "me@example.com"
            signature = "Bye"
            imap.server = "imap.example.com"
            imap.id.auto = true
            imap.sasl.login.username = "me"
            imap.sasl.login.password.raw = "hunter2"
            smtp.server = "smtp://127.0.0.1"
            message.send.save-copy = "Outbox"
        "#;
        std::fs::write(&path, old).unwrap();
        let v = accounts(&path).unwrap().remove(0);
        assert!(v.raw_password && v.password_command.is_empty() && v.save_copy);
        assert!(!serde_json::to_string(&v).unwrap().contains("hunter2"), "a stored password never leaves the file");
        assert_eq!(v.auth, "login");
        assert_eq!(v.imap.unwrap(), MailServer { host: "imap.example.com".into(), port: 993, security: Security::Tls });
        assert_eq!(v.smtp.unwrap(), MailServer { host: "127.0.0.1".into(), port: 25, security: Security::None });

        upsert(&path, "me", &MailAccountInput { save_copy: true, ..input("me@example.com") }).unwrap();
        upsert(&path, "me", &MailAccountInput { save_copy: true, ..input("me@example.com") }).unwrap();
        let doc = load(&path).unwrap();
        let acc = doc["accounts"]["me"].as_table().unwrap();
        assert_eq!((text(&doc, &["theme"]), text(acc, &["signature"])), ("x".to_string(), "Bye".to_string()));
        assert_eq!(get(acc, &["imap", "id", "auto"]).unwrap().as_bool(), Some(true));
        assert_eq!(text(acc, &["message", "send", "save-copy"]), "Outbox");
        assert!(!std::fs::read_to_string(&path).unwrap().contains("hunter2"));
        let baks: Vec<_> = std::fs::read_dir(tmp.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".bak"))
            .collect();
        assert_eq!(baks.len(), 1, "only the file Workbench did not write is backed up");
        assert_eq!(std::fs::read_to_string(baks[0].path()).unwrap(), old);
    }

    #[test]
    fn refuses_bad_input_and_broken_files() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.toml");
        let bad = |f: fn(&mut MailAccountInput)| {
            let mut i = input("ann@example.com");
            f(&mut i);
            upsert(&path, "a", &i).unwrap_err()
        };
        assert!(bad(|i| i.email = "nope".into()).contains("email"));
        assert!(bad(|i| i.password_command = " ".into()).contains("Password command"));
        assert!(bad(|i| i.auth = "xoauth2".into()).contains("Sign-in"));
        assert!(bad(|i| i.imap.host = "imaps://x".into()).contains("IMAP server"));
        assert!(bad(|i| i.smtp.security = Security::None).contains("this machine only"));
        for name in ["", "-a", "a:b", "a b"] {
            assert!(upsert(&path, name, &input("ann@example.com")).unwrap_err().contains("Account name"), "{name}");
        }
        assert!(!path.exists());

        std::fs::write(&path, "[accounts").unwrap();
        assert!(upsert(&path, "a", &input("ann@example.com")).unwrap_err().contains("not valid TOML"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[accounts", "a broken file is left alone");
    }

    #[test]
    fn array_commands_show_as_a_shell_line() {
        let v: Table = r#"c = ["bw", "get", "password", "my mail"]"#.parse().unwrap();
        assert_eq!(command_line(&v["c"]), "bw get password 'my mail'");
    }
}
