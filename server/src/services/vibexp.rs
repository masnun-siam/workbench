//! VibeXP access through the official `vibexp` CLI: reads, plus creating a project for a repo.
//!
//! VibeXP is the team's knowledge base (memories, artifacts, blueprints, prompts, feeds); it has
//! no task concept. Scope follows the vibexp plugin's resolve-scope reference: a repo maps to a
//! VibeXP project by its `git_url`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VibexpStatus {
    pub authenticated: bool,
    pub id: Option<String>,
    pub name: Option<String>,
    pub email: Option<String>,
    pub raw: String,
}

/// Entity kinds this module may list or read. Anything else is refused: the CLI also writes.
pub const KINDS: &[&str] = &["memory", "artifact", "blueprint", "prompt", "feed"];

async fn run_json(args: &[String]) -> anyhow::Result<Value> {
    let mut full = args.to_vec();
    full.extend(["--format".to_string(), "json".to_string()]);
    let out = Command::new("vibexp").args(&full).output().await?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        anyhow::bail!(
            "vibexp {} failed: {} {}",
            args.first().map(String::as_str).unwrap_or(""),
            String::from_utf8_lossy(&out.stderr).trim(),
            stdout.trim()
        );
    }
    parse_json_loose(&stdout)
}

/// The CLI prints paging hints on stderr, but be lenient about any prefix before the JSON.
pub fn parse_json_loose(s: &str) -> anyhow::Result<Value> {
    let t = s.trim();
    if t.is_empty() {
        return Ok(Value::Null);
    }
    let start = t.find(['{', '[']).unwrap_or(0);
    Ok(serde_json::from_str(&t[start..])?)
}

pub async fn status() -> VibexpStatus {
    let out = Command::new("vibexp").args(["whoami", "--format", "json"]).output().await;
    match out {
        Ok(o) if o.status.success() => {
            let raw = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let g = |k: &str| val.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
                let (id, name, email) = (g("id"), g("name"), g("email"));
                return VibexpStatus { authenticated: id.is_some() || email.is_some(), id, name, email, raw };
            }
            // Plain-text fallback: "<id>\t<name>\t<email>".
            let line = raw.lines().find(|l| !l.trim_start().starts_with("ID")).unwrap_or("");
            let cols: Vec<&str> = line.split_whitespace().collect();
            VibexpStatus {
                authenticated: !cols.is_empty(),
                id: cols.first().map(|s| s.to_string()),
                name: cols.get(1).map(|s| s.to_string()),
                email: cols.get(2).map(|s| s.to_string()),
                raw,
            }
        }
        Ok(o) => VibexpStatus {
            authenticated: false,
            id: None,
            name: None,
            email: None,
            raw: String::from_utf8_lossy(&o.stderr).trim().to_string(),
        },
        Err(e) => VibexpStatus { authenticated: false, id: None, name: None, email: None, raw: e.to_string() },
    }
}

/// Pulls the array out of a CLI list response (`{"memories":[...]}`, `{"data":{"prompts":[...]}}`)
/// into `{items, page, total_pages, total_count}`.
pub fn normalize_list(v: &Value, key: &str) -> Value {
    let body = if v.get(key).is_none() { v.get("data").unwrap_or(v) } else { v };
    let items = body.get(key).cloned().unwrap_or_else(|| json!([]));
    json!({
        "items": items,
        "page": body.get("page").cloned().unwrap_or(json!(1)),
        "total_pages": body.get("total_pages").cloned().unwrap_or(json!(1)),
        "total_count": body.get("total_count").cloned().unwrap_or(Value::Null),
    })
}

fn scope_args(team: &str, project: Option<&str>) -> Vec<String> {
    let mut a = vec!["--team".to_string(), team.to_string()];
    if let Some(p) = project.map(str::trim).filter(|s| !s.is_empty()) {
        a.push("--project".to_string());
        a.push(p.to_string());
    }
    a
}

pub async fn teams() -> anyhow::Result<Value> {
    let v = run_json(&["team".into(), "list".into()]).await?;
    Ok(normalize_list(&v, "teams"))
}

pub async fn projects(team: &str) -> anyhow::Result<Value> {
    let mut args = vec!["project".to_string(), "list".to_string()];
    args.extend(scope_args(team, None));
    let v = run_json(&args).await?;
    Ok(normalize_list(&v, "projects"))
}

pub fn list_args(kind: &str, team: &str, project: Option<&str>, page: u32, limit: u32) -> anyhow::Result<Vec<String>> {
    if !KINDS.contains(&kind) {
        anyhow::bail!("unknown VibeXP kind '{kind}'");
    }
    let mut args = vec![kind.to_string(), "list".to_string()];
    args.extend(scope_args(team, project));
    if kind != "feed" {
        args.extend(["--page".to_string(), page.max(1).to_string(), "--limit".to_string(), limit.clamp(1, 100).to_string()]);
    }
    Ok(args)
}

pub async fn list(kind: &str, team: &str, project: Option<&str>, page: u32, limit: u32) -> anyhow::Result<Value> {
    let v = run_json(&list_args(kind, team, project, page, limit)?).await?;
    let key = match kind {
        "memory" => "memories",
        "artifact" => "artifacts",
        "blueprint" => "blueprints",
        "prompt" => "prompts",
        _ => "feeds",
    };
    Ok(normalize_list(&v, key))
}

pub async fn get(kind: &str, team: &str, project: Option<&str>, id: &str) -> anyhow::Result<Value> {
    if !KINDS.contains(&kind) || kind == "feed" {
        anyhow::bail!("cannot get VibeXP kind '{kind}'");
    }
    let mut args = vec![kind.to_string(), "get".to_string(), id.to_string(), "--show-relations".to_string()];
    args.extend(scope_args(team, project));
    run_json(&args).await
}

pub async fn feed_items(team: &str, feed: &str) -> anyhow::Result<Value> {
    let mut args = vec!["feed".to_string(), "items".to_string(), "--feed".to_string(), feed.to_string()];
    args.extend(scope_args(team, None));
    let v = run_json(&args).await?;
    Ok(normalize_list(&v, "items"))
}

pub async fn search(team: &str, project: Option<&str>, q: &str, kind: Option<&str>, limit: u32) -> anyhow::Result<Value> {
    let mut args = vec!["search".to_string(), q.to_string()];
    args.extend(scope_args(team, project));
    if let Some(k) = kind.filter(|k| matches!(*k, "prompts" | "artifacts" | "blueprints" | "memories")) {
        args.extend(["--type".to_string(), k.to_string()]);
    }
    args.extend(["--limit".to_string(), limit.clamp(1, 100).to_string()]);
    let v = run_json(&args).await?;
    Ok(normalize_list(&v, "results"))
}

/// `https://github.com/Owner/Repo.git`, `git@github.com:owner/repo` → `owner/repo`.
pub fn normalize_git_url(url: &str) -> Option<String> {
    let u = url.trim().trim_end_matches('/').trim_end_matches(".git");
    let tail = if let Some(rest) = u.split_once("github.com").map(|(_, r)| r) {
        rest.trim_start_matches([':', '/'])
    } else {
        u
    };
    let parts: Vec<&str> = tail.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() >= 2 {
        Some(format!("{}/{}", parts[parts.len() - 2], parts[parts.len() - 1]).to_lowercase())
    } else {
        None
    }
}

/// A VibeXP project slug from a repo name: lowercase, runs of other characters become one `-`.
pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(100).collect::<String>().trim_end_matches('-').to_string()
}

/// The project id in a create response (`{"id"}`, `{"data":{"id"}}` or `{"project":{"id"}}`).
pub fn created_id(v: &Value) -> Option<String> {
    [v, &v["data"], &v["project"], &v["data"]["project"]]
        .iter()
        .find_map(|o| o.get("id").and_then(Value::as_str).map(str::to_string))
}

/// Creates a VibeXP project whose `git_url` points at `github_repo` (owner/repo). The CLI has no
/// `project create`, so this calls the REST endpoint through `vibexp api`.
pub async fn create_project(team_id: &str, name: &str, github_repo: &str) -> anyhow::Result<String> {
    use tokio::io::AsyncWriteExt;
    let repo_name = github_repo.rsplit('/').next().unwrap_or(github_repo);
    let slug = slugify(repo_name);
    if slug.is_empty() || team_id.contains('/') {
        anyhow::bail!("cannot derive a VibeXP project from '{github_repo}'");
    }
    let body = json!({ "name": name, "slug": slug, "git_url": format!("https://github.com/{github_repo}") });
    let mut child = Command::new("vibexp")
        .args(["api", "POST", &format!("/api/v1/{team_id}/projects"), "--input", "-", "--format", "json"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(body.to_string().as_bytes()).await?;
    }
    let out = child.wait_with_output().await?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        anyhow::bail!("vibexp project create failed: {} {}", String::from_utf8_lossy(&out.stderr).trim(), stdout.trim());
    }
    created_id(&parse_json_loose(&stdout)?).ok_or_else(|| anyhow::anyhow!("vibexp project create returned no id: {}", stdout.trim()))
}

/// Finds the (team_id, project_id) whose project `git_url` matches `github_repo` (owner/repo).
pub async fn resolve_scope(github_repo: &str) -> anyhow::Result<Option<(String, String)>> {
    let want = github_repo.trim().to_lowercase();
    let teams = teams().await?;
    for t in teams["items"].as_array().cloned().unwrap_or_default() {
        let Some(tid) = t.get("id").and_then(|v| v.as_str()) else { continue };
        let Ok(projs) = projects(tid).await else { continue };
        for p in projs["items"].as_array().cloned().unwrap_or_default() {
            let url = p.get("git_url").and_then(|v| v.as_str()).unwrap_or("");
            if normalize_git_url(url).as_deref() == Some(want.as_str()) {
                if let Some(pid) = p.get("id").and_then(|v| v.as_str()) {
                    return Ok(Some((tid.to_string(), pid.to_string())));
                }
            }
        }
    }
    Ok(None)
}

async fn run_json_stdin(args: &[String], body: &str) -> anyhow::Result<Value> {
    use tokio::io::AsyncWriteExt;
    let mut full = args.to_vec();
    full.extend(["--format".to_string(), "json".to_string()]);
    let mut child = Command::new("vibexp")
        .args(&full)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(body.as_bytes()).await?;
    }
    let out = child.wait_with_output().await?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        anyhow::bail!(
            "vibexp {} failed: {} {}",
            args.first().map(String::as_str).unwrap_or(""),
            String::from_utf8_lossy(&out.stderr).trim(),
            stdout.trim()
        );
    }
    parse_json_loose(&stdout)
}

pub async fn write_memory(
    id: Option<&str>,
    team: &str,
    project: Option<&str>,
    title: Option<&str>,
    body: &str,
    labels: &[String],
) -> anyhow::Result<Value> {
    let mut args = match id {
        Some(existing_id) => vec!["memory".into(), "update".into(), existing_id.to_string()],
        None => vec!["memory".into(), "create".into()],
    };
    args.extend(scope_args(team, project));
    args.extend(["--body-file".into(), "-".into()]);
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        args.extend(["--title".into(), t.to_string()]);
    }
    for l in labels {
        let trimmed = l.trim();
        if !trimmed.is_empty() {
            args.extend(["--label".into(), trimmed.to_string()]);
        }
    }
    run_json_stdin(&args, body).await
}

pub async fn write_artifact(
    update: bool,
    slug: &str,
    team: &str,
    project: Option<&str>,
    title: Option<&str>,
    description: Option<&str>,
    body: &str,
    labels: &[String],
) -> anyhow::Result<Value> {
    let sub = if update { "update" } else { "create" };
    let mut args = vec!["artifact".into(), sub.into(), slug.to_string()];
    args.extend(scope_args(team, project));
    args.extend(["--body-file".into(), "-".into()]);
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        args.extend(["--title".into(), t.to_string()]);
    }
    if let Some(d) = description.map(str::trim).filter(|s| !s.is_empty()) {
        args.extend(["--description".into(), d.to_string()]);
    }
    for l in labels {
        let trimmed = l.trim();
        if !trimmed.is_empty() {
            args.extend(["--label".into(), trimmed.to_string()]);
        }
    }
    run_json_stdin(&args, body).await
}

pub async fn post_feed_item(
    team: &str,
    project: Option<&str>,
    feed: &str,
    title: &str,
    body: &str,
) -> anyhow::Result<Value> {
    let mut args = vec![
        "feed".into(),
        "post".into(),
        "--feed".into(),
        feed.to_string(),
        "--title".into(),
        title.to_string(),
        "--body-file".into(),
        "-".into(),
    ];
    args.extend(scope_args(team, project));
    run_json_stdin(&args, body).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_git_urls() {
        assert_eq!(normalize_git_url("https://github.com/Blu/Bop-BD.git").as_deref(), Some("blu/bop-bd"));
        assert_eq!(normalize_git_url("git@github.com:blu/bop-bd").as_deref(), Some("blu/bop-bd"));
        assert_eq!(normalize_git_url("blu/bop-bd").as_deref(), Some("blu/bop-bd"));
        assert_eq!(normalize_git_url(""), None);
    }

    #[test]
    fn slugifies_repo_names() {
        assert_eq!(slugify("Bop-BD"), "bop-bd");
        assert_eq!(slugify("my_repo.js"), "my-repo-js");
        assert_eq!(slugify("--x--"), "x");
        assert_eq!(slugify("__"), "");
    }

    #[test]
    fn reads_created_id() {
        assert_eq!(created_id(&json!({"id":"a"})).as_deref(), Some("a"));
        assert_eq!(created_id(&json!({"data":{"id":"b"}})).as_deref(), Some("b"));
        assert_eq!(created_id(&json!({"status":"ok"})), None);
    }

    #[test]
    fn normalizes_list_shapes() {
        let mem = json!({"memories":[{"id":"1"}],"page":1,"total_pages":9,"total_count":9});
        let n = normalize_list(&mem, "memories");
        assert_eq!(n["items"][0]["id"], "1");
        assert_eq!(n["total_pages"], 9);
        let pr = json!({"data":{"prompts":[{"slug":"a"}],"page":2,"total_pages":3},"status":"success"});
        let n = normalize_list(&pr, "prompts");
        assert_eq!(n["items"][0]["slug"], "a");
        assert_eq!(n["page"], 2);
    }

    #[test]
    fn list_args_refuse_unknown_kinds() {
        assert!(list_args("relations", "t", None, 1, 10).is_err());
        assert_eq!(
            list_args("memory", "t", Some("p"), 0, 500).unwrap(),
            vec!["memory", "list", "--team", "t", "--project", "p", "--page", "1", "--limit", "100"]
        );
        assert_eq!(list_args("feed", "t", None, 1, 10).unwrap(), vec!["feed", "list", "--team", "t"]);
    }

    #[test]
    fn parses_json_after_noise() {
        assert_eq!(parse_json_loose("note\n{\"a\":1}").unwrap()["a"], 1);
        assert!(parse_json_loose("").unwrap().is_null());
    }
}
