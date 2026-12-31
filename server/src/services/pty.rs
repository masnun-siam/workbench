use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use chrono::Utc;
use dashmap::DashMap;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{process::Command, sync::broadcast};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PtySessionInfo {
    pub id: String,
    pub backend: String, // "hc" | "local"
    pub cwd: String,
    pub command: String,
    pub name: Option<String>,
    pub state: String,
    pub status: Option<String>,
    pub where_label: Option<String>,
    pub parent: Option<String>,
    pub turn: Option<i64>,
    pub managed_by_workbench: bool,
    pub created_at: String,
    /// Workbench run this terminal belongs to (hc label `workbench_run`).
    #[serde(default)]
    pub run_id: Option<String>,
    /// "coordinator" | "proxy" when the terminal belongs to such a run (filled by the list route).
    #[serde(default)]
    pub role: Option<String>,
}

/// What to run in a new terminal. An empty `argv` opens the login shell.
#[derive(Debug, Clone, Default)]
pub struct PtyLaunch {
    pub argv: Vec<String>,
    /// Short label shown in the pool ("shell", or an adapter id such as "claude").
    pub command_label: String,
    pub labels: Vec<(String, String)>,
    /// Extra environment of the launched process (an adapter's keys and config).
    pub env: Vec<(String, String)>,
}

impl PtyLaunch {
    pub fn for_command(command: &str) -> Self {
        match crate::services::adapters::get(command) {
            Some(a) => {
                let (mut argv, mut env) = (a.terminal_argv(), vec![]);
                crate::services::adapters::profiles::wrap(command, &mut argv, &mut env);
                Self { argv, command_label: command.to_string(), labels: vec![], env }
            }
            None => Self { argv: vec![], command_label: "shell".to_string(), labels: vec![], env: vec![] },
        }
    }

    /// argv for backends that cannot set the environment themselves (hc). With extra env, the
    /// variables go into a 0700 launcher script (`~/.workbench/runs/<run_id>/launch.sh`) so
    /// secrets never appear in argv (`ps`, hc state).
    fn argv_with_env(&self) -> anyhow::Result<Vec<String>> {
        if self.env.is_empty() || self.argv.is_empty() {
            return Ok(self.argv.clone());
        }
        let run_id = self
            .labels
            .iter()
            .find(|(k, _)| k == "workbench_run")
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let home = dirs::home_dir().ok_or_else(|| anyhow::anyhow!("no home directory for launcher script"))?;
        let path = write_launch_script(&home.join(".workbench/runs").join(&run_id), &self.env, &self.argv)?;
        Ok(vec![path.to_string_lossy().into_owned()])
    }
}

/// POSIX single-quote `s` so a shell reads it back verbatim.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Writes `<dir>/launch.sh` (dir 0700, file 0700) that exports `env` and `exec`s `argv`.
pub fn write_launch_script(dir: &Path, env: &[(String, String)], argv: &[String]) -> anyhow::Result<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    let mut body = String::from("#!/bin/sh\n");
    // Terminals launched through hc get a non-login shell whose PATH lacks user installer dirs
    // (e.g. ~/.opencode/bin), so make the agent binaries reachable here too.
    if !env.iter().any(|(k, _)| k == "PATH") {
        body.push_str("export PATH=\"$HOME/.opencode/bin:$HOME/.local/bin:$HOME/bin:$PATH\"\n");
    }
    for (k, v) in env {
        anyhow::ensure!(
            !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !k.starts_with(|c: char| c.is_ascii_digit()),
            "invalid environment variable name: {k}"
        );
        body.push_str(&format!("export {k}={}\n", sh_quote(v)));
    }
    body.push_str("exec");
    for a in argv {
        body.push(' ');
        body.push_str(&sh_quote(a));
    }
    body.push('\n');
    let path = dir.join("launch.sh");
    let _ = std::fs::remove_file(&path);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o700).open(&path)?;
    f.write_all(body.as_bytes())?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
    Ok(path)
}

pub struct HcAttachHandle {
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn portable_pty::Child + Send + Sync>,
}

struct LocalPtySession {
    info: PtySessionInfo,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
    output_tx: broadcast::Sender<Vec<u8>>,
    history: Arc<Mutex<Vec<u8>>>,
}

#[cfg(test)]
thread_local! {
    /// A stub hc for the current test thread (see `services::hc_stub`); keeps other tests off it.
    pub(crate) static TEST_HC: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

pub struct PtyManager {
    local_sessions: DashMap<String, Arc<LocalPtySession>>,
}

impl PtyManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            local_sessions: DashMap::new(),
        })
    }

    pub fn hc_bin() -> Option<PathBuf> {
        #[cfg(test)]
        if let Some(p) = TEST_HC.with(|c| c.borrow().clone()) {
            return Some(p);
        }
        // Tests (and unusual installs) point this at a stub or a specific hc.
        if let Some(p) = std::env::var_os("WORKBENCH_HC_BIN").filter(|p| !p.is_empty()) {
            return Some(PathBuf::from(p));
        }
        if let Ok(out) = std::process::Command::new("which").arg("hc").output() {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !p.is_empty() {
                    return Some(PathBuf::from(p));
                }
            }
        }
        if let Some(home) = dirs::home_dir() {
            let candidate = home.join(".local/bin/hc");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        None
    }

    pub async fn list_sessions(&self) -> Vec<PtySessionInfo> {
        self.list_sessions_with_machines().await.0
    }

    /// Sessions of every machine (one `hc ls`: remote addresses are `<machine>/tN`) plus the
    /// `machines` array of that response (`name -> state`); empty when hc could not be asked.
    pub async fn list_sessions_with_machines(&self) -> (Vec<PtySessionInfo>, HashMap<String, String>) {
        if let Some(hc) = Self::hc_bin() {
            let all_fut = Command::new(&hc).args(["ls", "--json"]).output();
            let wb_fut = Command::new(&hc)
                .args(["ls", "--label", "workbench=true", "--json"])
                .output();
            let (all_res, wb_res) = tokio::join!(all_fut, wb_fut);

            let wb_ids: HashSet<String> = match wb_res {
                Ok(o) if o.status.success() => {
                    extract_hc_addresses(&String::from_utf8_lossy(&o.stdout))
                }
                _ => HashSet::new(),
            };

            if let Ok(out) = all_res {
                if out.status.success() {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    if let Ok(mut list) = parse_hc_ls_json(&stdout, &wb_ids) {
                        // Also include any local fallback sessions if any exist
                        for e in self.local_sessions.iter() {
                            list.push(e.value().info.clone());
                        }
                        return (list, parse_hc_ls_machines(&stdout));
                    }
                }
            }
        }

        let mut items: Vec<PtySessionInfo> = self
            .local_sessions
            .iter()
            .map(|e| e.value().info.clone())
            .collect();
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        (items, HashMap::new())
    }

    pub async fn create_session(
        &self,
        cwd: &str,
        command: &str,
        name: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<PtySessionInfo> {
        self.launch(cwd, PtyLaunch::for_command(command), name, cols, rows, None).await
    }

    /// Opens a terminal. `on`: the hc machine name to open it on (`hc run --on`); then `cwd` is
    /// a path on that machine, and `launch.env` must be empty (the caller ships a launcher
    /// script as the argv). A remote launch never falls back to a local PTY.
    pub async fn launch(
        &self,
        cwd: &str,
        launch: PtyLaunch,
        name: Option<&str>,
        cols: u16,
        rows: u16,
        on: Option<&str>,
    ) -> anyhow::Result<PtySessionInfo> {
        if on.is_some() && Self::hc_bin().is_none() {
            anyhow::bail!("hc CLI not found: cannot launch on a remote machine");
        }
        if let Some(hc) = Self::hc_bin() {
            let mut args = vec![
                "run".to_string(),
                "--bg".to_string(),
                "--no-parent".to_string(),
                "--outlive-parent".to_string(),
            ];
            if let Some(machine) = on {
                args.extend(["--on".to_string(), machine.to_string()]);
            }
            args.extend(["--label".to_string(), "workbench=true".to_string()]);
            for (k, v) in &launch.labels {
                args.push("--label".to_string());
                args.push(format!("{k}={v}"));
            }
            args.extend(["--cwd".to_string(), cwd.to_string(), "--json".to_string()]);

            let clean_name = name.and_then(sanitize_hc_name);
            if let Some(ref n) = clean_name {
                args.push("--name".to_string());
                args.push(n.clone());
            }

            if !launch.argv.is_empty() {
                // `--` so flags in the agent's argv are not read as hc flags.
                args.push("--".to_string());
                if on.is_some() {
                    anyhow::ensure!(launch.env.is_empty(), "a remote launch carries its environment in a launcher script");
                    args.extend(launch.argv.clone());
                } else {
                    args.extend(launch.argv_with_env()?);
                }
            }

            let out = Command::new(&hc).args(&args).output().await?;
            if !out.status.success() {
                let err = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stderr),
                    String::from_utf8_lossy(&out.stdout)
                );
                anyhow::bail!("hc run failed: {}", err.trim());
            }

            let stdout = String::from_utf8_lossy(&out.stdout);
            let val: Value = serde_json::from_str(stdout.trim()).unwrap_or(Value::Null);
            let address = val
                .get("address")
                .or_else(|| val.get("id"))
                .or_else(|| val.get("terminal").and_then(|t| t.get("address")))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| clean_name.clone())
                .ok_or_else(|| anyhow::anyhow!("hc run did not return terminal address: {stdout}"))?;

            return Ok(PtySessionInfo {
                id: address,
                backend: "hc".to_string(),
                cwd: cwd.to_string(),
                command: launch.command_label.clone(),
                name: clean_name,
                state: "live".to_string(),
                status: Some("idle".to_string()),
                where_label: None,
                parent: None,
                turn: Some(0),
                managed_by_workbench: true,
                created_at: Utc::now().to_rfc3339(),
                run_id: launch
                    .labels
                    .iter()
                    .find(|(k, _)| k == "workbench_run")
                    .map(|(_, v)| v.clone()),
                role: None,
            });
        }

        self.create_local_fallback(cwd, launch, name, cols, rows)
    }

    /// Whether a terminal id is still alive (hc address or local session).
    pub async fn is_alive(&self, id: &str) -> bool {
        if let Some(s) = self.local_sessions.get(id) {
            return s
                .child
                .lock()
                .ok()
                .and_then(|mut c| c.try_wait().ok())
                .map(|status| status.is_none())
                .unwrap_or(false);
        }
        self.list_sessions()
            .await
            .iter()
            .any(|s| s.id == id && s.state != "exited" && s.state != "dead")
    }

    pub fn is_local_session(&self, id: &str) -> bool {
        self.local_sessions.contains_key(id)
    }

    pub fn spawn_hc_attach(
        &self,
        address: &str,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<HcAttachHandle> {
        let hc = Self::hc_bin().ok_or_else(|| anyhow::anyhow!("hc CLI not found"))?;
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.max(10),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })?;

        let mut cmd = CommandBuilder::new(hc);
        cmd.args(["attach", "--history", "200", address]);
        cmd.env("TERM", "xterm-256color");

        let child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);

        let reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;

        Ok(HcAttachHandle {
            reader,
            writer,
            master: pair.master,
            child,
        })
    }

    pub async fn kill_session(&self, id: &str) -> anyhow::Result<bool> {
        if let Some((_, s)) = self.local_sessions.remove(id) {
            if let Ok(mut child) = s.child.lock() {
                let _ = child.kill();
            }
            return Ok(true);
        }

        let Some(hc) = Self::hc_bin() else {
            return Ok(false);
        };

        let kill_out = Command::new(&hc).args(["kill", id]).output().await?;
        let _ = Command::new(&hc).args(["rm", id]).output().await;
        Ok(kill_out.status.success())
    }

    pub async fn send_text(
        &self,
        id: &str,
        text: &str,
        force: bool,
    ) -> anyhow::Result<Value> {
        if let Some(s) = self.local_sessions.get(id) {
            let mut w = s.writer.lock().map_err(|_| anyhow::anyhow!("lock poisoned"))?;
            w.write_all(text.as_bytes())?;
            w.write_all(b"\r")?;
            w.flush()?;
            return Ok(serde_json::json!({ "ok": true, "backend": "local" }));
        }

        let hc = Self::hc_bin().ok_or_else(|| anyhow::anyhow!("hc CLI not found"))?;
        let mut args = vec!["send".to_string()];
        if force {
            args.push("--force".to_string());
        }
        args.push("--json".to_string());
        args.push(id.to_string());
        args.push(text.to_string());

        let out = Command::new(&hc).args(&args).output().await?;
        if !out.status.success() {
            let msg = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            anyhow::bail!("hc send failed: {}", msg.trim());
        }
        let val = serde_json::from_slice::<Value>(&out.stdout)
            .unwrap_or_else(|_| serde_json::json!({ "ok": true }));
        Ok(val)
    }

    pub async fn interrupt(&self, id: &str) -> anyhow::Result<Value> {
        if let Some(s) = self.local_sessions.get(id) {
            let mut w = s.writer.lock().map_err(|_| anyhow::anyhow!("lock poisoned"))?;
            w.write_all(&[0x03])?;
            w.flush()?;
            return Ok(serde_json::json!({ "ok": true, "backend": "local" }));
        }

        let hc = Self::hc_bin().ok_or_else(|| anyhow::anyhow!("hc CLI not found"))?;
        let out = Command::new(&hc)
            .args(["interrupt", "--json", id])
            .output()
            .await?;
        if !out.status.success() {
            let msg = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            anyhow::bail!("hc interrupt failed: {}", msg.trim());
        }
        let val = serde_json::from_slice::<Value>(&out.stdout)
            .unwrap_or_else(|_| serde_json::json!({ "ok": true }));
        Ok(val)
    }

    /// Presses named keys (`"1"`, `"enter"`, `"esc"`, …) in a terminal.
    pub async fn send_keys(&self, id: &str, keys: &[&str]) -> anyhow::Result<()> {
        if let Some(s) = self.local_sessions.get(id) {
            let mut w = s.writer.lock().map_err(|_| anyhow::anyhow!("lock poisoned"))?;
            for k in keys {
                let bytes: Vec<u8> = match *k {
                    "enter" => b"\r".to_vec(),
                    "esc" => vec![0x1b],
                    "tab" => b"\t".to_vec(),
                    "up" => b"\x1b[A".to_vec(),
                    "down" => b"\x1b[B".to_vec(),
                    "right" => b"\x1b[C".to_vec(),
                    "left" => b"\x1b[D".to_vec(),
                    other => other.as_bytes().to_vec(),
                };
                w.write_all(&bytes)?;
            }
            w.flush()?;
            return Ok(());
        }
        let hc = Self::hc_bin().ok_or_else(|| anyhow::anyhow!("hc CLI not found"))?;
        let mut args = vec!["keys".to_string(), "--json".to_string(), id.to_string()];
        args.extend(keys.iter().map(|k| k.to_string()));
        let out = Command::new(&hc).args(&args).output().await?;
        if !out.status.success() {
            let msg = format!("{}{}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout));
            anyhow::bail!("hc keys failed: {}", msg.trim());
        }
        Ok(())
    }

    // --- Local portable-pty fallback methods ---

    fn create_local_fallback(
        &self,
        cwd: &str,
        launch: PtyLaunch,
        name: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<PtySessionInfo> {
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.max(10),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })?;

        let mut cmd = if let Some((bin, rest)) = launch.argv.split_first() {
            let mut c = CommandBuilder::new(bin);
            c.args(rest);
            c
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
            CommandBuilder::new(shell)
        };
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        for (k, v) in &launch.env {
            cmd.env(k, v);
        }

        let child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;

        let id = Uuid::new_v4().to_string();
        let info = PtySessionInfo {
            id: id.clone(),
            backend: "local".to_string(),
            cwd: cwd.to_string(),
            command: launch.command_label.clone(),
            name: name.map(|s| s.to_string()),
            state: "live".to_string(),
            status: None,
            where_label: None,
            parent: None,
            turn: None,
            managed_by_workbench: true,
            created_at: Utc::now().to_rfc3339(),
            run_id: launch
                .labels
                .iter()
                .find(|(k, _)| k == "workbench_run")
                .map(|(_, v)| v.clone()),
            role: None,
        };

        let (output_tx, _) = broadcast::channel::<Vec<u8>>(256);
        let history = Arc::new(Mutex::new(Vec::with_capacity(16 * 1024)));

        let session = Arc::new(LocalPtySession {
            info: info.clone(),
            master: Arc::new(Mutex::new(pair.master)),
            writer: Arc::new(Mutex::new(writer)),
            child: Arc::new(Mutex::new(child)),
            output_tx: output_tx.clone(),
            history: Arc::clone(&history),
        });

        self.local_sessions.insert(id, Arc::clone(&session));

        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let chunk = buf[..n].to_vec();
                        if let Ok(mut hist) = history.lock() {
                            hist.extend_from_slice(&chunk);
                            if hist.len() > 64 * 1024 {
                                let drain = hist.len() - 64 * 1024;
                                hist.drain(..drain);
                            }
                        }
                        let _ = output_tx.send(chunk);
                    }
                }
            }
        });

        Ok(info)
    }

    pub fn subscribe_local(&self, id: &str) -> Option<(Vec<u8>, broadcast::Receiver<Vec<u8>>)> {
        let s = self.local_sessions.get(id)?;
        let snapshot = s
            .history
            .lock()
            .map(|h| h.clone())
            .unwrap_or_default();
        Some((snapshot, s.output_tx.subscribe()))
    }

    pub fn write_local_input(&self, id: &str, data: &[u8]) -> anyhow::Result<()> {
        let s = self
            .local_sessions
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("Local PTY session not found"))?;
        let mut w = s.writer.lock().map_err(|_| anyhow::anyhow!("lock poisoned"))?;
        w.write_all(data)?;
        w.flush()?;
        Ok(())
    }

    pub fn resize_local(&self, id: &str, cols: u16, rows: u16) -> anyhow::Result<()> {
        let s = self
            .local_sessions
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("Local PTY session not found"))?;
        let m = s.master.lock().map_err(|_| anyhow::anyhow!("lock poisoned"))?;
        m.resize(PtySize {
            rows: rows.max(5),
            cols: cols.max(10),
            pixel_width: 0,
            pixel_height: 0,
        })?;
        Ok(())
    }
}

pub fn sanitize_hc_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-').chars().take(32).collect::<String>();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn extract_hc_addresses(stdout: &str) -> HashSet<String> {
    let Ok(val) = serde_json::from_str::<Value>(stdout.trim()) else {
        return HashSet::new();
    };
    let mut set = HashSet::new();
    if let Some(arr) = val.get("terminals").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(addr) = item.get("address").and_then(|v| v.as_str()) {
                set.insert(addr.to_string());
            }
        }
    }
    set
}

/// `name -> state` of the `machines` array of `hc ls --json`.
pub fn parse_hc_ls_machines(stdout: &str) -> HashMap<String, String> {
    serde_json::from_str::<Value>(stdout.trim())
        .ok()
        .and_then(|v| v.get("machines").and_then(|m| m.as_array()).cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| Some((m.get("name")?.as_str()?.to_string(), m.get("state")?.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_hc_ls_json(
    stdout: &str,
    workbench_addresses: &HashSet<String>,
) -> anyhow::Result<Vec<PtySessionInfo>> {
    let val: Value = serde_json::from_str(stdout.trim())?;
    let arr = val
        .get("terminals")
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow::anyhow!("Missing terminals array in hc ls output"))?;

    let mut list = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(address) = item.get("address").and_then(|v| v.as_str()) else {
            continue;
        };
        let managed = workbench_addresses.contains(address)
            || item
                .get("labels")
                .and_then(|l| l.get("workbench"))
                .and_then(|v| v.as_str())
                == Some("true");

        list.push(PtySessionInfo {
            id: address.to_string(),
            backend: "hc".to_string(),
            cwd: item
                .get("cwd")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            command: item
                .get("agent")
                .and_then(|v| v.as_str())
                .unwrap_or("shell")
                .to_string(),
            name: item
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            state: item
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("live")
                .to_string(),
            status: item
                .get("status")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            where_label: item
                .get("where")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            parent: item
                .get("parent")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            turn: item.get("turn").and_then(|v| v.as_i64()),
            managed_by_workbench: managed,
            created_at: String::new(),
            run_id: item
                .get("labels")
                .and_then(|l| l.get("workbench_run"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            role: None,
        });
    }

    list.sort_by(|a, b| {
        let a_blocked = a.status.as_deref() == Some("blocked");
        let b_blocked = b.status.as_deref() == Some("blocked");
        b_blocked
            .cmp(&a_blocked)
            .then_with(|| b.managed_by_workbench.cmp(&a.managed_by_workbench))
            .then_with(|| b.id.cmp(&a.id))
    });

    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launches_resolve_through_the_registry() {
        assert!(PtyLaunch::for_command("shell").argv.is_empty());
        assert_eq!(PtyLaunch::for_command("bogus").command_label, "shell");
        assert_eq!(PtyLaunch::for_command("agy").argv, vec!["agy", "--mode", "auto"]);
        assert_eq!(PtyLaunch::for_command("claude").command_label, "claude");
    }

    #[test]
    fn launch_script_quotes_and_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("runs/r1");
        let env = vec![
            ("A".to_string(), "1".to_string()),
            ("B".to_string(), "x y \"q\" it's $HOME `id`".to_string()),
        ];
        let argv = vec!["opencode".to_string(), "--auto".to_string(), "a b".to_string()];
        let p = write_launch_script(&dir, &env, &argv).unwrap();
        assert_eq!(p, dir.join("launch.sh"));
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let body = std::fs::read_to_string(&p).unwrap();
        assert!(body.contains("export PATH=\"$HOME/.opencode/bin:$HOME/.local/bin:$HOME/bin:$PATH\"\n"));
        assert!(body.contains("export A='1'\n"));
        assert!(body.contains("export B='x y \"q\" it'\\''s $HOME `id`'\n"));
        assert!(body.ends_with("exec 'opencode' '--auto' 'a b'\n"));
        // The shell reads the values back verbatim.
        let out = std::process::Command::new("sh")
            .arg("-c")
            .arg(format!("{}\nprintf %s \"$B\"", body.replace("exec 'opencode' '--auto' 'a b'", ":")))
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "x y \"q\" it's $HOME `id`");
        assert!(write_launch_script(&dir, &[("BAD=1".into(), "x".into())], &argv).is_err());
    }

    #[test]
    fn hc_argv_hides_env_in_script() {
        let l = PtyLaunch {
            argv: vec!["opencode".into(), "--auto".into()],
            command_label: "opencode".into(),
            labels: vec![("workbench_run".into(), format!("test-{}", Uuid::new_v4()))],
            env: vec![("SECRET".into(), "sk-topsecret".into())],
        };
        let argv = l.argv_with_env().unwrap();
        assert_eq!(argv.len(), 1);
        assert!(argv[0].ends_with("/launch.sh"));
        assert!(!argv.join(" ").contains("sk-topsecret"));
        let plain = PtyLaunch { env: vec![], ..l };
        assert_eq!(plain.argv_with_env().unwrap(), vec!["opencode", "--auto"]);
        let _ = std::fs::remove_dir_all(std::path::Path::new(&argv[0]).parent().unwrap());
    }

    #[test]
    fn parses_real_hc_ls_json_and_prioritizes_blocked_and_managed() {
        let raw = r#"{"hidden_finished":37,"terminals":[
            {"address":"t20r","agent":"claude-code","cwd":"/tmp/a","state":"live","status":"working","turn":63,"where":"dispatch-crm / 1"},
            {"address":"t22j","agent":"antigravity","cwd":"/tmp/b","state":"live","status":"done","turn":1,"where":"workbench / 1"},
            {"address":"t22x","agent":"claude-code","cwd":"/tmp/c","state":"live","status":"blocked","turn":2,"where":"repo / 2"}
        ]}"#;
        let mut wb = HashSet::new();
        wb.insert("t22j".to_string());

        let parsed = parse_hc_ls_json(raw, &wb).unwrap();
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].id, "t22x"); // blocked comes first
        assert_eq!(parsed[1].id, "t22j"); // workbench-managed next
        assert!(parsed[1].managed_by_workbench);
        assert!(!parsed[0].managed_by_workbench);
    }

    #[test]
    fn sanitizes_hc_terminal_names() {
        assert_eq!(sanitize_hc_name("My Repo 1!"), Some("my-repo-1".to_string()));
        assert_eq!(sanitize_hc_name("   "), None);
    }
}
