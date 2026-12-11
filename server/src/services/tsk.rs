use serde::Deserialize;
use serde_json::Value;
use tokio::process::Command;

pub async fn list_tasks_filtered(
    scope: &str,
    project: Option<&str>,
    thread: Option<&str>,
) -> anyhow::Result<Vec<Value>> {
    let mut args = vec!["list".to_string()];
    // Status filter. "all" means no status filter (all live tasks).
    match scope {
        "done" => args.push("--done".to_string()),
        "ready" => args.push("--ready".to_string()),
        "open" => args.push("--open".to_string()),
        _ => {}
    }
    // Scope: `--all` is tsk's "every project and the desk" scope and conflicts
    // with `-p`/`--desk`, so only send it when no project is selected.
    match project.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some("desk") => args.push("--desk".to_string()),
        Some(proj) => {
            args.push("-p".to_string());
            args.push(proj.to_string());
        }
        None => args.push("--all".to_string()),
    }
    if let Some(t) = thread.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        args.push(format!("--thread={t}"));
    }
    args.push("--json".to_string());

    let out = Command::new("tsk").args(&args).output().await?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("tsk list failed: {}", err.trim());
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Vec<Value> = parse_tsk_json_array(&stdout)?;
    Ok(parsed)
}

pub async fn add_task(
    title: &str,
    notes: Option<&str>,
    project: Option<&str>,
    desk: bool,
    thread: Option<&str>,
) -> anyhow::Result<Value> {
    // Use --flag=<value> form per tsk-cli rule 7 so leading `-` never fails parsing.
    let mut args = vec![
        "add".to_string(),
        format!("--title={}", title.trim()),
        "--json".to_string(),
    ];
    if let Some(n) = notes.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        args.push(format!("--notes={n}"));
    }
    if desk {
        args.push("--desk".to_string());
    } else if let Some(p) = project.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        args.push("-p".to_string());
        args.push(p.to_string());
    }
    if let Some(t) = thread.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        args.push(format!("--thread={t}"));
    }

    let out = Command::new("tsk").args(&args).output().await?;
    if !out.status.success() {
        let msg = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        anyhow::bail!("tsk add failed: {}", msg.trim());
    }
    let val = serde_json::from_slice::<Value>(&out.stdout)
        .unwrap_or_else(|_| serde_json::json!({ "ok": true, "output": String::from_utf8_lossy(&out.stdout).to_string() }));
    Ok(val)
}

pub async fn manage_step(id: &str, action: &str, value: &str) -> anyhow::Result<Value> {
    let args = match action {
        "toggle" => vec![
            "steps".to_string(),
            id.to_string(),
            "toggle".to_string(),
            value.to_string(),
        ],
        _ => vec![
            "steps".to_string(),
            id.to_string(),
            "add".to_string(),
            "--".to_string(),
            value.to_string(),
        ],
    };

    let out = Command::new("tsk").args(&args).output().await?;
    if !out.status.success() {
        let msg = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        anyhow::bail!("tsk steps failed: {}", msg.trim());
    }
    Ok(serde_json::json!({
        "ok": true,
        "output": String::from_utf8_lossy(&out.stdout).trim(),
    }))
}


/// Runs `tsk` with argv and returns stdout; a refusal (exit 1) carries tsk's own message.
async fn run_tsk(args: &[String]) -> anyhow::Result<String> {
    let out = Command::new("tsk").args(args).output().await?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() {
        let msg = format!("{} {}", String::from_utf8_lossy(&out.stderr).trim(), stdout);
        anyhow::bail!("{}", msg.trim());
    }
    Ok(stdout)
}

/// One task in full: notes, steps, block / review rounds, dispatch and activity.
pub async fn get_task(id: &str) -> anyhow::Result<Value> {
    let stdout = run_tsk(&["list".into(), id.into(), "--json".into()]).await?;
    parse_tsk_json_array(&stdout)?
        .into_iter()
        .next()
        .ok_or_else(|| anyhow::anyhow!("unknown-task: {id}"))
}

#[derive(Debug, Default, Deserialize)]
pub struct StatusOpts {
    pub why: Option<String>,
    pub needs: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    pub on: Option<String>,
    pub done: Option<String>,
    #[serde(default)]
    pub checks: Vec<String>,
    pub next: Option<String>,
    /// started: launch the assignee's agent (default false: --no-dispatch).
    #[serde(default)]
    pub dispatch: bool,
    #[serde(default)]
    pub force: bool,
    /// done: clean a live dispatch.
    #[serde(default)]
    pub clean: bool,
}

fn push_opt(args: &mut Vec<String>, flag: &str, v: &Option<String>) {
    if let Some(v) = v.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--{flag}={v}"));
    }
}

pub fn status_args(id: &str, status: &str, o: &StatusOpts) -> anyhow::Result<Vec<String>> {
    let status = if status == "start" { "started" } else { status };
    if !matches!(status, "open" | "ready" | "started" | "blocked" | "review" | "done") {
        anyhow::bail!("invalid status '{status}'");
    }
    let mut args = vec!["status".to_string(), id.to_string(), status.to_string()];
    match status {
        "started" => {
            if !o.dispatch {
                args.push("--no-dispatch".into());
            }
            if o.force {
                args.push("--force".into());
            }
        }
        "done" => {
            if o.clean {
                args.push("--clean".into());
            }
        }
        "blocked" => {
            push_opt(&mut args, "why", &o.why);
            push_opt(&mut args, "needs", &o.needs);
            for opt in o.options.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                args.push(format!("--option={opt}"));
            }
            push_opt(&mut args, "on", &o.on);
        }
        "review" => {
            push_opt(&mut args, "done", &o.done);
            for c in o.checks.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                args.push(format!("--check={c}"));
            }
            push_opt(&mut args, "next", &o.next);
            push_opt(&mut args, "on", &o.on);
        }
        _ => {}
    }
    Ok(args)
}

pub async fn set_status(id: &str, status: &str, o: &StatusOpts) -> anyhow::Result<String> {
    run_tsk(&status_args(id, status, o)?).await
}

pub fn reply_args(id: &str, text: &str, send: bool) -> Vec<String> {
    let mut args = vec!["reply".to_string(), id.to_string()];
    if send {
        args.push("--send".into());
    }
    args.push("--".into());
    args.push(text.trim().to_string());
    args
}

/// Not safe to repeat: each call adds one reply.
pub async fn reply(id: &str, text: &str, send: bool) -> anyhow::Result<String> {
    run_tsk(&reply_args(id, text, send)).await
}

pub async fn set_check(id: &str, n: u32, state: &str) -> anyhow::Result<String> {
    if !matches!(state, "open" | "passed" | "failed") {
        anyhow::bail!("invalid check state '{state}'");
    }
    run_tsk(&["checks".into(), id.into(), "set".into(), n.to_string(), state.into()]).await
}

/// Not safe to repeat: launches the assignee's agent in a new worktree.
pub async fn dispatch(id: &str, again: bool, base: Option<&str>) -> anyhow::Result<String> {
    let mut args = vec!["dispatch".to_string(), id.to_string()];
    if again {
        args.push("--again".into());
    }
    if let Some(b) = base.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--base={b}"));
    }
    run_tsk(&args).await
}

#[derive(Debug, Default, Deserialize)]
pub struct EditOpts {
    pub title: Option<String>,
    pub notes: Option<String>,
    pub assignee: Option<String>,
    #[serde(default)]
    pub unassign: bool,
    pub thread: Option<String>,
    pub due: Option<String>,
    #[serde(default)]
    pub clear_due: bool,
    pub on: Option<String>,
}

pub fn edit_args(id: &str, o: &EditOpts) -> Vec<String> {
    let mut args = vec!["edit".to_string(), id.to_string()];
    push_opt(&mut args, "title", &o.title);
    if let Some(n) = &o.notes {
        args.push(format!("--notes={n}"));
    }
    if o.unassign {
        args.push("--unassign".into());
    } else {
        push_opt(&mut args, "assignee", &o.assignee);
    }
    push_opt(&mut args, "thread", &o.thread);
    if o.clear_due {
        args.push("--clear-due".into());
    } else {
        push_opt(&mut args, "due", &o.due);
    }
    push_opt(&mut args, "on", &o.on);
    args
}

pub async fn edit(id: &str, o: &EditOpts) -> anyhow::Result<String> {
    run_tsk(&edit_args(id, o)).await
}

pub fn parse_tsk_json_array(stdout: &str) -> anyhow::Result<Vec<Value>> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(start) = trimmed.find('[') {
        if let Ok(arr) = serde_json::from_str::<Vec<Value>>(&trimmed[start..]) {
            return Ok(arr);
        }
    }
    anyhow::bail!(
        "Unexpected tsk output (expected JSON array): {}",
        trimmed.chars().take(200).collect::<String>()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_empty_and_populated_tsk_json() {
        assert_eq!(parse_tsk_json_array("[]\n").unwrap().len(), 0);
        assert_eq!(parse_tsk_json_array("   \n").unwrap().len(), 0);
        let sample = r#"[{"id":"T1","title":"Test","status":"ready"}]"#;
        let parsed = parse_tsk_json_array(sample).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0]["id"], "T1");
    }

    #[test]
    fn builds_status_reply_and_edit_argv() {
        let o = StatusOpts {
            why: Some("Which db?".into()),
            options: vec!["postgres".into(), " ".into(), "-mysql".into()],
            ..Default::default()
        };
        assert_eq!(
            status_args("T1", "blocked", &o).unwrap(),
            vec!["status", "T1", "blocked", "--why=Which db?", "--option=postgres", "--option=-mysql"]
        );
        assert_eq!(
            status_args("T1", "start", &StatusOpts::default()).unwrap(),
            vec!["status", "T1", "started", "--no-dispatch"]
        );
        let r = StatusOpts { done: Some("x".into()), checks: vec!["a".into()], ..Default::default() };
        assert_eq!(
            status_args("T2", "review", &r).unwrap(),
            vec!["status", "T2", "review", "--done=x", "--check=a"]
        );
        assert!(status_args("T1", "bogus", &StatusOpts::default()).is_err());
        assert_eq!(reply_args("T3", "-5 is fine", true), vec!["reply", "T3", "--send", "--", "-5 is fine"]);
        let e = EditOpts { assignee: Some("claude".into()), clear_due: true, due: Some("2026-01-01".into()), ..Default::default() };
        assert_eq!(edit_args("T4", &e), vec!["edit", "T4", "--assignee=claude", "--clear-due"]);
    }

    #[test]
    fn errors_on_malformed_non_empty_tsk_output() {
        assert!(parse_tsk_json_array("not json at all").is_err());
        assert!(parse_tsk_json_array("[{\"id\": broken]").is_err());
        assert!(parse_tsk_json_array("{\"error\":\"bad\"}").is_err());
    }
}

// ---------- jev task suggestions ----------

const SUGGEST_MIN_CONFIDENCE: f64 = 0.6;

#[derive(Debug, Clone, serde::Serialize, Default, PartialEq)]
pub struct TskSuggestion {
    /// Project path (the value `tsk add -p` takes) the title most likely belongs to.
    pub project: Option<String>,
    pub project_confidence: Option<f64>,
    /// An existing thread label. (`tsk add` has no type or priority field.)
    pub thread: Option<String>,
    pub thread_confidence: Option<f64>,
}

/// Maps a choice to a value when it is confident and is not the `none` escape.
pub fn pick(choice: Option<(String, f64)>, allowed: &[String]) -> Option<(String, f64)> {
    let (name, conf) = choice?;
    (conf >= SUGGEST_MIN_CONFIDENCE && allowed.iter().any(|a| *a == name)).then_some((name, conf))
}

fn unique_options(names: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    names
        .iter()
        .filter(|n| !n.trim().is_empty() && !n.eq_ignore_ascii_case("none") && seen.insert((*n).clone()))
        .take(200)
        .cloned()
        .collect()
}

/// `projects`: (name, path). `threads`: existing thread labels. `None` when jev is off or fails.
pub async fn suggest(
    pool: &sqlx::SqlitePool,
    title: &str,
    notes: Option<&str>,
    projects: &[(String, String)],
    threads: &[String],
) -> Option<TskSuggestion> {
    use crate::services::jev;
    let names = unique_options(&projects.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>());
    let threads = unique_options(threads);
    let mut questions = serde_json::Map::new();
    let mut popts: Vec<(&str, Option<&str>)> = names.iter().map(|n| (n.as_str(), None)).collect();
    popts.push(("none", Some("no registered project fits")));
    questions.insert("project".into(), jev::choice("Which project is this task for?", &popts));
    if !threads.is_empty() {
        let mut topts: Vec<(&str, Option<&str>)> = threads.iter().map(|n| (n.as_str(), None)).collect();
        topts.push(("none", Some("no existing thread fits")));
        questions.insert("thread".into(), jev::choice("Which existing thread label does this task belong to?", &topts));
    }
    let state = serde_json::json!(format!("Task title: {}\nNotes: {}", title.trim(), notes.unwrap_or("").trim()));
    let ans = jev::eval(pool, "tsk.suggest", state, serde_json::Value::Object(questions), 3600).await.ok()?;
    let project = pick(ans.choice("project"), &names)
        .and_then(|(n, c)| projects.iter().find(|(pn, _)| *pn == n).map(|(_, path)| (path.clone(), c)));
    let thread = pick(ans.choice("thread"), &threads);
    Some(TskSuggestion {
        project: project.as_ref().map(|p| p.0.clone()),
        project_confidence: project.map(|p| p.1),
        thread: thread.as_ref().map(|t| t.0.clone()),
        thread_confidence: thread.map(|t| t.1),
    })
}

#[cfg(test)]
mod suggest_tests {
    use super::*;

    #[test]
    fn pick_needs_confidence_and_known_name() {
        let allowed = vec!["atlas".to_string()];
        assert!(pick(Some(("atlas".into(), 0.9)), &allowed).is_some());
        assert!(pick(Some(("atlas".into(), 0.3)), &allowed).is_none());
        assert!(pick(Some(("none".into(), 0.99)), &allowed).is_none());
        assert!(pick(None, &allowed).is_none());
    }

    #[test]
    fn options_unique_and_no_none() {
        let o = unique_options(&["a".into(), "a".into(), "None".into(), " ".into(), "b".into()]);
        assert_eq!(o, vec!["a", "b"]);
    }
}
