use std::{
    collections::HashSet,
    io::{Read, Write},
    path::PathBuf,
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
    /// Short label shown in the pool ("shell", "claude", "agy").
    pub command_label: String,
    pub labels: Vec<(String, String)>,
}

impl PtyLaunch {
    pub fn for_command(command: &str) -> Self {
        let argv = match command {
            "claude" => vec!["claude", "--permission-mode", "auto"],
            "agy" => vec!["agy", "--mode", "auto"],
            _ => vec![],
        };
        Self {
            argv: argv.into_iter().map(String::from).collect(),
            command_label: if matches!(command, "claude" | "agy") { command.to_string() } else { "shell".to_string() },
            labels: vec![],
        }
    }
}

/// argv that resumes a run's conversation in a terminal, optionally submitting `prompt` first.
pub fn resume_argv(engine: &str, session_id: &str, permission_mode: &str, prompt: Option<&str>) -> Vec<String> {
    use crate::services::adapters::{agy, claude};
    let mut argv: Vec<String> = if engine == "agy" {
        let mut v: Vec<String> = vec!["agy".into(), "--conversation".into(), session_id.into()];
        v.extend(agy::mode_args(permission_mode));
        v
    } else {
        vec![
            "claude".into(),
            "--resume".into(),
            session_id.into(),
            "--permission-mode".into(),
            claude::map_permission_mode(permission_mode).into(),
        ]
    };
    if let Some(p) = prompt.filter(|p| !p.trim().is_empty()) {
        if engine == "agy" {
            argv.push("-i".into());
        }
        argv.push(p.into());
    }
    argv
}

/// argv that starts an interactive session with an initial prompt. Claude gets a fixed
/// `--session-id` so Workbench knows which transcript file to follow.
pub fn interactive_argv(engine: &str, prompt: &str, permission_mode: &str, session_id: Option<&str>) -> Vec<String> {
    use crate::services::adapters::{agy, claude};
    if engine == "agy" {
        let mut v: Vec<String> = vec!["agy".into()];
        v.extend(agy::mode_args(permission_mode));
        v.extend(["-i".into(), prompt.into()]);
        v
    } else {
        let mut argv: Vec<String> = vec![
            "claude".into(),
            "--permission-mode".into(),
            claude::map_permission_mode(permission_mode).into(),
        ];
        if let Some(sid) = session_id {
            argv.push("--session-id".into());
            argv.push(sid.into());
        }
        argv.push(prompt.into());
        argv
    }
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
                        return list;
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
        items
    }

    pub async fn create_session(
        &self,
        cwd: &str,
        command: &str,
        name: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<PtySessionInfo> {
        self.launch(cwd, PtyLaunch::for_command(command), name, cols, rows).await
    }

    pub async fn launch(
        &self,
        cwd: &str,
        launch: PtyLaunch,
        name: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<PtySessionInfo> {
        if let Some(hc) = Self::hc_bin() {
            let mut args = vec![
                "run".to_string(),
                "--bg".to_string(),
                "--no-parent".to_string(),
                "--outlive-parent".to_string(),
                "--label".to_string(),
                "workbench=true".to_string(),
            ];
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
                args.extend(launch.argv.iter().cloned());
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
    fn builds_resume_and_interactive_argv() {
        assert_eq!(
            resume_argv("claude", "sid-1", "accept-edits", None),
            vec!["claude", "--resume", "sid-1", "--permission-mode", "acceptEdits"]
        );
        assert_eq!(
            resume_argv("claude", "sid-1", "auto", Some("go on")),
            vec!["claude", "--resume", "sid-1", "--permission-mode", "auto", "go on"]
        );
        assert_eq!(
            resume_argv("agy", "c-9", "auto", None),
            vec!["agy", "--conversation", "c-9", "--mode", "auto"]
        );
        assert_eq!(
            resume_argv("agy", "c-9", "auto", Some("next")),
            vec!["agy", "--conversation", "c-9", "--mode", "auto", "-i", "next"]
        );
        assert_eq!(
            resume_argv("agy", "c-9", "bypass", None),
            vec!["agy", "--conversation", "c-9", "--mode", "auto", "--dangerously-skip-permissions"]
        );
        assert_eq!(
            interactive_argv("agy", "go", "bypass", None),
            vec!["agy", "--mode", "auto", "--dangerously-skip-permissions", "-i", "go"]
        );
        assert_eq!(
            interactive_argv("claude", "go", "bypass", None),
            vec!["claude", "--permission-mode", "bypassPermissions", "go"]
        );
        assert_eq!(
            interactive_argv("claude", "/blubird:implement-issue 12", "auto", Some("u-1")),
            vec!["claude", "--permission-mode", "auto", "--session-id", "u-1", "/blubird:implement-issue 12"]
        );
        assert_eq!(
            interactive_argv("agy", "hi", "plan", None),
            vec!["agy", "--mode", "plan", "-i", "hi"]
        );
        assert!(PtyLaunch::for_command("shell").argv.is_empty());
        assert_eq!(PtyLaunch::for_command("bogus").command_label, "shell");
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
