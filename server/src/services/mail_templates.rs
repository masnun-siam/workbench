//! Email templates and the send path behind the Mail page and the `mail_templates_*` / `mail_send`
//! MCP tools. Routes and tools both call these functions; nothing here talks HTTP.
//!
//! Placeholders are `{{name}}` or `{{name|default}}` (allowed in to/cc/bcc/subject/body), and
//! `{{date}}` fills itself with today's date. Sends are validated BEFORE amail is called: Mail
//! autosaves to Drafts on message creation, so a half-valid call would leave a stray draft.

use std::{collections::HashSet, future::Future, sync::OnceLock};

use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    models::{MailSendLogRecord, MailTemplateRecord},
};

// ---------------------------------------------------------------- placeholders

/// Fills `{{key}}` / `{{key|default}}` placeholders from `vars`; `{{date}}` defaults to `today`.
/// A var counts as given when it is a non-blank value; otherwise the inline default applies.
/// Errors listing every placeholder that is left without a value.
pub fn fill_vars(text: &str, vars: &Map<String, Value>, today: &str) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut missing: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("{{") {
        let Some(j) = rest[i + 2..].find("}}") else { break };
        out.push_str(&rest[..i]);
        let inner = &rest[i + 2..i + 2 + j];
        let (name, default) = match inner.split_once('|') {
            Some((n, d)) => (n.trim(), Some(d)),
            None => (inner.trim(), None),
        };
        let given = vars.get(name).and_then(|v| match v {
            Value::String(s) if s.trim().is_empty() => None,
            Value::String(s) => Some(s.clone()),
            Value::Null => None,
            other => Some(other.to_string()),
        });
        if let Some(v) = given {
            out.push_str(&v);
        } else if name == "date" {
            out.push_str(today);
        } else if let Some(d) = default {
            out.push_str(d);
        } else {
            if !missing.contains(&name.to_string()) {
                missing.push(name.to_string());
            }
            out.push_str(&rest[i..i + 2 + j + 2]);
        }
        rest = &rest[i + 2 + j + 2..];
    }
    out.push_str(rest);
    if missing.is_empty() {
        Ok(out)
    } else {
        Err(format!("template placeholders without a value in 'vars': {}", missing.join(", ")))
    }
}

pub fn today_label() -> String {
    chrono::Local::now().format("%-d %B %Y").to_string()
}

/// Splits a comma/semicolon/newline separated address string.
pub fn split_addrs(s: &str) -> Vec<String> {
    s.split([',', ';', '\n']).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect()
}

pub fn is_valid_email(s: &str) -> bool {
    let s = s.trim();
    if s.is_empty() || s.chars().any(|c| c.is_whitespace() || c == '<' || c == '>' || c == ',' || c == ';') {
        return false;
    }
    let Some((local, domain)) = s.split_once('@') else { return false };
    !local.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains("..")
}

/// A template filled into concrete mail arguments.
#[derive(Debug, Clone)]
pub struct FilledTemplate {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
    pub account: Option<String>,
}

pub fn fill_template_record(tpl: &MailTemplateRecord, vars: &Map<String, Value>) -> Result<FilledTemplate, String> {
    let today = today_label();
    let f = |s: &str| fill_vars(s, vars, &today);
    Ok(FilledTemplate {
        to: split_addrs(&f(&tpl.to_addrs)?),
        cc: split_addrs(&f(&tpl.cc_addrs)?),
        bcc: split_addrs(&f(&tpl.bcc_addrs)?),
        subject: f(&tpl.subject)?,
        body: f(&tpl.body_template)?,
        account: tpl.account.clone().filter(|a| !a.trim().is_empty()),
    })
}

// ---------------------------------------------------------------- templates CRUD

#[derive(Debug, Deserialize)]
pub struct UpsertMailTemplateReq {
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub to_addrs: String,
    #[serde(default)]
    pub cc_addrs: String,
    #[serde(default)]
    pub bcc_addrs: String,
    pub subject: String,
    pub body_template: String,
    /// Reorders the template; omitted keeps the current position (new templates go last).
    #[serde(default)]
    pub sort_order: Option<i64>,
}

fn validate_upsert(req: &UpsertMailTemplateReq) -> AppResult<()> {
    if req.name.trim().is_empty() {
        return Err(AppError::BadRequest("Template name cannot be empty".into()));
    }
    if req.subject.trim().is_empty() {
        return Err(AppError::BadRequest("Template subject cannot be empty".into()));
    }
    if req.body_template.trim().is_empty() {
        return Err(AppError::BadRequest("Template body cannot be empty".into()));
    }
    Ok(())
}

fn norm_account(a: &Option<String>) -> Option<String> {
    a.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub async fn list_templates(pool: &SqlitePool) -> AppResult<Vec<MailTemplateRecord>> {
    Ok(sqlx::query_as("SELECT * FROM mail_templates ORDER BY sort_order ASC, name ASC").fetch_all(pool).await?)
}

pub async fn get_template(pool: &SqlitePool, id: &str) -> AppResult<MailTemplateRecord> {
    sqlx::query_as("SELECT * FROM mail_templates WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Mail template '{id}' not found")))
}

pub async fn create_template(pool: &SqlitePool, req: UpsertMailTemplateReq) -> AppResult<MailTemplateRecord> {
    validate_upsert(&req)?;
    let id = format!("mtpl-{}", Uuid::new_v4());
    let now = Utc::now().to_rfc3339();
    let sort: i64 = match req.sort_order {
        Some(s) => s,
        None => sqlx::query_scalar::<_, Option<i64>>("SELECT MAX(sort_order) FROM mail_templates")
            .fetch_one(pool)
            .await?
            .map_or(100, |m| m + 10),
    };
    sqlx::query(
        "INSERT INTO mail_templates (id, name, category, account, to_addrs, cc_addrs, bcc_addrs, subject, body_template, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(norm_account(&req.account))
    .bind(req.to_addrs.trim())
    .bind(req.cc_addrs.trim())
    .bind(req.bcc_addrs.trim())
    .bind(req.subject.trim())
    .bind(&req.body_template)
    .bind(sort)
    .bind(&now)
    .execute(pool)
    .await?;
    get_template(pool, &id).await
}

pub async fn update_template(pool: &SqlitePool, id: &str, req: UpsertMailTemplateReq) -> AppResult<MailTemplateRecord> {
    validate_upsert(&req)?;
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        "UPDATE mail_templates SET name = ?, category = ?, account = ?, to_addrs = ?, cc_addrs = ?, bcc_addrs = ?, subject = ?, body_template = ?,
                sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?",
    )
    .bind(req.name.trim())
    .bind(req.category.trim())
    .bind(norm_account(&req.account))
    .bind(req.to_addrs.trim())
    .bind(req.cc_addrs.trim())
    .bind(req.bcc_addrs.trim())
    .bind(req.subject.trim())
    .bind(&req.body_template)
    .bind(req.sort_order)
    .bind(&now)
    .bind(id)
    .execute(pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Mail template not found".into()));
    }
    get_template(pool, id).await
}

pub async fn delete_template(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM mail_templates WHERE id = ?").bind(id).execute(pool).await?;
    Ok(())
}

// ---------------------------------------------------------------- accounts cache

struct AccountsCache {
    accounts: Value,
    fetched_at: String,
}

fn cache() -> &'static tokio::sync::RwLock<Option<AccountsCache>> {
    static C: OnceLock<tokio::sync::RwLock<Option<AccountsCache>>> = OnceLock::new();
    C.get_or_init(|| tokio::sync::RwLock::new(None))
}

/// The amail account list, cached in memory for the life of the daemon. `refresh` refetches.
pub async fn accounts(refresh: bool) -> AppResult<Value> {
    accounts_with(refresh, || async { super::amail::run(vec!["accounts".into()]).await }).await
}

pub async fn accounts_with<F, Fut>(refresh: bool, fetch: F) -> AppResult<Value>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    if !refresh {
        if let Some(c) = cache().read().await.as_ref() {
            return Ok(json!({ "accounts": c.accounts, "fetched_at": c.fetched_at }));
        }
    }
    let out = fetch().await.map_err(AppError::BadGateway)?;
    let accounts = out.get("accounts").cloned().unwrap_or_else(|| json!([]));
    let fetched_at = Utc::now().to_rfc3339();
    *cache().write().await = Some(AccountsCache { accounts: accounts.clone(), fetched_at: fetched_at.clone() });
    Ok(json!({ "accounts": accounts, "fetched_at": fetched_at }))
}

// ---------------------------------------------------------------- send

#[derive(Debug, Clone, Deserialize)]
pub struct SendMailReq {
    pub request_id: String,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    /// "send" or "draft".
    pub mode: String,
}

/// Validates an already-filled send. Runs before amail is touched.
pub fn validate_send(req: &SendMailReq) -> Result<(), String> {
    if req.request_id.trim().is_empty() {
        return Err("request_id is required".into());
    }
    if !matches!(req.mode.as_str(), "send" | "draft") {
        return Err("mode must be 'send' or 'draft'".into());
    }
    if req.to.iter().all(|a| a.trim().is_empty()) {
        return Err("To cannot be empty".into());
    }
    for (label, list) in [("To", &req.to), ("Cc", &req.cc), ("Bcc", &req.bcc)] {
        for a in list {
            if a.contains("{{") {
                return Err(format!("{label} still has an unfilled placeholder: {a}"));
            }
            if !is_valid_email(a) {
                return Err(format!("Invalid {label} address: {a}"));
            }
        }
    }
    if req.subject.trim().is_empty() {
        return Err("Subject cannot be empty".into());
    }
    let account = req.account.as_deref().unwrap_or("");
    for (label, text) in [("Subject", req.subject.as_str()), ("Body", req.body.as_str()), ("Account", account)] {
        if text.contains("{{") {
            return Err(format!("{label} still has an unfilled placeholder ({{{{...}}}})"));
        }
    }
    Ok(())
}

fn amail_args(req: &SendMailReq) -> Result<Vec<String>, String> {
    let mut a = json!({
        "action": if req.mode == "send" { "send" } else { "draft" },
        "to": req.to, "cc": req.cc, "bcc": req.bcc,
        "subject": req.subject, "body": req.body,
    });
    if let Some(acc) = req.account.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        a["account"] = json!(acc);
    }
    if req.mode == "send" {
        super::amail::send_args(&a)
    } else {
        super::amail::organise_args(&a)
    }
}

fn send_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Sends or drafts one email and logs the attempt. A repeated `request_id` that already succeeded
/// returns the earlier log row without touching Mail; one that failed is retried.
pub async fn send(pool: &SqlitePool, req: SendMailReq) -> AppResult<MailSendLogRecord> {
    send_with(pool, req, |args| async move { super::amail::run(args).await }).await
}

pub async fn send_with<F, Fut>(pool: &SqlitePool, req: SendMailReq, sender: F) -> AppResult<MailSendLogRecord>
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    validate_send(&req).map_err(AppError::BadRequest)?;
    // Serialises sends so two clicks with the same request_id cannot both reach Mail.
    let _guard = send_lock().lock().await;

    let prev: Option<MailSendLogRecord> = sqlx::query_as("SELECT * FROM mail_send_log WHERE request_id = ?")
        .bind(&req.request_id)
        .fetch_optional(pool)
        .await?;
    if let Some(p) = &prev {
        if p.status != "failed" {
            return Ok(p.clone());
        }
    }

    let outcome = match amail_args(&req) {
        Ok(args) => sender(args).await.map(|_| ()),
        Err(e) => Err(e),
    };
    let (status, error) = match &outcome {
        Ok(()) => (if req.mode == "send" { "sent" } else { "drafted" }, None),
        Err(e) => ("failed", Some(e.clone())),
    };
    let now = Utc::now().to_rfc3339();
    let (to, cc, bcc) = (req.to.join(", "), req.cc.join(", "), req.bcc.join(", "));
    let account = req.account.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let id = match prev {
        Some(p) => {
            sqlx::query(
                "UPDATE mail_send_log SET template_id = ?, account = ?, to_addrs = ?, cc_addrs = ?, bcc_addrs = ?, subject = ?, status = ?, error = ?, created_at = ? WHERE id = ?",
            )
            .bind(&req.template_id)
            .bind(&account)
            .bind(&to)
            .bind(&cc)
            .bind(&bcc)
            .bind(&req.subject)
            .bind(status)
            .bind(&error)
            .bind(&now)
            .bind(&p.id)
            .execute(pool)
            .await?;
            p.id
        }
        None => {
            let id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO mail_send_log (id, request_id, template_id, account, to_addrs, cc_addrs, bcc_addrs, subject, status, error, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(&req.request_id)
            .bind(&req.template_id)
            .bind(&account)
            .bind(&to)
            .bind(&cc)
            .bind(&bcc)
            .bind(&req.subject)
            .bind(status)
            .bind(&error)
            .bind(&now)
            .execute(pool)
            .await?;
            id
        }
    };
    if let Some(e) = error {
        return Err(AppError::BadGateway(e));
    }
    Ok(sqlx::query_as("SELECT * FROM mail_send_log WHERE id = ?").bind(id).fetch_one(pool).await?)
}

pub async fn list_sends(pool: &SqlitePool, limit: i64) -> AppResult<Vec<MailSendLogRecord>> {
    Ok(sqlx::query_as("SELECT * FROM mail_send_log ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .bind(limit.clamp(1, 200))
        .fetch_all(pool)
        .await?)
}

/// Distinct variable names in a template (not `date`), in order of first appearance.
#[cfg(test)]
pub fn extract_var_names(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("{{") {
        let Some(j) = rest[i + 2..].find("}}") else { break };
        let inner = &rest[i + 2..i + 2 + j];
        let name = inner.split_once('|').map_or(inner, |(n, _)| n).trim().to_string();
        if name != "date" && seen.insert(name.clone()) {
            out.push(name);
        }
        rest = &rest[i + 2 + j + 2..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn vars(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn fill_applies_values_defaults_and_date() {
        let t = "Hi {{name}}, re {{topic|the launch}} on {{date}}";
        assert_eq!(fill_vars(t, &vars(json!({"name": "Ann"})), "1 May 2026").unwrap(), "Hi Ann, re the launch on 1 May 2026");
        assert_eq!(fill_vars(t, &vars(json!({"name": "Ann", "topic": "pricing"})), "x").unwrap(), "Hi Ann, re pricing on x");
        // Blank value falls back to the default.
        assert_eq!(fill_vars("{{a|d}}", &vars(json!({"a": "  "})), "x").unwrap(), "d");
        let e = fill_vars("{{a}} {{b}} {{a}}", &vars(json!({})), "x").unwrap_err();
        assert!(e.ends_with("a, b"), "{e}");
    }

    #[test]
    fn email_validation() {
        for ok in ["a@b.co", "first.last+tag@sub.example.com"] {
            assert!(is_valid_email(ok), "{ok}");
        }
        for bad in ["", "a", "a@b", "@b.co", "a@@b.co", "a b@c.co", "a@b..co", "A <a@b.co>", "a@.co"] {
            assert!(!is_valid_email(bad), "{bad}");
        }
        assert_eq!(split_addrs("a@b.co, c@d.co;e@f.co"), ["a@b.co", "c@d.co", "e@f.co"]);
    }

    #[test]
    fn extract_names() {
        assert_eq!(extract_var_names("{{a}} {{b|x}} {{date}} {{a|y}}"), ["a", "b"]);
    }

    fn req(mode: &str) -> SendMailReq {
        SendMailReq {
            request_id: "r1".into(),
            template_id: None,
            account: Some("Google".into()),
            to: vec!["a@b.co".into()],
            cc: vec![],
            bcc: vec![],
            subject: "Hi".into(),
            body: "yo".into(),
            mode: mode.into(),
        }
    }

    #[test]
    fn validation_rules() {
        assert!(validate_send(&req("send")).is_ok());
        let mut r = req("send");
        r.to = vec![];
        assert!(validate_send(&r).unwrap_err().contains("To"));
        let mut r = req("send");
        r.cc = vec!["nope".into()];
        assert!(validate_send(&r).unwrap_err().contains("Cc"));
        let mut r = req("send");
        r.body = "hello {{name}}".into();
        assert!(validate_send(&r).unwrap_err().contains("placeholder"));
        let mut r = req("send");
        r.subject = " ".into();
        assert!(validate_send(&r).is_err());
        assert!(validate_send(&req("nope")).is_err());
    }

    #[tokio::test]
    async fn send_is_idempotent_validated_first_and_logs_failures() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("m.db")).await.unwrap();
        let calls = AtomicUsize::new(0);

        // Invalid: amail never called, nothing logged.
        let mut bad = req("send");
        bad.to = vec![];
        let e = send_with(&pool, bad, |_| async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!({}))
        })
        .await
        .unwrap_err();
        assert!(matches!(e, AppError::BadRequest(_)));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert!(list_sends(&pool, 50).await.unwrap().is_empty());

        // Failure is logged with its error, then retried under the same request_id.
        let e = send_with(&pool, req("send"), |_| async { Err("amail: boom (exit 5)".to_string()) }).await.unwrap_err();
        assert!(matches!(e, AppError::BadGateway(m) if m.contains("boom")));
        let rows = list_sends(&pool, 50).await.unwrap();
        assert_eq!((rows.len(), rows[0].status.as_str(), rows[0].error.as_deref()), (1, "failed", Some("amail: boom (exit 5)")));

        let c = &calls;
        let ok = send_with(&pool, req("send"), |args| async move {
            assert_eq!(args[0], "send");
            assert!(args.contains(&"--yes".to_string()));
            c.fetch_add(1, Ordering::SeqCst);
            Ok(json!({}))
        })
        .await
        .unwrap();
        assert_eq!(ok.status, "sent");
        assert_eq!(list_sends(&pool, 50).await.unwrap().len(), 1);

        // Duplicate after success: earlier result, no second send.
        let dup = send_with(&pool, req("send"), |_| async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!({}))
        })
        .await
        .unwrap();
        assert_eq!(dup.id, ok.id);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Draft mode uses the organise path (no --yes).
        let mut d = req("draft");
        d.request_id = "r2".into();
        let dr = send_with(&pool, d, |args| async move {
            assert_eq!(args[0], "draft");
            assert!(!args.contains(&"--yes".to_string()));
            Ok(json!({}))
        })
        .await
        .unwrap();
        assert_eq!(dr.status, "drafted");
    }

    #[tokio::test]
    async fn template_crud_validates_and_fills() {
        let tmp = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        let mk = |name: &str, subject: &str| UpsertMailTemplateReq {
            name: name.into(),
            category: "client".into(),
            account: Some("Google".into()),
            to_addrs: "{{email}}".into(),
            cc_addrs: String::new(),
            bcc_addrs: String::new(),
            subject: subject.into(),
            body_template: "Hello {{client_name|there}}, {{date}}".into(),
            sort_order: None,
        };
        assert!(matches!(create_template(&pool, mk("", "S")).await, Err(AppError::BadRequest(_))));
        assert!(matches!(create_template(&pool, mk("N", " ")).await, Err(AppError::BadRequest(_))));
        let a = create_template(&pool, mk("A", "Re {{topic}}")).await.unwrap();
        let b = create_template(&pool, mk("B", "S")).await.unwrap();
        assert!(b.sort_order > a.sort_order);
        let mut up = mk("A2", "S2");
        up.sort_order = Some(500);
        let a = update_template(&pool, &a.id, up).await.unwrap();
        assert_eq!((a.name.as_str(), a.sort_order), ("A2", 500));
        assert_eq!(list_templates(&pool).await.unwrap()[0].id, b.id);
        let f = fill_template_record(&a, &vars(json!({"email": "x@y.co"}))).unwrap();
        assert_eq!((f.to, f.subject.as_str(), f.account.as_deref()), (vec!["x@y.co".to_string()], "S2", Some("Google")));
        assert!(f.body.starts_with("Hello there, "));
        assert!(fill_template_record(&a, &vars(json!({}))).unwrap_err().contains("email"));
        delete_template(&pool, &a.id).await.unwrap();
        assert!(matches!(get_template(&pool, &a.id).await, Err(AppError::NotFound(_))));
    }

    #[tokio::test]
    async fn accounts_are_cached_until_refresh() {
        let n = std::sync::atomic::AtomicUsize::new(0);
        let fetch = || async {
            n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(json!({"accounts": [{"name": "Google"}]}))
        };
        accounts_with(true, fetch).await.unwrap();
        let again = accounts_with(false, || async { Err::<Value, String>("must hit cache".into()) }).await.unwrap();
        assert_eq!(again["accounts"][0]["name"], "Google");
        assert!(again["fetched_at"].is_string());
        accounts_with(true, fetch).await.unwrap();
        assert_eq!(n.load(std::sync::atomic::Ordering::SeqCst), 2);
    }
}
