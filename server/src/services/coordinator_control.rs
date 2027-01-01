//! Control coordinator-plus runs: create (init), pause (stop the loop, or stop it and interrupt every
//! session) and resume (tell stopped sessions to continue, then start the loop again).
//!
//! Everything goes through the skill's own `coordinator.sh` so the run directory stays the single source
//! of truth. Pausing only ends the loop: open sessions keep working, and nothing new launches, gets woken
//! or merged until the loop is resumed. The loop is started detached (own session), so it survives a
//! Workbench restart, and writes to `<run>/loop.log`.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{bail, Context};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

/// File in the run dir remembering which terminal backend Workbench started the loop with.
pub const WORKBENCH_META: &str = "workbench.json";
const TERMINALS: &[&str] = &["herdr", "rex", "iterm", "tmux", "wezterm"];
const INIT_TIMEOUT: Duration = Duration::from_secs(180);
/// pause-all / nudge go through each pane's terminal (AppleScript for iTerm), a few seconds per session.
const SESSIONS_TIMEOUT: Duration = Duration::from_secs(180);

/// Terminal env vars that would make the loop think it runs inside the daemon's own terminal.
const TERMINAL_ENV: &[&str] = &[
    "HC_TERMINAL_ID",
    "REX_BLOCK",
    "ITERM_SESSION_ID",
    "TMUX",
    "TMUX_PANE",
    "WEZTERM_PANE",
    "PC_TERMINAL",
];

pub fn script_path() -> PathBuf {
    if let Ok(p) = std::env::var("WORKBENCH_COORDINATOR_SCRIPT") {
        return PathBuf::from(p);
    }
    dirs::home_dir()
        .unwrap_or_default()
        .join(".claude/skills/coordinator-plus/scripts/coordinator.sh")
}

fn script() -> anyhow::Result<PathBuf> {
    let p = script_path();
    if !p.is_file() {
        bail!("coordinator-plus is not installed: {} not found", p.display());
    }
    Ok(p)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorkbenchMeta {
    pub terminal: Option<String>,
    /// "workbench" when Workbench owns the loop (the coordinator session must never start or stop it).
    #[serde(default)]
    pub managed_by: Option<String>,
    /// Workbench run row of the coordinator Claude session.
    #[serde(default)]
    pub coordinator_run_id: Option<String>,
    #[serde(default)]
    pub coordinator_pty_id: Option<String>,
}

pub fn read_meta(run: &Path) -> WorkbenchMeta {
    std::fs::read_to_string(run.join(WORKBENCH_META))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn write_meta(run: &Path, meta: &WorkbenchMeta) -> anyhow::Result<()> {
    std::fs::write(run.join(WORKBENCH_META), serde_json::to_vec_pretty(meta)?)?;
    Ok(())
}

/// Read-modify-write of `workbench.json`.
pub fn update_meta(run: &Path, f: impl FnOnce(&mut WorkbenchMeta)) -> anyhow::Result<WorkbenchMeta> {
    let mut meta = read_meta(run);
    f(&mut meta);
    write_meta(run, &meta)?;
    Ok(meta)
}

/// `None`/"auto" leaves the choice to term.sh (iTerm on macOS outside a terminal it knows).
pub fn normalize_terminal(t: Option<&str>) -> anyhow::Result<Option<String>> {
    match t.map(str::trim).filter(|s| !s.is_empty() && *s != "auto") {
        None => Ok(None),
        Some(t) if TERMINALS.contains(&t) => Ok(Some(t.to_string())),
        Some(t) => bail!("unknown terminal backend: {t}"),
    }
}

/// Herdr when `hc` is installed (its terminals show up in Workbench's terminal tab), else term.sh's pick.
pub fn default_terminal() -> Option<String> {
    let found = std::process::Command::new("which")
        .arg("hc")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    found.then(|| "herdr".to_string())
}

fn base_command(script: &Path, terminal: Option<&str>) -> Command {
    let mut cmd = Command::new(script);
    for k in TERMINAL_ENV {
        cmd.env_remove(k);
    }
    if let Some(t) = terminal {
        cmd.env("PC_TERMINAL", t);
    }
    cmd.stdin(Stdio::null());
    cmd
}

fn tail(s: &str, lines: usize) -> String {
    let v: Vec<&str> = s.lines().collect();
    v[v.len().saturating_sub(lines)..].join("\n")
}

/// A product run's child runs, one per repo: (repo name, run dir). Empty for a single-repo run.
pub fn children(run: &Path) -> Vec<(String, PathBuf)> {
    std::fs::read_to_string(run.join("children"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.split_once('\t'))
        .map(|(name, path)| (name.to_string(), PathBuf::from(path.trim())))
        .collect()
}

/// The run's loop; for a product run also a child's, which the coordinator session can start on its own.
pub fn loop_alive(run: &Path) -> Option<i32> {
    own_loop_alive(run).or_else(|| children(run).iter().find_map(|(_, c)| own_loop_alive(c)))
}

fn own_loop_alive(run: &Path) -> Option<i32> {
    let pid: i32 = std::fs::read_to_string(run.join("loop.pid")).ok()?.trim().parse().ok()?;
    (pid > 0 && unsafe { libc::kill(pid, 0) } == 0).then_some(pid)
}

/// Start the run's loop detached. Fails if it is already running or exits right away.
pub async fn start_loop(run: &Path, terminal: Option<String>) -> anyhow::Result<i32> {
    let script = script()?;
    if !run.join("config.json").is_file() {
        bail!("not a coordinator run: {}", run.display());
    }
    if let Some(pid) = loop_alive(run) {
        bail!("the loop is already running (pid {pid})");
    }
    // Keep the session fields: only the backend and the owner change on a (re)start.
    update_meta(run, |m| {
        m.terminal = terminal.clone();
        m.managed_by = Some("workbench".to_string());
    })?;
    let log_path = run.join("loop.log");
    let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)?;
    let start_offset = log.metadata().map(|m| m.len()).unwrap_or(0);

    let mut cmd = base_command(&script, terminal.as_deref());
    cmd.arg("start")
        .arg(run)
        .current_dir(run)
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log));
    // Own session: the loop outlives the daemon, like a background job of a coordinator Claude session.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().context("failed to start the coordinator loop")?;
    let pid = child.id().map(|p| p as i32).unwrap_or(0);

    tokio::time::sleep(Duration::from_millis(1500)).await;
    if let Ok(Some(status)) = child.try_wait() {
        let out = std::fs::read(&log_path).unwrap_or_default();
        let fresh = String::from_utf8_lossy(&out[(start_offset as usize).min(out.len())..]).to_string();
        bail!("the loop exited right away ({status}):\n{}", tail(&fresh, 15));
    }
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(pid)
}

/// Pause: `coordinator.sh stop` ends the loop and leaves every session running.
pub async fn stop_loop(run: &Path) -> anyhow::Result<String> {
    let script = script()?;
    if loop_alive(run).is_none() {
        bail!("the loop is not running");
    }
    let out = base_command(&script, None)
        .arg("stop")
        .arg(run)
        .output()
        .await
        .context("failed to run coordinator.sh stop")?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        bail!("coordinator.sh stop failed: {}", text.trim());
    }
    Ok(text.trim().to_string())
}

/// The backend the run's sessions were opened in: the one saved when Workbench started the loop, else the default.
pub fn saved_terminal(run: &Path) -> Option<String> {
    read_meta(run).terminal.or_else(default_terminal)
}

/// Run `coordinator.sh <sub> <run>` against the run's open sessions; returns its report.
async fn sessions_command(run: &Path, sub: &str) -> anyhow::Result<String> {
    run_command(run, sub, &[]).await
}

/// Run `coordinator.sh <sub> <run> <args...>`; returns its report, or its error message.
async fn run_command(run: &Path, sub: &str, args: &[&str]) -> anyhow::Result<String> {
    let script = script()?;
    let terminal = saved_terminal(run);
    let mut cmd = base_command(&script, terminal.as_deref());
    cmd.arg(sub).arg(run).args(args).current_dir(run).kill_on_drop(true);
    let out = tokio::time::timeout(SESSIONS_TIMEOUT, cmd.output())
        .await
        .with_context(|| format!("coordinator.sh {sub} timed out"))?
        .with_context(|| format!("failed to run coordinator.sh {sub}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        bail!("coordinator.sh {sub} failed: {}", text.trim());
    }
    Ok(text.trim().to_string())
}

/// Pause all now: stop the loop and press Esc in every open session (implement and pr-grind panes).
/// Sessions that cannot be reached are listed in the report; the loop is stopped either way.
pub async fn pause_all(run: &Path) -> anyhow::Result<String> {
    if loop_alive(run).is_none() {
        bail!("the loop is not running");
    }
    sessions_command(run, "pause-all").await
}

/// On resume: type "continue" into sessions stopped mid-task (interrupted, or idle with no final status).
pub async fn nudge(run: &Path) -> anyhow::Result<String> {
    sessions_command(run, "nudge").await
}

/// Mid-run changes to a run; only the fields given are applied.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct SettingsPatch {
    /// Working sessions; 0 pauses new launches.
    pub max: Option<u32>,
    /// "off", "simple" or "full".
    pub grind: Option<String>,
    /// "off" or a merge gate (approval, grind, both, either, none).
    pub auto_merge: Option<String>,
    /// "off", "on" or "rr" (round-robin).
    pub push_queue: Option<String>,
    pub refine: Option<bool>,
    pub destination: Option<String>,
    /// Owner rules for panes opened from now on; replaces the whole note, empty clears it.
    pub note: Option<String>,
    /// Agent per role; "same" follows the parent (not valid for `parent_engine`).
    pub parent_engine: Option<String>,
    pub implement_engine: Option<String>,
    /// Model for the implement agent; applied together with it.
    pub engine_model: Option<String>,
    pub grind_engine: Option<String>,
    pub refine_engine: Option<String>,
}

const GATES: &[&str] = &["approval", "grind", "both", "either", "none"];

/// The script calls a patch needs, in an order the script accepts: a gate that needs pr-grind is
/// set after grind goes on, and dropped before grind goes off.
pub fn settings_commands(p: &SettingsPatch) -> anyhow::Result<Vec<Vec<String>>> {
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut out = Vec::new();
    if let Some(m) = p.max {
        if m > 20 {
            bail!("max must be between 0 and 20");
        }
        out.push(v(&["set-max", &m.to_string()]));
    }
    let grind = match p.grind.as_deref() {
        None => None,
        Some("off") => Some(v(&["set-grind", "off"])),
        Some(m) => {
            one_of(m, &["simple", "full"], "grind mode")?;
            Some(v(&["set-grind", "on", m]))
        }
    };
    let merge = match p.auto_merge.as_deref() {
        None => None,
        Some("off") => Some(v(&["set-merge", "off"])),
        Some(g) => {
            one_of(g, GATES, "merge gate")?;
            Some(v(&["set-merge", "on", g]))
        }
    };
    if p.grind.as_deref() == Some("off") {
        out.extend(merge);
        out.extend(grind);
    } else {
        out.extend(grind);
        out.extend(merge);
    }
    match p.push_queue.as_deref() {
        None => {}
        Some("rr") => out.push(v(&["set-push", "on", "--round-robin"])),
        Some(q) => {
            one_of(q, &["on", "off"], "push queue")?;
            out.push(v(&["set-push", q]));
        }
    }
    if let Some(r) = p.refine {
        out.push(v(&["set-refine", if r { "on" } else { "off" }]));
    }
    if let Some(e) = p.parent_engine.as_deref() {
        out.push(v(&["set-role", "parent", agent_id(e)?]));
    }
    match (p.implement_engine.as_deref(), p.engine_model.as_deref().map(str::trim)) {
        (Some("same"), _) => out.push(v(&["set-role", "implement", "same"])),
        (Some(e), m) => out.push(v(&["set-engine", agent_id(e)?, model_id(m.unwrap_or(""))?])),
        (None, Some(_)) => bail!("engine_model needs implement_engine"),
        (None, None) => {}
    }
    for (role, e) in [("grind", &p.grind_engine), ("refine", &p.refine_engine)] {
        if let Some(e) = e.as_deref() {
            out.push(v(&["set-role", role, agent_id(e)?]));
        }
    }
    if let Some(d) = p.destination.as_deref().map(str::trim) {
        if d.is_empty() || d.starts_with('-') {
            bail!("destination must be a link");
        }
        out.push(v(&["set-destination", d]));
    }
    if let Some(n) = p.note.as_deref().map(str::trim) {
        out.push(v(&["set-note", if n.is_empty() { "--clear" } else { n }]));
    }
    if out.is_empty() {
        bail!("nothing to change");
    }
    Ok(out)
}

/// Apply a patch one command at a time; stops at the first failure and says what was already done.
pub async fn apply_settings(run: &Path, p: &SettingsPatch) -> anyhow::Result<String> {
    // The limit of a product's child run is the product's.
    let product = std::fs::read_to_string(run.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("product")?.as_str().filter(|s| !s.is_empty()).map(PathBuf::from));
    let mut done: Vec<String> = Vec::new();
    for c in settings_commands(p)? {
        let args: Vec<&str> = c[1..].iter().map(String::as_str).collect();
        let dir = match (&product, c[0].as_str()) {
            (Some(p), "set-max") => p.as_path(),
            _ => run,
        };
        match run_command(dir, &c[0], &args).await {
            Ok(m) => done.push(m),
            Err(e) if done.is_empty() => return Err(e),
            Err(e) => bail!("{e}\nAlready applied: {}", done.join("; ")),
        }
    }
    Ok(done.join("\n"))
}

const ISSUE_ACTIONS: &[&str] = &[
    "relaunch", "leave", "grind-relaunch", "refine-relaunch", "merge-anyway", "merge-retry", "merge-gate", "merge-leave",
];

fn issue_number(n: &str) -> anyhow::Result<&str> {
    if n.is_empty() || n.len() > 9 || !n.chars().all(|c| c.is_ascii_digit()) {
        bail!("invalid issue number");
    }
    Ok(n)
}

/// The issue as `coordinator.sh` wants it: a number, or `<repo name>#<number>` on a product run.
fn issue_ref<'a>(run: &Path, issue: &'a str) -> anyhow::Result<&'a str> {
    let children = children(run);
    if children.is_empty() {
        return issue_number(issue);
    }
    let Some((name, n)) = issue.split_once('#') else {
        bail!("this run covers several repos: name the issue as <repo name>#<number>");
    };
    issue_number(n)?;
    if !children.iter().any(|(c, _)| c == name) {
        bail!("no repo named {name} in this run");
    }
    Ok(issue)
}

/// One owner decision on an issue of a run. `gate` is for `merge-gate` only.
pub async fn issue_action(run: &Path, issue: &str, action: &str, gate: Option<&str>) -> anyhow::Result<String> {
    let n = issue_ref(run, issue)?;
    one_of(action, ISSUE_ACTIONS, "action")?;
    let mut args = vec![n];
    if action == "merge-gate" {
        let g = gate.unwrap_or("");
        one_of(g, GATES, "merge gate")?;
        args.push(g);
    }
    run_command(run, action, &args).await
}

/// Type the owner's answer into a session that asked (its turn ended with NEEDS_INPUT).
pub async fn answer(run: &Path, issue: &str, text: &str) -> anyhow::Result<String> {
    let text = text.trim();
    if text.is_empty() {
        bail!("the answer is empty");
    }
    run_command(run, "answer", &[issue_ref(run, issue)?, text]).await
}

/// Decide on an agent that hit its limit or lost its login: switch (to another agent), stop or retry.
pub async fn agent_resolve(run: &Path, agent: &str, decision: &str, to: Option<&str>) -> anyhow::Result<String> {
    one_of(decision, &["switch", "stop", "retry"], "decision")?;
    let mut args = vec![agent_id(agent)?, decision];
    if decision == "switch" {
        args.push(agent_id(to.unwrap_or(""))?);
    }
    run_command(run, "agent-resolve", &args).await
}

/// The agent of the run's coordinator session (`parent_engine`), `claude` when it names none.
pub fn parent_engine(run: &Path) -> String {
    let own = |dir: &Path| {
        std::fs::read_to_string(dir.join("config.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .and_then(|v| v.get("parent_engine")?.as_str().filter(|s| !s.is_empty()).map(str::to_string))
    };
    // A product run keeps its settings in its child runs.
    own(run)
        .or_else(|| children(run).iter().find_map(|(_, c)| own(c)))
        .unwrap_or_else(|| "claude".to_string())
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct InitOptions {
    pub source: String,
    pub destination: Option<String>,
    pub max: Option<u32>,
    pub skill: Option<String>,
    #[serde(default)]
    pub grind: bool,
    pub grind_mode: Option<String>,
    #[serde(default)]
    pub auto_merge: bool,
    pub merge_gate: Option<String>,
    #[serde(default)]
    pub require_up_to_date: bool,
    #[serde(default)]
    pub push_queue: bool,
    #[serde(default)]
    pub round_robin: bool,
    /// Refine issues without the `refined` label in their own pane (`--refine`).
    #[serde(default)]
    pub refine: bool,
    #[serde(default)]
    pub dry_run: bool,
    /// Agent of the coordinator session (`--parent-engine`): `claude` or `claude:<profile>`. The
    /// implement, grind and refine roles follow it unless they name their own.
    pub parent_engine: Option<String>,
    /// Agent of pr-grind panes (`--grind-engine`).
    pub grind_engine: Option<String>,
    /// Agent of refine panes (`--refine-engine`).
    pub refine_engine: Option<String>,
    /// Agent for implement panes (`--engine`); one of `supported_engines()`. None: the parent's.
    pub engine: Option<String>,
    /// Model id for that agent (`--engine-model`); None: the agent's own default.
    pub engine_model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct InitOutcome {
    /// "created", "dry_run" or "no_destination".
    pub status: String,
    pub output: String,
    pub run_path: Option<String>,
    /// Last destination used in this repo, offered when none was given.
    pub last_destination: Option<String>,
}

fn one_of(v: &str, allowed: &[&str], what: &str) -> anyhow::Result<()> {
    if allowed.contains(&v) {
        Ok(())
    } else {
        bail!("{what} must be one of {}", allowed.join(", "))
    }
}

/// Agent ids: `claude`, `qwen`, `claude:<profile>`. The script decides which ones exist.
fn agent_id(v: &str) -> anyhow::Result<&str> {
    let v = v.trim();
    if v.starts_with(|c: char| c.is_ascii_alphanumeric()) && v.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c)) {
        Ok(v)
    } else {
        bail!("invalid engine id")
    }
}

fn model_id(v: &str) -> anyhow::Result<&str> {
    let v = v.trim();
    if v.starts_with('-') || !v.chars().all(|c| c.is_ascii_alphanumeric() || "-_:./@[]".contains(c)) {
        bail!("invalid engine model");
    }
    Ok(v)
}

pub fn init_args(o: &InitOptions) -> anyhow::Result<Vec<String>> {
    let source = o.source.trim();
    if source.is_empty() {
        bail!("source is required (an issues link, board view, epic or issue number)");
    }
    if source.starts_with('-') {
        bail!("source must be a link or issue number");
    }
    let mut a = vec!["init".to_string(), source.to_string()];
    if let Some(d) = o.destination.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        if d.starts_with('-') {
            bail!("destination must be a link");
        }
        a.extend(["--destination".into(), d.into()]);
    }
    if let Some(m) = o.max {
        if m == 0 || m > 20 {
            bail!("max must be between 1 and 20");
        }
        a.extend(["--max".into(), m.to_string()]);
    }
    if let Some(s) = o.skill.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !s.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c)) {
            bail!("invalid skill name");
        }
        a.extend(["--skill".into(), s.into()]);
    }
    if o.grind {
        a.push("--grind".into());
    }
    if let Some(m) = o.grind_mode.as_deref().filter(|m| !m.is_empty()) {
        one_of(m, &["simple", "full"], "grind mode")?;
        if o.grind {
            a.extend(["--grind-mode".into(), m.into()]);
        }
    }
    if o.auto_merge {
        a.push("--auto-merge".into());
        if let Some(g) = o.merge_gate.as_deref().filter(|g| !g.is_empty()) {
            one_of(g, GATES, "merge gate")?;
            a.extend(["--merge-gate".into(), g.into()]);
        }
        if o.require_up_to_date {
            a.push("--require-up-to-date".into());
        }
    }
    if o.push_queue {
        a.push("--push-queue".into());
        if o.round_robin {
            a.push("--round-robin".into());
        }
    }
    if let Some(e) = o.engine.as_deref().map(str::trim).filter(|e| !e.is_empty()) {
        a.extend(["--engine".into(), agent_id(e)?.into()]);
        if let Some(m) = o.engine_model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            a.extend(["--engine-model".into(), model_id(m)?.into()]);
        }
    }
    for (flag, v) in [
        ("--parent-engine", &o.parent_engine),
        ("--grind-engine", &o.grind_engine),
        ("--refine-engine", &o.refine_engine),
    ] {
        if let Some(e) = v.as_deref().map(str::trim).filter(|e| !e.is_empty()) {
            a.extend([flag.into(), agent_id(e)?.into()]);
        }
    }
    if o.refine {
        a.push("--refine".into());
    }
    if o.dry_run {
        a.push("--dry-run".into());
    }
    Ok(a)
}

/// Agent ids the installed coordinator can run implement panes with (`coordinator.sh engines`).
/// An older script without that subcommand runs Claude only.
pub fn supported_engines() -> Vec<String> {
    let Ok(script) = script() else { return Vec::new() };
    std::process::Command::new(script)
        .arg("engines")
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().map(str::to_string).collect::<Vec<_>>())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| vec!["claude".to_string()])
}

/// `coordinator.sh init` in the project folder. Does not start the loop.
pub async fn init_run(launch_path: &Path, o: &InitOptions) -> anyhow::Result<InitOutcome> {
    let script = script()?;
    let args = init_args(o)?;
    let fut = base_command(&script, None)
        .args(&args)
        .current_dir(launch_path)
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(INIT_TIMEOUT, fut)
        .await
        .map_err(|_| anyhow::anyhow!("coordinator.sh init timed out after {}s", INIT_TIMEOUT.as_secs()))?
        .context("failed to run coordinator.sh init")?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let output = format!("{stdout}{stderr}").trim().to_string();

    if out.status.code() == Some(3) {
        let last = stdout
            .lines()
            .find_map(|l| l.strip_prefix("NO_DESTINATION last="))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        return Ok(InitOutcome {
            status: "no_destination".into(),
            output,
            run_path: None,
            last_destination: last,
        });
    }
    if !out.status.success() {
        bail!("coordinator.sh init failed:\n{}", tail(&output, 20));
    }
    let run_path = stdout
        .lines()
        .find_map(|l| l.strip_prefix("RUN="))
        .map(|s| s.trim().to_string());
    Ok(InitOutcome {
        status: if o.dry_run { "dry_run" } else { "created" }.into(),
        output: stdout
            .lines()
            .filter(|l| !l.starts_with("RUN="))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        run_path,
        last_destination: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_init_args() {
        let o = InitOptions {
            source: "https://github.com/o/r/issues/5".into(),
            destination: Some("https://github.com/orgs/o/projects/1/views/2".into()),
            max: Some(3),
            grind: true,
            grind_mode: Some("full".into()),
            auto_merge: true,
            merge_gate: Some("either".into()),
            push_queue: true,
            round_robin: true,
            ..Default::default()
        };
        let a = init_args(&o).unwrap();
        assert_eq!(a[0], "init");
        assert!(a.windows(2).any(|w| w == ["--max", "3"]));
        assert!(a.windows(2).any(|w| w == ["--grind-mode", "full"]));
        assert!(a.windows(2).any(|w| w == ["--merge-gate", "either"]));
        assert!(a.contains(&"--round-robin".to_string()));
        assert!(!a.contains(&"--dry-run".to_string()));
        assert!(!a.contains(&"--engine".to_string()));
    }

    #[test]
    fn passes_engine_and_model() {
        let o = InitOptions {
            source: "5".into(),
            engine: Some("qwen".into()),
            engine_model: Some("Qwen4-35B-A3B".into()),
            ..Default::default()
        };
        let a = init_args(&o).unwrap();
        assert!(a.windows(2).any(|w| w == ["--engine", "qwen"]));
        assert!(a.windows(2).any(|w| w == ["--engine-model", "Qwen4-35B-A3B"]));
        // A model alone (no engine) is not passed.
        let o = InitOptions { source: "5".into(), engine_model: Some("x".into()), ..Default::default() };
        assert!(!init_args(&o).unwrap().contains(&"--engine-model".to_string()));
        let o = InitOptions { source: "5".into(), engine: Some("qwen; rm".into()), ..Default::default() };
        assert!(init_args(&o).is_err());
        let o = InitOptions { source: "5".into(), engine: Some("qwen".into()), engine_model: Some("--dry-run".into()), ..Default::default() };
        assert!(init_args(&o).is_err());
    }

    #[test]
    fn passes_refine_and_role_agents() {
        let o = InitOptions {
            source: "5".into(),
            refine: true,
            parent_engine: Some("claude:box".into()),
            grind_engine: Some("claude".into()),
            refine_engine: Some(" ".into()),
            ..Default::default()
        };
        let a = init_args(&o).unwrap();
        assert!(a.contains(&"--refine".to_string()));
        assert!(a.windows(2).any(|w| w == ["--parent-engine", "claude:box"]));
        assert!(a.windows(2).any(|w| w == ["--grind-engine", "claude"]));
        assert!(!a.contains(&"--refine-engine".to_string()));
        let o = InitOptions { source: "5".into(), parent_engine: Some("--dry-run".into()), ..Default::default() };
        assert!(init_args(&o).is_err());
    }

    #[test]
    fn settings_run_in_an_order_the_script_accepts() {
        let names = |p: &SettingsPatch| settings_commands(p).unwrap().iter().map(|c| c.join(" ")).collect::<Vec<_>>();
        let on = SettingsPatch { grind: Some("full".into()), auto_merge: Some("both".into()), max: Some(0), ..Default::default() };
        assert_eq!(names(&on), ["set-max 0", "set-grind on full", "set-merge on both"]);
        let off = SettingsPatch { grind: Some("off".into()), auto_merge: Some("off".into()), ..Default::default() };
        assert_eq!(names(&off), ["set-merge off", "set-grind off"]);
        let roles = SettingsPatch {
            implement_engine: Some("same".into()),
            refine_engine: Some("claude:box".into()),
            push_queue: Some("rr".into()),
            note: Some(" ".into()),
            ..Default::default()
        };
        assert_eq!(names(&roles), ["set-push on --round-robin", "set-role implement same", "set-role refine claude:box", "set-note --clear"]);
        assert!(settings_commands(&SettingsPatch::default()).is_err());
        for bad in [
            SettingsPatch { auto_merge: Some("yolo".into()), ..Default::default() },
            SettingsPatch { grind_engine: Some("-x".into()), ..Default::default() },
            SettingsPatch { destination: Some("--x".into()), ..Default::default() },
            SettingsPatch { engine_model: Some("opus".into()), ..Default::default() },
        ] {
            assert!(settings_commands(&bad).is_err());
        }
    }

    #[tokio::test]
    async fn issue_input_is_checked_before_the_script_runs() {
        let p = Path::new("/nonexistent");
        for n in ["", "../1", "1;x", "-1"] {
            assert!(issue_action(p, n, "leave", None).await.unwrap_err().to_string().contains("invalid issue"));
        }
        assert!(issue_action(p, "1", "stop", None).await.unwrap_err().to_string().contains("action must be"));
        assert!(issue_action(p, "1", "merge-gate", None).await.unwrap_err().to_string().contains("merge gate"));
        assert!(answer(p, "1", "  ").await.unwrap_err().to_string().contains("empty"));
        assert!(agent_resolve(p, "claude:box", "switch", None).await.is_err());
    }

    #[test]
    fn rejects_bad_init_input() {
        assert!(init_args(&InitOptions::default()).is_err());
        let o = InitOptions { source: "--max".into(), ..Default::default() };
        assert!(init_args(&o).is_err());
        let o = InitOptions {
            source: "5".into(),
            auto_merge: true,
            merge_gate: Some("yolo".into()),
            ..Default::default()
        };
        assert!(init_args(&o).is_err());
        let o = InitOptions { source: "5".into(), max: Some(0), ..Default::default() };
        assert!(init_args(&o).is_err());
    }

    #[test]
    fn product_run_names_issues_by_repo_and_takes_settings_from_its_children() {
        let tmp = tempfile::TempDir::new().unwrap();
        let (prod, child) = (tmp.path().join("prod"), tmp.path().join("child"));
        for d in [&prod, &child] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(prod.join("config.json"), r#"{"kind":"product"}"#).unwrap();
        std::fs::write(child.join("config.json"), r#"{"parent_engine":"claude:box"}"#).unwrap();
        std::fs::write(prod.join("children"), format!("backend\t{}\n", child.display())).unwrap();
        assert_eq!(issue_ref(&prod, "backend#7").unwrap(), "backend#7");
        for bad in ["7", "other#7", "backend#x", "backend#", "#7"] {
            assert!(issue_ref(&prod, bad).is_err(), "{bad}");
        }
        assert_eq!(issue_ref(&child, "7").unwrap(), "7");
        assert!(issue_ref(&child, "backend#7").is_err());
        assert_eq!(parent_engine(&prod), "claude:box");
    }

    #[test]
    fn terminal_choice() {
        assert_eq!(normalize_terminal(Some("auto")).unwrap(), None);
        assert_eq!(normalize_terminal(Some("herdr")).unwrap().as_deref(), Some("herdr"));
        assert!(normalize_terminal(Some("bash; rm")).is_err());
    }

    #[tokio::test]
    async fn pause_and_resume_with_fake_script() {
        let tmp = tempfile::TempDir::new().unwrap();
        let script = tmp.path().join("coordinator.sh");
        // start: record pid + backend, then idle; stop: kill the recorded pid.
        std::fs::write(
            &script,
            "#!/bin/sh\ncase $1 in\n start) echo $$ > \"$2/loop.pid\"; echo \"term=$PC_TERMINAL hc=$HC_TERMINAL_ID\" > \"$2/env\"; exec sleep 30 ;;\n stop) kill $(cat \"$2/loop.pid\") && rm -f \"$2/loop.pid\" && echo stopped ;;\n pause-all) kill $(cat \"$2/loop.pid\") && rm -f \"$2/loop.pid\" && echo \"paused-all term=$PC_TERMINAL\" ;;\n nudge) echo \"nudged term=$PC_TERMINAL\" ;;\nesac\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("WORKBENCH_COORDINATOR_SCRIPT", &script);
        std::env::set_var("HC_TERMINAL_ID", "t-daemon");

        let run = tmp.path().join("run");
        std::fs::create_dir_all(&run).unwrap();
        std::fs::write(run.join("config.json"), "{}").unwrap();

        assert!(stop_loop(&run).await.is_err(), "nothing to pause yet");
        let pid = start_loop(&run, Some("herdr".into())).await.unwrap();
        assert!(pid > 0);
        assert_eq!(loop_alive(&run), Some(pid));
        assert_eq!(read_meta(&run).terminal.as_deref(), Some("herdr"));
        assert_eq!(read_meta(&run).managed_by.as_deref(), Some("workbench"));
        // Session fields written after the first start survive a resume's rewrite.
        update_meta(&run, |m| {
            m.coordinator_run_id = Some("r-1".into());
            m.coordinator_pty_id = Some("t9".into());
        })
        .unwrap();
        let env = std::fs::read_to_string(run.join("env")).unwrap();
        assert_eq!(env.trim(), "term=herdr hc=", "daemon terminal env must not leak into the loop");
        assert!(start_loop(&run, None).await.is_err(), "double start refused");

        assert_eq!(stop_loop(&run).await.unwrap(), "stopped");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(loop_alive(&run), None);
        start_loop(&run, Some("tmux".into())).await.unwrap();
        let m = read_meta(&run);
        assert_eq!(m.terminal.as_deref(), Some("tmux"));
        assert_eq!(m.coordinator_run_id.as_deref(), Some("r-1"));
        assert_eq!(m.coordinator_pty_id.as_deref(), Some("t9"));
        assert_eq!(m.managed_by.as_deref(), Some("workbench"));
        stop_loop(&run).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        // Pause all now: refused without a loop; with one, runs pause-all in the saved backend.
        assert!(pause_all(&run).await.is_err(), "nothing to pause");
        start_loop(&run, Some("tmux".into())).await.unwrap();
        assert_eq!(pause_all(&run).await.unwrap(), "paused-all term=tmux");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(loop_alive(&run), None);
        assert_eq!(nudge(&run).await.unwrap(), "nudged term=tmux");
        std::env::remove_var("WORKBENCH_COORDINATOR_SCRIPT");
        std::env::remove_var("HC_TERMINAL_ID");
    }
}
