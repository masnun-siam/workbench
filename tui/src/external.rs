//! Programs that take over the terminal for a while: `hc attach` and the editor.
use std::{io::Write, path::PathBuf, process::Stdio, time::Duration};

use crossterm::{
    event::{DisableBracketedPaste, EnableBracketedPaste},
    execute,
};
use reqwest::Method;
use serde_json::json;
use tokio::process::Command;

use crate::{
    api::{Api, enc},
    model::Note,
};

/// What to tell the user afterwards, and whether it is bad news.
type Outcome = anyhow::Result<Option<(String, bool)>>;

/// Undoes what the last program may have left on (mouse reporting, colours), then turns on
/// bracketed paste.
pub fn enter() {
    let mut out = std::io::stdout();
    let _ = out.write_all(b"\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[0m");
    let _ = execute!(out, EnableBracketedPaste);
}

pub fn leave() {
    let _ = execute!(std::io::stdout(), DisableBracketedPaste);
}

/// Same lookup as the daemon (`PtyManager::hc_bin`).
fn hc_bin() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("WORKBENCH_HC_BIN").filter(|p| !p.is_empty()) {
        return Some(p.into());
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|d| d.join("hc"))
        .chain(dirs::home_dir().map(|h| h.join(".local/bin/hc")))
        .find(|p| p.is_file())
}

pub async fn attach(id: &str) -> Outcome {
    let hc = hc_bin().ok_or_else(|| anyhow::anyhow!("hc is not installed here"))?;
    // The attached program owns the whole screen, so this is the only moment to say how to leave.
    let mut tty = std::io::stdout();
    let _ = write!(
        tty,
        "\x1b[2J\x1b[HCtrl+\\ returns to wb.\r\nThe terminal keeps running.\r\n"
    );
    let _ = tty.flush();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let out = Command::new(hc)
        .args(["attach", "--history", "200", id])
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?
        .wait_with_output()
        .await?;
    if out.status.success() {
        return Ok(None);
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let why = err
        .lines()
        .rfind(|l| !l.trim().is_empty())
        .unwrap_or("the terminal closed");
    Ok(Some((format!("{id}: {why}"), true)))
}

/// Edits a note's body in `$VISUAL` / `$EDITOR`. The text is never lost: if it cannot be saved,
/// its file stays and the message says where.
pub async fn edit(api: &Api, note: &Note) -> Outcome {
    let file = tempfile::Builder::new()
        .prefix("wb-note-")
        .suffix(".md")
        .tempfile()?;
    std::fs::write(file.path(), &note.body)?;
    let editor = ["VISUAL", "EDITOR"]
        .iter()
        .find_map(|v| std::env::var(v).ok().filter(|e| !e.trim().is_empty()));
    let editor = editor.unwrap_or_else(|| "vi".into());
    // Through sh, as git does: the variable may carry arguments.
    let status = Command::new("sh")
        .arg("-c")
        .arg(format!("{editor} \"$1\""))
        .arg("sh")
        .arg(file.path())
        .kill_on_drop(true)
        .status()
        .await?;
    let body = std::fs::read_to_string(file.path())?;
    if body == note.body {
        return Ok(Some(("Note unchanged".into(), false)));
    }
    let path = format!("/api/quick-notes/{}", enc(&note.id));
    let problem = if !status.success() {
        Some("the editor failed".to_string())
    } else {
        match api
            .get(&path)
            .await
            .map(|v| serde_json::from_value::<Note>(v).unwrap_or_default())
        {
            Err(e) => Some(e.to_string()),
            Ok(now) if now.updated_at != note.updated_at => {
                Some("the note was changed elsewhere".into())
            }
            Ok(_) => api
                .call(Method::PATCH, &path, Some(json!({ "body": body })))
                .await
                .err()
                .map(|e| e.to_string()),
        }
    };
    match problem {
        None => Ok(Some(("Note saved".into(), false))),
        Some(p) => {
            let (_, kept) = file.keep()?;
            Ok(Some((
                format!("Not saved: {p}. Your text: {}", kept.display()),
                true,
            )))
        }
    }
}
