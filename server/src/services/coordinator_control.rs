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

fn loop_alive(run: &Path) -> Option<i32> {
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
    let script = script()?;
    let terminal = saved_terminal(run);
    let mut cmd = base_command(&script, terminal.as_deref());
    cmd.arg(sub).arg(run).current_dir(run).kill_on_drop(true);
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
    #[serde(default)]
    pub dry_run: bool,
    /// Agent CLI for implement panes (`--engine`); one of `supported_engines()`. None: the script's default (claude).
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
            one_of(g, &["approval", "grind", "both", "either", "none"], "merge gate")?;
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
        if !e.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) {
            bail!("invalid engine id");
        }
        a.extend(["--engine".into(), e.into()]);
        if let Some(m) = o.engine_model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            if m.starts_with('-') || !m.chars().all(|c| c.is_ascii_alphanumeric() || "-_:./@[]".contains(c)) {
                bail!("invalid engine model");
            }
            a.extend(["--engine-model".into(), m.into()]);
        }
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
