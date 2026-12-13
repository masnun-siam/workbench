//! Run `make <target>` for the Workbench repo or a registered project from the web UI.
//!
//! Jobs run fully detached (own session, output to a file) and record their exit code on
//! disk, so a job survives the daemon that started it: `make restart` kills this very
//! server and starts a new one, and the new one still reports the job's log and result.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
};

use anyhow::{bail, Context};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

/// Source id for the Workbench repo itself (the others are project ids).
pub const WORKBENCH_SOURCE: &str = "workbench";

const LOG_TAIL_BYTES: u64 = 256 * 1024;
const MAX_JOBS_KEPT: usize = 50;

#[derive(Debug, Clone, Serialize)]
pub struct MakeTarget {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobMeta {
    pub id: String,
    pub source: String,
    pub source_name: String,
    pub dir: String,
    pub target: String,
    pub pid: i32,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct JobView {
    #[serde(flatten)]
    pub meta: JobMeta,
    /// running | succeeded | failed | cancelled | lost
    pub status: String,
    pub exit_code: Option<i32>,
    pub finished_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_truncated: Option<bool>,
}

/// The Workbench repo root: `--static-dir` is `<repo>/web/dist`.
pub fn workbench_dir(static_dir: Option<&Path>) -> Option<PathBuf> {
    let dist = std::fs::canonicalize(static_dir?).ok()?;
    let root = dist.parent()?.parent()?;
    root.join("Makefile").is_file().then(|| root.to_path_buf())
}

pub fn makefile_in(dir: &Path) -> Option<PathBuf> {
    ["GNUmakefile", "makefile", "Makefile"]
        .iter()
        .map(|n| dir.join(n))
        .find(|p| p.is_file())
}

/// Targets a person would run: explicit rules, no special/pattern/variable targets.
/// Descriptions come from a trailing `## text` comment or from a `help` target's
/// `@echo "  name   text"` lines.
pub fn parse_targets(src: &str) -> Vec<MakeTarget> {
    // Literal variable values (`PORT ?= 4173`) so descriptions read "PORT=4173", not "$(PORT)".
    let mut vars: HashMap<String, String> = HashMap::new();
    for line in src.lines() {
        if line.starts_with('\t') {
            continue;
        }
        for op in ["?=", ":=", "="] {
            if let Some((k, v)) = line.split_once(op) {
                let k = k.trim();
                if !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    let v = v.trim();
                    if !v.contains('$') {
                        vars.entry(k.to_string()).or_insert_with(|| v.to_string());
                    }
                }
                break;
            }
        }
    }
    let expand = |d: String| -> String {
        let mut out = d;
        for (k, v) in &vars {
            out = out.replace(&format!("$({k})"), v).replace(&format!("${{{k}}}"), v);
        }
        out
    };

    let mut help: HashMap<String, String> = HashMap::new();
    for line in src.lines() {
        let t = line.trim();
        let Some(rest) = t.strip_prefix("@echo") else { continue };
        let inner = rest.trim().trim_matches(|c| c == '"' || c == '\'').trim();
        let mut parts = inner.splitn(2, char::is_whitespace);
        if let (Some(name), Some(desc)) = (parts.next(), parts.next()) {
            let desc = desc.trim();
            if !desc.is_empty() {
                help.entry(name.to_string()).or_insert_with(|| desc.to_string());
            }
        }
    }

    let mut out: Vec<MakeTarget> = Vec::new();
    for line in src.lines() {
        if line.starts_with('\t') || line.starts_with(' ') || line.starts_with('#') {
            continue;
        }
        let (code, comment) = match line.split_once("##") {
            Some((c, d)) => (c, Some(d.trim().to_string()).filter(|d| !d.is_empty())),
            None => (line, None),
        };
        let Some(idx) = code.find(':') else { continue };
        // `VAR := x`, `VAR ::= x` are assignments, not rules.
        if code[idx + 1..].starts_with('=') || code[idx + 1..].starts_with(":=") {
            continue;
        }
        let lhs = &code[..idx];
        if lhs.contains('=') {
            continue;
        }
        for name in lhs.split_whitespace() {
            if name.starts_with('.') || name.contains('%') || name.contains('$') || !is_valid_target(name) {
                continue;
            }
            if out.iter().any(|t| t.name == name) {
                continue;
            }
            let description = comment.clone().or_else(|| help.get(name).cloned()).map(&expand);
            out.push(MakeTarget { name: name.to_string(), description });
        }
    }
    out
}

pub fn is_valid_target(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/'))
}

pub fn read_targets(dir: &Path) -> anyhow::Result<Vec<MakeTarget>> {
    let Some(mf) = makefile_in(dir) else { return Ok(Vec::new()) };
    let src = std::fs::read_to_string(&mf).with_context(|| format!("read {}", mf.display()))?;
    Ok(parse_targets(&src))
}

pub fn jobs_dir(state_dir: &Path) -> PathBuf {
    state_dir.join("make-jobs")
}

/// The daemon's state dir: the parent of the database (`~/.workbench` by default).
pub fn state_dir_for(db_path: &Path) -> PathBuf {
    db_path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."))
}

/// What a token is replaced with (FR-18): `••••••` + its last 4 characters,
/// or `••••••` alone for a token shorter than 16 characters.
fn token_mask(token: &str) -> String {
    let n = token.chars().count();
    if n < 16 {
        return "••••••".to_string();
    }
    let last4: String = token.chars().skip(n - 4).collect();
    format!("••••••{last4}")
}

/// `encodeURIComponent`-style percent-encoding (space as `%20`).
fn uri_component_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The forms a token can appear in: raw and URL-encoded (form and component
/// style), longest first so a longer form is never half-replaced by a shorter one.
fn token_variants(token: &str) -> Vec<String> {
    let mut v = vec![
        token.to_string(),
        url::form_urlencoded::byte_serialize(token.as_bytes()).collect::<String>(),
        uri_component_encode(token),
    ];
    v.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    v.dedup();
    v
}

/// Replaces every occurrence of `token` (raw or URL-encoded) in `bytes`.
/// Bytes that are not part of a match are copied unchanged. Empty token: no-op.
pub fn mask_token_bytes(bytes: &[u8], token: &str) -> Vec<u8> {
    if token.is_empty() {
        return bytes.to_vec();
    }
    let variants = token_variants(token);
    let mask = token_mask(token);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    'outer: while i < bytes.len() {
        for v in &variants {
            if bytes[i..].starts_with(v.as_bytes()) {
                out.extend_from_slice(mask.as_bytes());
                i += v.len();
                continue 'outer;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

/// Text form of [`mask_token_bytes`].
pub fn mask_token(text: &str, token: &str) -> String {
    if token.is_empty() {
        return text.to_string();
    }
    String::from_utf8(mask_token_bytes(text.as_bytes(), token)).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

/// Rewrites a finished job's `output.log` without the token: a masked copy is
/// written next to it (mode 0600) and renamed over the original, so the log is
/// never half-written. Does nothing when the log has no token (idempotent).
pub fn scrub_log(job_dir: &Path, token: &str) -> anyhow::Result<()> {
    use std::io::Write;
    if token.is_empty() {
        return Ok(());
    }
    let log = job_dir.join("output.log");
    let raw = match std::fs::read(&log) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let masked = mask_token_bytes(&raw, token);
    if masked == raw {
        return Ok(());
    }
    let tmp = job_dir.join("output.log.tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let res = (|| -> anyhow::Result<()> {
        let mut f = opts.open(&tmp)?;
        f.write_all(&masked)?;
        f.sync_all()?;
        std::fs::rename(&tmp, &log)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

/// One-time startup sweep: scrubs the logs of finished jobs left from before
/// masking existed. Jobs without an exit code (running or lost) are skipped.
pub fn sweep_logs(state_dir: &Path, token: &str) {
    if token.is_empty() {
        return;
    }
    let dir = jobs_dir(state_dir);
    let Ok(rd) = std::fs::read_dir(&dir) else { return };
    let mut ids: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    ids.sort_unstable_by(|a, b| b.cmp(a));
    for id in ids.into_iter().take(MAX_JOBS_KEPT) {
        let job_dir = dir.join(&id);
        if !job_dir.join("exit_code").is_file() {
            continue;
        }
        if let Err(e) = scrub_log(&job_dir, token) {
            tracing::warn!("make job {id}: could not scrub the token from its log: {e:#}");
        }
    }
}

/// Start `make -C <dir> <target>` detached. `target` must be one of the Makefile's targets.
pub async fn start_job(
    state_dir: &Path,
    source: &str,
    source_name: &str,
    dir: &Path,
    target: &str,
) -> anyhow::Result<JobMeta> {
    if !is_valid_target(target) {
        bail!("invalid target name");
    }
    let id = format!(
        "{}-{}",
        chrono::Utc::now().format("%Y%m%d%H%M%S"),
        &uuid::Uuid::new_v4().simple().to_string()[..6]
    );
    let job_dir = jobs_dir(state_dir).join(&id);
    std::fs::create_dir_all(&job_dir)?;
    let log = job_dir.join("output.log");
    let exit_file = job_dir.join("exit_code");

    // Paths and target are positional args, never spliced into the script.
    let script = r#"printf '$ make %s  (%s)\n\n' "$2" "$1"; make -C "$1" "$2" </dev/null; echo $? > "$3""#;
    let log_file = std::fs::File::create(&log)?;
    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c")
        .arg(script)
        .arg("sh")
        .arg(dir)
        .arg(target)
        .arg(&exit_file)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file.try_clone()?))
        .stderr(Stdio::from(log_file))
        .env("TERM", "dumb");
    // Own session: the job outlives this daemon (e.g. `make restart`) and can be
    // cancelled as a whole process group.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().context("failed to start make")?;
    let pid = child.id().map(|p| p as i32).unwrap_or(0);
    // Reap it if it finishes while we are still alive.
    tokio::spawn(async move {
        let _ = child.wait().await;
    });

    let meta = JobMeta {
        id,
        source: source.to_string(),
        source_name: source_name.to_string(),
        dir: dir.display().to_string(),
        target: target.to_string(),
        pid,
        started_at: chrono::Utc::now().to_rfc3339(),
    };
    std::fs::write(job_dir.join("meta.json"), serde_json::to_vec_pretty(&meta)?)?;
    prune_jobs(state_dir);
    Ok(meta)
}

fn pid_alive(pid: i32) -> bool {
    pid > 0 && unsafe { libc::kill(pid, 0) } == 0
}

/// Loads a job. With `token`, the returned output never contains it, and a
/// finished job's log is rewritten without it (failures are logged, never fatal).
pub fn load_job(
    state_dir: &Path,
    id: &str,
    with_output: bool,
    token: Option<&str>,
) -> anyhow::Result<Option<JobView>> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Ok(None);
    }
    let job_dir = jobs_dir(state_dir).join(id);
    let Ok(raw) = std::fs::read(job_dir.join("meta.json")) else { return Ok(None) };
    let meta: JobMeta = serde_json::from_slice(&raw)?;

    let exit_path = job_dir.join("exit_code");
    let exit_code = std::fs::read_to_string(&exit_path)
        .ok()
        .and_then(|s| s.trim().parse::<i32>().ok());
    let finished_at = exit_code.and_then(|_| {
        std::fs::metadata(&exit_path)
            .and_then(|m| m.modified())
            .ok()
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
    });
    let status = match exit_code {
        Some(0) => "succeeded",
        Some(130) | Some(143) => "cancelled",
        Some(_) => "failed",
        None if pid_alive(meta.pid) => "running",
        None => "lost",
    }
    .to_string();

    let token = token.filter(|t| !t.is_empty());
    let (output, output_truncated) = if with_output {
        if let (Some(t), Some(_)) = (token, exit_code) {
            if let Err(e) = scrub_log(&job_dir, t) {
                tracing::warn!("make job {id}: could not scrub the token from its log: {e:#}");
            }
        }
        let (mut text, truncated) = read_tail(&job_dir.join("output.log"))?;
        if let Some(t) = token {
            if truncated {
                // The tail may start inside a token; a token has no newline, so
                // dropping the first partial line drops any fragment of it.
                text = match text.find('\n') {
                    Some(nl) => text[nl + 1..].to_string(),
                    None => String::new(),
                };
            }
            text = mask_token(&text, t);
        }
        (Some(text), Some(truncated))
    } else {
        (None, None)
    };

    Ok(Some(JobView { meta, status, exit_code, finished_at, output, output_truncated }))
}

fn read_tail(path: &Path) -> anyhow::Result<(String, bool)> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return Ok((String::new(), false)) };
    let len = f.metadata()?.len();
    let start = len.saturating_sub(LOG_TAIL_BYTES);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf)?;
    Ok((String::from_utf8_lossy(&buf).into_owned(), start > 0))
}

pub fn list_jobs(state_dir: &Path, limit: usize) -> Vec<JobView> {
    let mut ids: Vec<String> = std::fs::read_dir(jobs_dir(state_dir))
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().is_dir())
                .filter_map(|e| e.file_name().into_string().ok())
                .collect()
        })
        .unwrap_or_default();
    ids.sort_unstable_by(|a, b| b.cmp(a));
    ids.into_iter()
        .take(limit)
        .filter_map(|id| load_job(state_dir, &id, false, None).ok().flatten())
        .collect()
}

pub fn cancel_job(state_dir: &Path, id: &str) -> anyhow::Result<bool> {
    let Some(job) = load_job(state_dir, id, false, None)? else { bail!("job not found") };
    if job.status != "running" {
        return Ok(false);
    }
    // The job leads its own process group (setsid): signal all of make's children too.
    unsafe {
        libc::kill(-job.meta.pid, libc::SIGTERM);
    }
    std::fs::write(jobs_dir(state_dir).join(id).join("exit_code"), "130\n")?;
    Ok(true)
}

fn prune_jobs(state_dir: &Path) {
    let dir = jobs_dir(state_dir);
    let Ok(rd) = std::fs::read_dir(&dir) else { return };
    let mut ids: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    if ids.len() <= MAX_JOBS_KEPT {
        return;
    }
    ids.sort_unstable();
    for id in &ids[..ids.len() - MAX_JOBS_KEPT] {
        let _ = std::fs::remove_dir_all(dir.join(id));
    }
}

#[cfg(test)]
mod mask_tests {
    use super::*;

    const TOK: &str = "wb_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd";

    #[test]
    fn masks_raw_and_encoded_forms() {
        assert_eq!(mask_token(&format!("url ?token={TOK} x"), TOK), "url ?token=••••••abcd x");
        let special = "wb_tok+a/b=1%2 xyz0123";
        let form: String = url::form_urlencoded::byte_serialize(special.as_bytes()).collect();
        let comp = uri_component_encode(special);
        assert_ne!(form, comp);
        let out = mask_token(&format!("{special}|{form}|{comp}"), special);
        assert_eq!(out, "••••••0123|••••••0123|••••••0123");
        assert!(!out.contains("wb_tok"));
    }

    #[test]
    fn short_token_masked_without_suffix() {
        assert_eq!(mask_token("a wb_explicit_tok b", "wb_explicit_tok"), "a •••••• b");
    }

    #[test]
    fn repeated_adjacent_and_empty_cases() {
        assert_eq!(mask_token(&format!("{TOK}{TOK}\n{TOK}"), TOK), "••••••abcd••••••abcd\n••••••abcd");
        assert_eq!(mask_token("nothing here", TOK), "nothing here");
        assert_eq!(mask_token(TOK, ""), TOK);
        assert_eq!(mask_token("", TOK), "");
    }

    #[test]
    fn non_utf8_bytes_are_kept() {
        let mut raw = vec![0xff, 0xfe, b' '];
        raw.extend_from_slice(TOK.as_bytes());
        raw.push(0x80);
        let out = mask_token_bytes(&raw, TOK);
        let mut want = vec![0xff, 0xfe, b' '];
        want.extend_from_slice("••••••abcd".as_bytes());
        want.push(0x80);
        assert_eq!(out, want);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rules_and_help_descriptions() {
        let src = "HOST ?= 0.0.0.0\nSTATE := x\n.PHONY: up down\n\nhelp:\n\t@echo \"  up        Start daemon on $(HOST)\"\n\t@echo \"  down      Stop daemon\"\n\nup:\n\t@echo hi\n\ndown: up\n\nlint: ## Run linters\n%.o: %.c\n$(OUT): x\n";
        let t = parse_targets(src);
        let names: Vec<_> = t.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["help", "up", "down", "lint"]);
        assert_eq!(t[1].description.as_deref(), Some("Start daemon on 0.0.0.0"));
        assert_eq!(t[3].description.as_deref(), Some("Run linters"));
    }

    #[test]
    fn rejects_flag_like_targets() {
        assert!(!is_valid_target("-f"));
        assert!(!is_valid_target("a;b"));
        assert!(is_valid_target("build/web"));
    }
}

// ---------- jev failure diagnosis ----------

/// Kinds of failure jev picks between. `other` is the escape option.
pub const DIAGNOSIS_KINDS: [(&str, &str); 6] = [
    ("flaky_or_timeout", "a timeout, a flaky or intermittent test, a transient network blip: re-running may pass"),
    ("test_failure", "a test assertion failed; the code under test is wrong or the test is outdated"),
    ("compile_or_type_error", "the compiler or type checker rejected the code"),
    ("lint_or_format", "a linter or formatter check failed"),
    ("env_or_dependency", "a missing tool, a port already in use, no network, or a missing environment variable"),
    ("other", "none of the above or unclear"),
];

/// Below this confidence the diagnosis is dropped (treated as no opinion).
pub const DIAGNOSIS_MIN_CONFIDENCE: f64 = 0.5;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Diagnosis {
    pub kind: String,
    pub confidence: f64,
    /// rerun | fix | check_environment
    pub action: &'static str,
    pub suggestion: &'static str,
}

/// Maps a diagnosis kind to the suggested action and sentence.
pub fn suggestion_for(kind: &str) -> (&'static str, &'static str) {
    match kind {
        "flaky_or_timeout" => ("rerun", "Looks flaky or timed out: run it again."),
        "test_failure" => ("fix", "A test fails: start a fix run with the agent."),
        "compile_or_type_error" => ("fix", "The code does not compile or type-check: start a fix run with the agent."),
        "lint_or_format" => ("fix", "A lint or format check failed: start a fix run with the agent."),
        "env_or_dependency" => ("check_environment", "Looks like the environment: check for a missing tool, a port in use, network or a missing env var."),
        _ => ("check_environment", "Cause unclear: read the log and check the environment."),
    }
}

pub fn diagnosis_from(kind: &str, confidence: f64) -> Option<Diagnosis> {
    if confidence < DIAGNOSIS_MIN_CONFIDENCE || !DIAGNOSIS_KINDS.iter().any(|(k, _)| *k == kind) {
        return None;
    }
    let (action, suggestion) = suggestion_for(kind);
    Some(Diagnosis { kind: kind.to_string(), confidence, action, suggestion })
}

pub fn diagnosis_question() -> serde_json::Value {
    crate::services::jev::choice(
        "Why did this make job fail? Judge from the end of its log.",
        &DIAGNOSIS_KINDS.iter().map(|(k, d)| (*k, Some(*d))).collect::<Vec<_>>(),
    )
}

/// Classifies a failed job's log tail. `None` when jev is off, fails or is unsure.
pub async fn diagnose(pool: &sqlx::SqlitePool, target: &str, log: &str) -> Option<Diagnosis> {
    let state = serde_json::json!(format!("make {target} failed. Log tail:\n{log}"));
    let ans = crate::services::jev::eval(
        pool,
        "make.diagnosis",
        state,
        serde_json::json!({ "kind": diagnosis_question() }),
        3600,
    )
    .await
    .ok()?;
    let (kind, conf) = ans.choice("kind")?;
    diagnosis_from(&kind, conf)
}

#[cfg(test)]
mod diagnosis_tests {
    use super::*;

    #[test]
    fn maps_kinds_to_actions() {
        assert_eq!(suggestion_for("flaky_or_timeout").0, "rerun");
        assert_eq!(suggestion_for("test_failure").0, "fix");
        assert_eq!(suggestion_for("lint_or_format").0, "fix");
        assert_eq!(suggestion_for("env_or_dependency").0, "check_environment");
        assert_eq!(suggestion_for("other").0, "check_environment");
    }

    #[test]
    fn drops_unsure_or_unknown() {
        assert!(diagnosis_from("test_failure", 0.4).is_none());
        assert!(diagnosis_from("bogus", 0.9).is_none());
        assert_eq!(diagnosis_from("compile_or_type_error", 0.8).unwrap().action, "fix");
    }
}
