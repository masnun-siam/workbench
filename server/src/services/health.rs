use tokio::process::Command;

use crate::models::CliToolStatus;

pub async fn check_cli_tools() -> Vec<CliToolStatus> {
    let tools = ["claude", "agy", "hc", "gh", "slackcli", "obsidian", "vibexp", "tsk", "jev", "ketch"];
    let mut handles = Vec::with_capacity(tools.len());

    for name in tools {
        handles.push(tokio::spawn(async move { probe_tool(name).await }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    out
}

async fn probe_tool(name: &str) -> CliToolStatus {
    let which_out = Command::new("which").arg(name).output().await;
    let path = match which_out {
        Ok(o) if o.status.success() => {
            let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if p.is_empty() {
                None
            } else {
                Some(p)
            }
        }
        _ => None,
    };

    if path.is_none() {
        return CliToolStatus {
            name: name.to_string(),
            available: false,
            path: None,
            version: None,
        };
    }

    let ver_flag = if name == "obsidian" { "--help" } else { "--version" };
    let version = Command::new(name)
        .arg(ver_flag)
        .output()
        .await
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty() && name != "obsidian");

    CliToolStatus {
        name: name.to_string(),
        available: true,
        path,
        version,
    }
}
