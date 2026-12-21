//! A stand-in `hc` for tests (installed per test thread through `pty::TEST_HC`, so other tests keep their own hc). It answers `machine ls`, `ls`, `run`,
//! `exec` (runs the command on this machine), `file write|read`, `kill` and `rm`, and logs every
//! call. Tests set what it reports by writing `machines.json` / `ls.json` in [`dir`] and hold
//! [`lock`] so they do not interleave.

use std::{
    path::PathBuf,
    sync::OnceLock,
};

const SCRIPT: &str = r#"#!/bin/sh
D="@DIR@"
echo "$*" >> "$D/calls.log"
case "$1" in
  machine) if [ -f "$D/machines.json" ]; then cat "$D/machines.json"; else echo '{"machines":[]}'; fi ;;
  ls) if [ -f "$D/ls.json" ]; then cat "$D/ls.json"; else echo '{"machines":[],"terminals":[]}'; fi ;;
  run) echo '{"address":"testbox/t7"}' ;;
  exec)
    shift
    while [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done
    shift
    exec "$@" ;;
  file)
    # file write --on NAME PATH   |   file read --on NAME PATH
    if [ "$2" = "write" ]; then mkdir -p "$(dirname "$5")" && cat > "$5"; else cat "$5"; fi ;;
  kill|rm) exit 0 ;;
  *) echo "stub hc: unsupported: $*" >&2; exit 2 ;;
esac
"#;

/// A stand-in `ssh`: skips `-o X` options and the target, runs the command string locally.
const SSH_SCRIPT: &str = r#"#!/bin/sh
D="@DIR@"
while [ "$1" = "-o" ]; do shift; shift; done  # options come in pairs
echo "ssh $1" >> "$D/calls.log"
shift
exec sh -c "$*"
"#;

struct Installed {
    dir: PathBuf,
    _tmp: tempfile::TempDir,
}

fn installed() -> &'static Installed {
    static I: OnceLock<Installed> = OnceLock::new();
    I.get_or_init(|| {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().expect("stub dir");
        let dir = tmp.path().to_path_buf();
        let bin = dir.join("hc");
        std::fs::write(&bin, SCRIPT.replace("@DIR@", &dir.to_string_lossy())).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ssh = dir.join("ssh");
        std::fs::write(&ssh, SSH_SCRIPT.replace("@DIR@", &dir.to_string_lossy())).unwrap();
        std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
        Installed { dir, _tmp: tmp }
    })
}

/// Holds the stub for one test: serialises users of its shared state files and points this
/// thread's `hc_bin()` at it until dropped.
pub struct Guard(#[allow(dead_code)] tokio::sync::MutexGuard<'static, ()>);

impl Drop for Guard {
    fn drop(&mut self) {
        crate::services::pty::TEST_HC.with(|c| *c.borrow_mut() = None);
        crate::services::transfer::TEST_SSH.with(|c| *c.borrow_mut() = None);
    }
}

/// Takes the stub (resets its state) and routes this test thread's hc calls to it.
pub async fn lock() -> Guard {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    let g = L.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
    let d = dir();
    for f in ["calls.log", "machines.json", "ls.json"] {
        let _ = std::fs::remove_file(d.join(f));
    }
    let bin = d.join("hc");
    crate::services::pty::TEST_HC.with(|c| *c.borrow_mut() = Some(bin));
    crate::services::transfer::TEST_SSH.with(|c| *c.borrow_mut() = Some(d.join("ssh")));
    Guard(g)
}

pub fn dir() -> PathBuf {
    installed().dir.clone()
}

/// What the stub's `hc ls --json` / `hc machine ls --json` report.
pub fn set_machines(name: &str, id: &str, state: &str) {
    let d = dir();
    std::fs::write(
        d.join("machines.json"),
        serde_json::json!({ "machines": [{ "id": id, "name": name, "state": state }] }).to_string(),
    )
    .unwrap();
    std::fs::write(
        d.join("ls.json"),
        serde_json::json!({ "machines": [{ "name": name, "state": state }], "terminals": [] }).to_string(),
    )
    .unwrap();
}

pub fn calls() -> Vec<String> {
    std::fs::read_to_string(dir().join("calls.log")).unwrap_or_default().lines().map(String::from).collect()
}
