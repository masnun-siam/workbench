use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{io::AsyncWriteExt, process::Command};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubIssue {
    pub number: i64,
    pub title: String,
    pub state: String,
    pub url: String,
    pub body: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub labels: Vec<Value>,
    pub assignees: Vec<Value>,
    #[serde(default)]
    pub github_repo: String,
    #[serde(default)]
    pub coordinator_claimed: bool,
    /// Project board memberships: `[{title, status: {name}}]` (needs the read:project scope).
    #[serde(default, rename = "projectItems")]
    pub project_items: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubPr {
    pub number: i64,
    pub title: String,
    pub state: String,
    #[serde(rename = "isDraft")]
    pub is_draft: bool,
    #[serde(rename = "headRefName")]
    pub head_ref_name: String,
    #[serde(rename = "baseRefName")]
    pub base_ref_name: String,
    #[serde(rename = "reviewDecision")]
    pub review_decision: Option<String>,
    pub url: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub author: Option<Value>,
    #[serde(rename = "statusCheckRollup")]
    pub status_check_rollup: Option<Value>,
    #[serde(default)]
    pub additions: Option<i64>,
    #[serde(default)]
    pub deletions: Option<i64>,
    /// MERGEABLE | CONFLICTING | UNKNOWN
    #[serde(default)]
    pub mergeable: Option<String>,
    #[serde(default)]
    pub labels: Option<Value>,
    #[serde(default, rename = "reviewRequests")]
    pub review_requests: Option<Value>,
    #[serde(default, rename = "createdAt")]
    pub created_at: Option<String>,
    #[serde(default)]
    pub github_repo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: String, // "context" | "add" | "del" | "hunk"
    pub old_line: Option<i64>,
    pub new_line: Option<i64>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffHunk {
    pub header: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffFile {
    pub old_path: String,
    pub new_path: String,
    pub status: String, // "modified" | "added" | "deleted" | "renamed"
    pub additions: usize,
    pub deletions: usize,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InlineReviewCommentInput {
    pub path: String,
    pub line: i64,
    pub side: String, // "RIGHT" | "LEFT"
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrDetailResponse {
    pub detail: Value,
    pub diff_files: Vec<DiffFile>,
    pub inline_comments: Vec<Value>,
    pub github_repo: String,
}

pub async fn list_issues(
    github_repo: &str,
    state: &str,
    label: Option<&str>,
    search: Option<&str>,
    limit: u32,
) -> anyhow::Result<Vec<GitHubIssue>> {
    const BASE_FIELDS: &str = "number,title,state,labels,assignees,updatedAt,url,body";
    let run = |fields: String| {
        let mut cmd = Command::new("gh");
        cmd.args([
            "issue",
            "list",
            "--repo",
            github_repo,
            "--state",
            state,
            "--limit",
            &limit.to_string(),
            "--json",
            &fields,
        ]);
        if let Some(lbl) = label.filter(|s| !s.trim().is_empty()) {
            cmd.args(["--label", lbl]);
        }
        if let Some(q) = search.filter(|s| !s.trim().is_empty()) {
            cmd.args(["--search", q]);
        }
        cmd.output()
    };

    // Board status drives the playbook's next step (Backlog → Ready → …); fall back without it
    // when the token lacks the project scope.
    let mut output = run(format!("{BASE_FIELDS},projectItems")).await?;
    if !output.status.success() {
        output = run(BASE_FIELDS.to_string()).await?;
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::bail!("gh issue list failed for {github_repo}: {stderr}");
    }

    let mut issues: Vec<GitHubIssue> = serde_json::from_slice(&output.stdout)?;
    for issue in &mut issues {
        issue.github_repo = github_repo.to_string();
    }
    Ok(issues)
}

/// One issue with its body (`gh issue view`), for the dispatch readiness gate.
pub async fn get_issue(github_repo: &str, number: i64) -> anyhow::Result<GitHubIssue> {
    let output = Command::new("gh")
        .args([
            "issue",
            "view",
            &number.to_string(),
            "--repo",
            github_repo,
            "--json",
            "number,title,state,labels,assignees,updatedAt,url,body",
        ])
        .output()
        .await?;
    if !output.status.success() {
        anyhow::bail!("gh issue view failed for {github_repo}#{number}: {}", String::from_utf8_lossy(&output.stderr));
    }
    let mut issue: GitHubIssue = serde_json::from_slice(&output.stdout)?;
    issue.github_repo = github_repo.to_string();
    Ok(issue)
}

/// One issue for the detail view (`gh issue view`): body, author, milestone, comments and board
/// status. Falls back without `projectItems` when the token lacks the project scope.
pub async fn get_issue_detail(github_repo: &str, number: i64) -> anyhow::Result<Value> {
    const BASE_FIELDS: &str =
        "number,title,state,stateReason,url,body,author,createdAt,updatedAt,closedAt,labels,assignees,milestone,comments";
    let num = number.to_string();
    let run = |fields: String| {
        let mut cmd = Command::new("gh");
        cmd.args(["issue", "view", &num, "--repo", github_repo, "--json", &fields]);
        cmd.output()
    };
    let mut output = run(format!("{BASE_FIELDS},projectItems")).await?;
    if !output.status.success() {
        output = run(BASE_FIELDS.to_string()).await?;
    }
    if !output.status.success() {
        anyhow::bail!("gh issue view failed for {github_repo}#{number}: {}", String::from_utf8_lossy(&output.stderr));
    }
    let mut issue: Value = serde_json::from_slice(&output.stdout)?;
    if let Value::Object(m) = &mut issue {
        m.insert("github_repo".into(), Value::String(github_repo.to_string()));
    }
    Ok(issue)
}

pub async fn list_prs(github_repo: &str, state: &str) -> anyhow::Result<Vec<GitHubPr>> {
    let output = Command::new("gh")
        .args([
            "pr",
            "list",
            "--repo",
            github_repo,
            "--state",
            state,
            "--limit",
            "30",
            "--json",
            "number,title,state,isDraft,headRefName,baseRefName,author,reviewDecision,statusCheckRollup,url,updatedAt,createdAt,additions,deletions,mergeable,labels,reviewRequests",
        ])
        .output()
        .await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::bail!("gh pr list failed for {github_repo}: {stderr}");
    }

    let mut prs: Vec<GitHubPr> = serde_json::from_slice(&output.stdout)?;
    for pr in &mut prs {
        pr.github_repo = github_repo.to_string();
    }
    Ok(prs)
}

/// Lightweight live PR state (no diff or comments): state, draft flag, review decision and CI rollup.
pub async fn get_pr_state(github_repo: &str, pr_number: i64) -> anyhow::Result<Value> {
    let output = Command::new("gh")
        .args([
            "pr",
            "view",
            &pr_number.to_string(),
            "--repo",
            github_repo,
            "--json",
            "state,isDraft,mergedAt,reviewDecision,statusCheckRollup",
        ])
        .output()
        .await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::bail!("gh pr view failed for {github_repo}#{pr_number}: {stderr}");
    }
    Ok(serde_json::from_slice(&output.stdout)?)
}

pub async fn get_pr_detail_and_diff(
    github_repo: &str,
    pr_number: i64,
) -> anyhow::Result<PrDetailResponse> {
    let num_str = pr_number.to_string();
    let detail_fut = Command::new("gh")
        .args([
            "pr",
            "view",
            &num_str,
            "--repo",
            github_repo,
            "--json",
            "number,title,body,state,isDraft,headRefName,baseRefName,headRefOid,author,reviewDecision,statusCheckRollup,files,comments,reviews,url,updatedAt,createdAt,mergeable,mergeStateStatus,additions,deletions,labels,reviewRequests,closingIssuesReferences,commits,isCrossRepository,headRepositoryOwner,mergedAt,closedAt",
        ])
        .output();

    let diff_fut = Command::new("gh")
        .args(["pr", "diff", &num_str, "--repo", github_repo])
        .output();

    let comments_fut = Command::new("gh")
        .args([
            "api",
            &format!("repos/{github_repo}/pulls/{pr_number}/comments"),
            "--paginate",
        ])
        .output();

    let (detail_out, diff_out, comments_out) = tokio::join!(detail_fut, diff_fut, comments_fut);

    let detail_out = detail_out?;
    if !detail_out.status.success() {
        let stderr = String::from_utf8_lossy(&detail_out.stderr);
        anyhow::bail!("gh pr view failed: {stderr}");
    }
    let detail: Value = serde_json::from_slice(&detail_out.stdout)?;

    let diff_files = match diff_out {
        Ok(o) if o.status.success() => parse_unified_diff(&String::from_utf8_lossy(&o.stdout)),
        _ => Vec::new(),
    };

    let inline_comments = match comments_out {
        Ok(o) if o.status.success() => {
            serde_json::from_slice::<Vec<Value>>(&o.stdout).unwrap_or_default()
        }
        _ => Vec::new(),
    };

    Ok(PrDetailResponse {
        detail,
        diff_files,
        inline_comments,
        github_repo: github_repo.to_string(),
    })
}

pub async fn submit_pr_review(
    github_repo: &str,
    pr_number: i64,
    event: &str,
    body: &str,
    comments: Vec<InlineReviewCommentInput>,
) -> anyhow::Result<Value> {
    let normalized_event = match event.to_uppercase().as_str() {
        "APPROVE" => "APPROVE",
        "REQUEST_CHANGES" => "REQUEST_CHANGES",
        _ => "COMMENT",
    };

    let api_comments: Vec<Value> = comments
        .into_iter()
        .filter(|c| !c.body.trim().is_empty() && c.line > 0)
        .map(|c| {
            json!({
                "path": c.path,
                "line": c.line,
                "side": if c.side == "LEFT" { "LEFT" } else { "RIGHT" },
                "body": c.body,
            })
        })
        .collect();

    let payload = json!({
        "event": normalized_event,
        "body": body,
        "comments": api_comments,
    });

    gh_api(
        "POST",
        &format!("repos/{github_repo}/pulls/{pr_number}/reviews"),
        Some(payload),
    )
    .await
    .map_err(|e| anyhow::anyhow!("Failed to submit PR review: {e}"))
}

/// Extract the redirect target URL from a failed `gh api` 301/302/307/308 response.
/// GitHub returns HTTP 307 with `{"message":"Moved Permanently","url":"https://api.github.com/repositories/..."}`
/// when a repository has been renamed or transferred, and `gh api --input -` cannot replay stdin across redirects.
fn extract_redirect_url(stderr: &str, stdout: &str) -> Option<String> {
    let is_redirect = stderr.contains("HTTP 301")
        || stderr.contains("HTTP 302")
        || stderr.contains("HTTP 307")
        || stderr.contains("HTTP 308");
    if !is_redirect {
        return None;
    }
    let val: Value = serde_json::from_str(stdout.trim()).ok()?;
    let url = val.get("url").and_then(Value::as_str)?.trim();
    if url.starts_with("https://") || url.starts_with("http://") {
        Some(url.to_string())
    } else {
        None
    }
}

/// Run `gh api` with an optional JSON body on stdin and return the parsed JSON (or `{ok:true}`).
/// Follows GitHub 301/302/307/308 repo-rename/transfer redirects (up to 3 hops), because
/// `gh api --input -` cannot replay a streamed stdin body across redirects on its own.
async fn gh_api(method: &str, path: &str, body: Option<Value>) -> anyhow::Result<Value> {
    let mut current_path = path.to_string();
    let payload_bytes = body.as_ref().map(|b| b.to_string().into_bytes());

    for hop in 0..=3 {
        let mut args: Vec<String> = vec![
            "api".into(),
            "--method".into(),
            method.into(),
            current_path.clone(),
        ];
        if payload_bytes.is_some() {
            args.push("--input".into());
            args.push("-".into());
        }
        let mut child = Command::new("gh")
            .args(&args)
            .stdin(if payload_bytes.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        if let Some(bytes) = &payload_bytes {
            if let Some(mut stdin) = child.stdin.take() {
                stdin.write_all(bytes).await?;
            }
        }
        let out = child.wait_with_output().await?;
        if out.status.success() {
            return Ok(serde_json::from_slice(&out.stdout).unwrap_or_else(|_| json!({ "ok": true })));
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        if hop < 3 {
            if let Some(next_url) = extract_redirect_url(&stderr, &stdout) {
                if next_url != current_path {
                    current_path = next_url;
                    continue;
                }
            }
        }
        anyhow::bail!("gh api {method} {current_path} failed: {} {}", stderr.trim(), stdout.trim());
    }
    unreachable!()
}

/// The authenticated GitHub user (`gh api user`).
pub async fn viewer() -> anyhow::Result<Value> {
    let v = gh_api("GET", "user", None).await?;
    Ok(json!({ "login": v.get("login").cloned().unwrap_or(Value::Null) }))
}

/// `merge` | `squash` | `rebase`
pub fn normalize_merge_method(method: &str) -> Option<&'static str> {
    match method.trim().to_lowercase().as_str() {
        "merge" => Some("merge"),
        "squash" => Some("squash"),
        "rebase" => Some("rebase"),
        _ => None,
    }
}

/// Merge a PR through the REST API (never touches a local checkout). `expected_head_sha` makes
/// GitHub refuse the merge if new commits landed after the user looked at the PR.
pub async fn merge_pr(
    github_repo: &str,
    pr_number: i64,
    method: &str,
    expected_head_sha: Option<&str>,
    delete_branch: bool,
) -> anyhow::Result<Value> {
    let method = normalize_merge_method(method)
        .ok_or_else(|| anyhow::anyhow!("invalid merge method '{method}'"))?;
    let mut body = json!({ "merge_method": method });
    if let Some(sha) = expected_head_sha.filter(|s| !s.is_empty()) {
        body["sha"] = json!(sha);
    }
    let res = gh_api("PUT", &format!("repos/{github_repo}/pulls/{pr_number}/merge"), Some(body)).await?;
    let mut branch_deleted = false;
    let mut branch_error: Option<String> = None;
    if delete_branch {
        let pr = gh_api("GET", &format!("repos/{github_repo}/pulls/{pr_number}"), None).await?;
        let head_repo = pr.pointer("/head/repo/full_name").and_then(Value::as_str);
        let base_repo = pr.pointer("/base/repo/full_name").and_then(Value::as_str);
        let head_ref = pr.pointer("/head/ref").and_then(Value::as_str);
        let target_repo = base_repo.unwrap_or(github_repo);
        match (head_repo, head_ref) {
            (Some(hr), Some(r)) if hr.eq_ignore_ascii_case(target_repo) => {
                match gh_api("DELETE", &format!("repos/{target_repo}/git/refs/heads/{r}"), None).await {
                    Ok(_) => branch_deleted = true,
                    Err(e) => branch_error = Some(e.to_string()),
                }
            }
            _ => branch_error = Some("head branch is in a fork; not deleted".to_string()),
        }
    }
    Ok(json!({ "merge": res, "branch_deleted": branch_deleted, "branch_error": branch_error }))
}

/// Mark a draft PR ready for review (`ready = true`) or convert it back to a draft.
pub async fn set_pr_ready(github_repo: &str, pr_number: i64, ready: bool) -> anyhow::Result<Value> {
    let num = pr_number.to_string();
    let mut args = vec!["pr", "ready", num.as_str(), "--repo", github_repo];
    if !ready {
        args.push("--undo");
    }
    let out = Command::new("gh").args(&args).output().await?;
    if !out.status.success() {
        anyhow::bail!("gh pr ready failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(json!({ "ok": true, "ready": ready }))
}

/// GitHub's "Update branch": merge the base branch into the PR head.
pub async fn update_pr_branch(github_repo: &str, pr_number: i64) -> anyhow::Result<Value> {
    gh_api("PUT", &format!("repos/{github_repo}/pulls/{pr_number}/update-branch"), Some(json!({}))).await
}

/// Re-run the failed jobs of every failed workflow run on the PR's head commit.
pub async fn rerun_failed_checks(github_repo: &str, pr_number: i64) -> anyhow::Result<Value> {
    let pr = gh_api("GET", &format!("repos/{github_repo}/pulls/{pr_number}"), None).await?;
    let sha = pr
        .pointer("/head/sha")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("PR has no head sha"))?
        .to_string();
    let runs = gh_api(
        "GET",
        &format!("repos/{github_repo}/actions/runs?head_sha={sha}&per_page=100"),
        None,
    )
    .await?;
    let failed: Vec<(i64, String)> = runs
        .get("workflow_runs")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|r| {
                    r.get("status").and_then(Value::as_str) == Some("completed")
                        && matches!(
                            r.get("conclusion").and_then(Value::as_str),
                            Some("failure" | "timed_out" | "cancelled" | "startup_failure")
                        )
                })
                .filter_map(|r| {
                    Some((
                        r.get("id")?.as_i64()?,
                        r.get("name").and_then(Value::as_str).unwrap_or("workflow").to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut rerun = Vec::new();
    let mut errors = Vec::new();
    for (id, name) in failed {
        match gh_api("POST", &format!("repos/{github_repo}/actions/runs/{id}/rerun-failed-jobs"), None).await {
            Ok(_) => rerun.push(name),
            Err(e) => errors.push(format!("{name}: {e}")),
        }
    }
    Ok(json!({ "rerun": rerun, "errors": errors }))
}

/// A plain conversation comment on the PR (not part of a review).
pub async fn post_pr_comment(github_repo: &str, pr_number: i64, body: &str) -> anyhow::Result<Value> {
    gh_api(
        "POST",
        &format!("repos/{github_repo}/issues/{pr_number}/comments"),
        Some(json!({ "body": body })),
    )
    .await
}

/// Reply to an inline review comment thread right away.
pub async fn reply_to_review_comment(
    github_repo: &str,
    pr_number: i64,
    comment_id: i64,
    body: &str,
) -> anyhow::Result<Value> {
    gh_api(
        "POST",
        &format!("repos/{github_repo}/pulls/{pr_number}/comments/{comment_id}/replies"),
        Some(json!({ "body": body })),
    )
    .await
}

pub fn parse_unified_diff(raw: &str) -> Vec<DiffFile> {
    let mut files: Vec<DiffFile> = Vec::new();
    let mut current: Option<DiffFile> = None;
    let mut current_hunk: Option<DiffHunk> = None;
    let mut old_line_no = 0i64;
    let mut new_line_no = 0i64;

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(h) = current_hunk.take() {
                if let Some(f) = current.as_mut() {
                    f.hunks.push(h);
                }
            }
            if let Some(prev) = current.take() {
                files.push(prev);
            }
            let (old_p, new_p) = parse_diff_git_paths(rest);
            current = Some(DiffFile {
                old_path: old_p,
                new_path: new_p,
                status: "modified".to_string(),
                additions: 0,
                deletions: 0,
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(file) = current.as_mut() else {
            continue;
        };

        if line.starts_with("new file mode") {
            file.status = "added".to_string();
        } else if line.starts_with("deleted file mode") {
            file.status = "deleted".to_string();
        } else if line.starts_with("rename from ") {
            file.status = "renamed".to_string();
            file.old_path = line.trim_start_matches("rename from ").to_string();
        } else if line.starts_with("rename to ") {
            file.new_path = line.trim_start_matches("rename to ").to_string();
        } else if let Some(p) = line.strip_prefix("--- ") {
            if p != "/dev/null" {
                file.old_path = p.trim_start_matches("a/").to_string();
            }
        } else if let Some(p) = line.strip_prefix("+++ ") {
            if p != "/dev/null" {
                file.new_path = p.trim_start_matches("b/").to_string();
            }
        } else if line.starts_with("@@ ") {
            if let Some(prev_hunk) = current_hunk.take() {
                file.hunks.push(prev_hunk);
            }
            let (o_start, n_start) = parse_hunk_header(line);
            old_line_no = o_start;
            new_line_no = n_start;
            current_hunk = Some(DiffHunk {
                header: line.to_string(),
                lines: Vec::new(),
            });
        } else if let Some(hunk) = current_hunk.as_mut() {
            if let Some(content) = line.strip_prefix('+') {
                file.additions += 1;
                hunk.lines.push(DiffLine {
                    kind: "add".to_string(),
                    old_line: None,
                    new_line: Some(new_line_no),
                    content: content.to_string(),
                });
                new_line_no += 1;
            } else if let Some(content) = line.strip_prefix('-') {
                file.deletions += 1;
                hunk.lines.push(DiffLine {
                    kind: "del".to_string(),
                    old_line: Some(old_line_no),
                    new_line: None,
                    content: content.to_string(),
                });
                old_line_no += 1;
            } else if line.starts_with('\\') {
                hunk.lines.push(DiffLine {
                    kind: "hunk".to_string(),
                    old_line: None,
                    new_line: None,
                    content: line.to_string(),
                });
            } else {
                let content = line.strip_prefix(' ').unwrap_or(line);
                hunk.lines.push(DiffLine {
                    kind: "context".to_string(),
                    old_line: Some(old_line_no),
                    new_line: Some(new_line_no),
                    content: content.to_string(),
                });
                old_line_no += 1;
                new_line_no += 1;
            }
        }
    }

    if let Some(h) = current_hunk.take() {
        if let Some(f) = current.as_mut() {
            f.hunks.push(h);
        }
    }
    if let Some(last) = current.take() {
        files.push(last);
    }

    files
}

fn parse_diff_git_paths(rest: &str) -> (String, String) {
    let mut parts = rest.splitn(2, " b/");
    let a = parts
        .next()
        .unwrap_or("")
        .trim_start_matches("a/")
        .to_string();
    let b = parts.next().unwrap_or(&a).to_string();
    (a, b)
}

fn parse_hunk_header(line: &str) -> (i64, i64) {
    // Format: @@ -12,7 +14,9 @@ optional context
    let inner = line.trim_start_matches("@@ ");
    let end = inner.find(" @@").unwrap_or(inner.len());
    let range_part = &inner[..end];
    let mut old_start = 1i64;
    let mut new_start = 1i64;
    for tok in range_part.split_whitespace() {
        if let Some(o) = tok.strip_prefix('-') {
            if let Some(n) = o.split(',').next().and_then(|s| s.parse::<i64>().ok()) {
                old_start = n;
            }
        } else if let Some(n_tok) = tok.strip_prefix('+') {
            if let Some(n) = n_tok.split(',').next().and_then(|s| s.parse::<i64>().ok()) {
                new_start = n;
            }
        }
    }
    (old_start, new_start)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectEpicSummary {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub github_repo: String,
    pub updated_at: String,
    pub labels: Vec<String>,
    pub total_children: i64,
    pub completed_children: i64,
    pub open_children: i64,
    pub child_numbers: Vec<i64>,
    pub source: String, // "sub_issues" | "prd_label"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergedPrInfo {
    pub number: i64,
    pub title: String,
    pub head_ref_name: String,
    pub base_ref_name: String,
    pub merged_at: String,
    pub closing_issue_numbers: Vec<i64>,
}

pub async fn list_open_epics(github_repo: &str) -> anyhow::Result<Vec<ProjectEpicSummary>> {
    let mut parts = github_repo.splitn(2, '/');
    let owner = parts.next().unwrap_or("").trim();
    let name = parts.next().unwrap_or("").trim();
    if owner.is_empty() || name.is_empty() {
        return Ok(Vec::new());
    }

    let query = r#"
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issues(first: 50, states: [OPEN], labels: ["epic"], orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        url
        updatedAt
        labels(first: 20) { nodes { name } }
        subIssuesSummary { total completed }
        subIssues(first: 100) { nodes { number state } }
      }
    }
  }
}
"#;

    let out = Command::new("gh")
        .args([
            "api",
            "graphql",
            "-H",
            "GraphQL-Features: sub_issues",
            "-f",
            &format!("query={query}"),
            "-F",
            &format!("owner={owner}"),
            "-F",
            &format!("name={name}"),
        ])
        .output()
        .await?;

    let mut epics: Vec<ProjectEpicSummary> = Vec::new();
    let mut graphql_ok = false;

    if out.status.success() {
        if let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) {
            if let Some(nodes) = val.pointer("/data/repository/issues/nodes").and_then(|v| v.as_array()) {
                graphql_ok = true;
                for n in nodes {
                    let number = n.get("number").and_then(|v| v.as_i64()).unwrap_or(0);
                    if number == 0 {
                        continue;
                    }
                    let title = n.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let url = n.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let updated_at = n.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let labels: Vec<String> = n
                        .pointer("/labels/nodes")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.get("name").and_then(|s| s.as_str()).map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();

                    let total = n
                        .pointer("/subIssuesSummary/total")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let completed = n
                        .pointer("/subIssuesSummary/completed")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let child_numbers: Vec<i64> = n
                        .pointer("/subIssues/nodes")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.get("number").and_then(|num| num.as_i64()))
                                .collect()
                        })
                        .unwrap_or_default();

                    epics.push(ProjectEpicSummary {
                        number,
                        title,
                        url,
                        github_repo: github_repo.to_string(),
                        updated_at,
                        labels,
                        total_children: total,
                        completed_children: completed,
                        open_children: (total - completed).max(0),
                        child_numbers,
                        source: "sub_issues".to_string(),
                    });
                }
            }
        }
    }

    if !graphql_ok {
        // Fallback to gh issue list when GraphQL sub-issues schema is unavailable
        let raw_epics = list_issues(github_repo, "open", Some("epic"), None, 50).await?;
        for e in raw_epics {
            let labels: Vec<String> = e
                .labels
                .iter()
                .filter_map(|l| l.get("name").and_then(|v| v.as_str()).map(str::to_string))
                .collect();
            epics.push(ProjectEpicSummary {
                number: e.number,
                title: e.title,
                url: e.url,
                github_repo: github_repo.to_string(),
                updated_at: e.updated_at,
                labels,
                total_children: 0,
                completed_children: 0,
                open_children: 0,
                child_numbers: Vec::new(),
                source: "prd_label".to_string(),
            });
        }
    }

    // Fallback to prd-* label matching for epics with 0 native sub-issues
    for epic in &mut epics {
        if epic.total_children > 0 {
            continue;
        }
        let Some(prd_label) = epic
            .labels
            .iter()
            .find(|l| l.to_ascii_lowercase().starts_with("prd-"))
            .cloned()
        else {
            continue;
        };
        if let Ok(siblings) = list_issues(github_repo, "all", Some(&prd_label), None, 100).await {
            let mut total = 0i64;
            let mut completed = 0i64;
            let mut nums = Vec::new();
            for s in siblings {
                if s.number == epic.number {
                    continue;
                }
                let is_epic = s.labels.iter().any(|l| {
                    l.get("name")
                        .and_then(|v| v.as_str())
                        .map(|n| n.eq_ignore_ascii_case("epic"))
                        .unwrap_or(false)
                });
                if is_epic {
                    continue;
                }
                total += 1;
                if s.state.eq_ignore_ascii_case("closed") {
                    completed += 1;
                }
                nums.push(s.number);
            }
            if total > 0 {
                epic.total_children = total;
                epic.completed_children = completed;
                epic.open_children = (total - completed).max(0);
                epic.child_numbers = nums;
                epic.source = "prd_label".to_string();
            }
        }
    }

    Ok(epics)
}

pub async fn list_recent_merged_prs(github_repo: &str, limit: u32) -> anyhow::Result<Vec<MergedPrInfo>> {
    let out = Command::new("gh")
        .args([
            "pr",
            "list",
            "--repo",
            github_repo,
            "--state",
            "merged",
            "--limit",
            &limit.to_string(),
            "--json",
            "number,title,headRefName,baseRefName,mergedAt,body,closingIssuesReferences",
        ])
        .output()
        .await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("gh pr list (merged) failed: {}", stderr.trim());
    }

    let raw: Vec<Value> = serde_json::from_slice(&out.stdout)?;
    let mut out_prs = Vec::with_capacity(raw.len());
    for item in raw {
        let number = item.get("number").and_then(|v| v.as_i64()).unwrap_or(0);
        if number == 0 {
            continue;
        }
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let head_ref_name = item.get("headRefName").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let base_ref_name = item.get("baseRefName").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let merged_at = item.get("mergedAt").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let body = item.get("body").and_then(|v| v.as_str()).unwrap_or("");

        let mut issues: Vec<i64> = Vec::new();
        if let Some(arr) = item.get("closingIssuesReferences").and_then(|v| v.as_array()) {
            for r in arr {
                if let Some(num) = r.get("number").and_then(|v| v.as_i64()) {
                    if !issues.contains(&num) {
                        issues.push(num);
                    }
                }
            }
        }
        for num in extract_closing_issue_numbers(&format!("{title}\n{body}")) {
            if !issues.contains(&num) {
                issues.push(num);
            }
        }

        out_prs.push(MergedPrInfo {
            number,
            title,
            head_ref_name,
            base_ref_name,
            merged_at,
            closing_issue_numbers: issues,
        });
    }
    Ok(out_prs)
}

pub fn extract_closing_issue_numbers(text: &str) -> Vec<i64> {
    let mut found = Vec::new();
    let lower = text.to_ascii_lowercase();
    let keywords = [
        "closes", "closed", "close", "fixes", "fixed", "fix", "resolves", "resolved", "resolve",
    ];
    let bytes = lower.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        // Check keyword boundary
        let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if prev_ok {
            if let Some(kw) = keywords.iter().find(|k| bytes[i..].starts_with(k.as_bytes())) {
                let mut j = i + kw.len();
                let next_ok = j < len && !bytes[j].is_ascii_alphanumeric();
                if next_ok {
                    // Skip optional ':' and whitespace
                    while j < len && (bytes[j] == b':' || bytes[j].is_ascii_whitespace()) {
                        j += 1;
                    }
                    if j < len && bytes[j] == b'#' {
                        j += 1;
                        let start = j;
                        while j < len && bytes[j].is_ascii_digit() {
                            j += 1;
                        }
                        if j > start {
                            if let Ok(num) = lower[start..j].parse::<i64>() {
                                if num > 0 && !found.contains(&num) {
                                    found.push(num);
                                }
                            }
                        }
                    }
                    i = j;
                    continue;
                }
            }
        }
        i += 1;
    }
    found
}

pub async fn close_issue(
    github_repo: &str,
    number: i64,
    comment: Option<&str>,
) -> anyhow::Result<()> {
    let mut cmd = Command::new("gh");
    cmd.args([
        "issue",
        "close",
        &number.to_string(),
        "--repo",
        github_repo,
        "--reason",
        "completed",
    ]);
    if let Some(c) = comment.filter(|s| !s.trim().is_empty()) {
        cmd.args(["--comment", c]);
    }
    let out = cmd.output().await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("gh issue close #{number} failed: {}", stderr.trim());
    }
    Ok(())
}

pub async fn create_issue(
    github_repo: &str,
    title: &str,
    body: &str,
    labels: &[String],
) -> anyhow::Result<Value> {
    let mut cmd = Command::new("gh");
    cmd.args([
        "issue",
        "create",
        "--repo",
        github_repo,
        "--title",
        title,
        "--body",
        body,
    ]);
    for l in labels {
        let t = l.trim();
        if !t.is_empty() {
            cmd.args(["--label", t]);
        }
    }
    let out = cmd.output().await?;
    if !out.status.success() {
        anyhow::bail!("gh issue create failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let number = url.rsplit('/').next().and_then(|s| s.parse::<i64>().ok());
    Ok(serde_json::json!({ "ok": true, "url": url, "number": number }))
}

pub async fn comment_issue(github_repo: &str, number: i64, body: &str) -> anyhow::Result<Value> {
    let out = Command::new("gh")
        .args(["issue", "comment", &number.to_string(), "--repo", github_repo, "--body", body])
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!("gh issue comment #{number} failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok(serde_json::json!({ "ok": true, "url": url, "number": number }))
}

pub async fn reopen_issue(github_repo: &str, number: i64, comment: Option<&str>) -> anyhow::Result<Value> {
    let mut cmd = Command::new("gh");
    cmd.args(["issue", "reopen", &number.to_string(), "--repo", github_repo]);
    if let Some(c) = comment.filter(|s| !s.trim().is_empty()) {
        cmd.args(["--comment", c]);
    }
    let out = cmd.output().await?;
    if !out.status.success() {
        anyhow::bail!("gh issue reopen #{number} failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(serde_json::json!({ "ok": true, "number": number, "state": "open" }))
}

pub async fn edit_issue(
    github_repo: &str,
    number: i64,
    title: Option<&str>,
    body: Option<&str>,
    add_labels: &[String],
    remove_labels: &[String],
) -> anyhow::Result<Value> {
    let mut cmd = Command::new("gh");
    cmd.args(["issue", "edit", &number.to_string(), "--repo", github_repo]);
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.args(["--title", t]);
    }
    if let Some(b) = body {
        cmd.args(["--body", b]);
    }
    for l in add_labels {
        let t = l.trim();
        if !t.is_empty() {
            cmd.args(["--add-label", t]);
        }
    }
    for l in remove_labels {
        let t = l.trim();
        if !t.is_empty() {
            cmd.args(["--remove-label", t]);
        }
    }
    let out = cmd.output().await?;
    if !out.status.success() {
        anyhow::bail!("gh issue edit #{number} failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(serde_json::json!({ "ok": true, "number": number }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_closing_issue_numbers_handles_multibyte_chars() {
        let text = "feat: export 🤖 closes #12\nGenerated with 🤖 — fixes: #34 ✅";
        assert_eq!(extract_closing_issue_numbers(text), vec![12, 34]);
    }

    #[test]
    fn normalizes_merge_methods() {
        assert_eq!(normalize_merge_method(" Squash "), Some("squash"));
        assert_eq!(normalize_merge_method("merge"), Some("merge"));
        assert_eq!(normalize_merge_method("REBASE"), Some("rebase"));
        assert_eq!(normalize_merge_method("ff"), None);
    }

    #[test]
    fn extracts_redirect_url_from_307_response() {
        let stderr = "gh: HTTP 307\n";
        let stdout = r#"{"message":"Moved Permanently","url":"https://api.github.com/repositories/1479363893/pulls/345/merge","documentation_url":"https://docs.github.com/rest/guides/best-practices-for-using-the-rest-api#follow-redirects"}"#;
        assert_eq!(
            extract_redirect_url(stderr, stdout).as_deref(),
            Some("https://api.github.com/repositories/1479363893/pulls/345/merge")
        );
        assert_eq!(extract_redirect_url("gh: HTTP 404\n", stdout), None);
        assert_eq!(extract_redirect_url("gh: HTTP 307\n", "not json"), None);
    }

    #[test]
    fn parses_multi_file_unified_diff_with_line_numbers() {
        let raw = r#"diff --git a/src/lib.rs b/src/lib.rs
index 111..222 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -10,3 +10,4 @@ fn demo() {
     let a = 1;
-    let b = 2;
+    let b = 3;
+    let c = 4;
 }
diff --git a/README.md b/README.md
new file mode 100644
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Title
+Body
"#;
        let files = parse_unified_diff(raw);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].new_path, "src/lib.rs");
        assert_eq!(files[0].additions, 2);
        assert_eq!(files[0].deletions, 1);
        assert_eq!(files[0].hunks[0].lines[1].kind, "del");
        assert_eq!(files[0].hunks[0].lines[1].old_line, Some(11));
        assert_eq!(files[0].hunks[0].lines[2].kind, "add");
        assert_eq!(files[0].hunks[0].lines[2].new_line, Some(11));
        assert_eq!(files[1].status, "added");
        assert_eq!(files[1].additions, 2);
    }
}
