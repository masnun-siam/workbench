use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    error::{AppError, AppResult},
    models::ProjectRecord,
    services::{
        github::{self, InlineReviewCommentInput, PrDetailResponse},
        pr_jev, projects,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct PrRepoQuery {
    pub repo: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SubmitPrReviewReq {
    pub repo: Option<String>,
    pub event: String, // "APPROVE" | "REQUEST_CHANGES" | "COMMENT"
    pub body: String,
    pub comments: Option<Vec<InlineReviewCommentInput>>,
    /// Replies to existing inline threads, posted right after the review is created.
    pub replies: Option<Vec<ReplyInput>>,
}

#[derive(Debug, Deserialize)]
pub struct ReplyInput {
    pub comment_id: i64,
    pub body: String,
}

#[derive(Debug, Deserialize)]
pub struct MergePrReq {
    pub repo: Option<String>,
    pub method: String,
    pub expected_head_sha: Option<String>,
    #[serde(default)]
    pub delete_branch: bool,
}

#[derive(Debug, Deserialize)]
pub struct ReadyPrReq {
    pub repo: Option<String>,
    pub ready: bool,
}

#[derive(Debug, Deserialize)]
pub struct RepoOnlyReq {
    pub repo: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BodyReq {
    pub repo: Option<String>,
    pub body: String,
}

pub(crate) async fn resolve_github_repo(
    state: &AppState,
    project_id: &str,
    explicit_repo: Option<&str>,
) -> AppResult<String> {
    if let Some(r) = explicit_repo.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        return Ok(r.to_string());
    }
    let proj: ProjectRecord = sqlx::query_as("SELECT * FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Project not found".to_string()))?;

    if let Some(gh) = proj
        .github_repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(gh.to_string());
    }
    if let Some(rj) = proj.repos_json.as_deref() {
        if let Some((slug, _)) = projects::extract_product_repos(rj).into_iter().next() {
            return Ok(slug);
        }
    }
    Err(AppError::BadRequest(
        "Project has no GitHub repository configured".to_string(),
    ))
}

#[derive(Debug, Deserialize)]
pub struct TriageReq {
    pub prs: Vec<pr_jev::TriagePrInput>,
}

/// jev review priority per PR. Fails soft: an empty map when jev is unavailable.
pub async fn triage_prs(
    State(state): State<AppState>,
    Path(_project_id): Path<String>,
    Json(req): Json<TriageReq>,
) -> AppResult<Json<std::collections::HashMap<String, pr_jev::PrPriority>>> {
    Ok(Json(pr_jev::triage(&state.pool, req.prs).await))
}

#[derive(Debug, Deserialize)]
pub struct CommentKindsReq {
    pub comments: Vec<pr_jev::CommentInput>,
}

/// jev classification of review/issue comments. Fails soft: an empty map.
pub async fn comment_kinds(
    State(state): State<AppState>,
    Path((_project_id, _pr_number)): Path<(String, i64)>,
    Json(req): Json<CommentKindsReq>,
) -> AppResult<Json<std::collections::HashMap<String, pr_jev::CommentKind>>> {
    Ok(Json(pr_jev::classify_comments(&state.pool, req.comments).await))
}

/// jev pick of the most fitting agent action. `null` when unsure or jev is unavailable.
pub async fn suggest_agent(
    State(state): State<AppState>,
    Path((_project_id, _pr_number)): Path<(String, i64)>,
    Json(req): Json<pr_jev::AgentSuggestInput>,
) -> AppResult<Json<Option<pr_jev::CommentKind>>> {
    Ok(Json(pr_jev::suggest_agent(&state.pool, &req).await))
}

pub async fn get_pr_detail(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Query(q): Query<PrRepoQuery>,
) -> AppResult<Json<PrDetailResponse>> {
    if pr_number <= 0 {
        return Err(AppError::BadRequest("PR number must be positive".to_string()));
    }
    let repo = resolve_github_repo(&state, &project_id, q.repo.as_deref()).await?;
    let detail = github::get_pr_detail_and_diff(&repo, pr_number)
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.contains("Could not resolve to a PullRequest") || msg.contains("HTTP 404") {
                AppError::NotFound(msg)
            } else {
                AppError::BadGateway(msg)
            }
        })?;
    Ok(Json(detail))
}

/// One issue with its comments, for the Projects & Issues detail drawer.
pub async fn get_issue_detail(
    State(state): State<AppState>,
    Path((project_id, number)): Path<(String, i64)>,
    Query(q): Query<PrRepoQuery>,
) -> AppResult<Json<Value>> {
    if number <= 0 {
        return Err(AppError::BadRequest("Issue number must be positive".to_string()));
    }
    let repo = resolve_github_repo(&state, &project_id, q.repo.as_deref()).await?;
    let issue = github::get_issue_detail(&repo, number).await.map_err(|e| {
        let msg = e.to_string();
        if msg.contains("Could not resolve to an issue") || msg.contains("HTTP 404") {
            AppError::NotFound(msg)
        } else {
            AppError::BadGateway(msg)
        }
    })?;
    Ok(Json(issue))
}

pub async fn submit_pr_review(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<SubmitPrReviewReq>,
) -> AppResult<Json<Value>> {
    if pr_number <= 0 {
        return Err(AppError::BadRequest("PR number must be positive".to_string()));
    }
    let upper = req.event.trim().to_uppercase();
    if !matches!(upper.as_str(), "APPROVE" | "REQUEST_CHANGES" | "COMMENT") {
        return Err(AppError::BadRequest(format!(
            "Invalid review event '{}': must be APPROVE, REQUEST_CHANGES, or COMMENT",
            req.event
        )));
    }
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    let res = github::submit_pr_review(
        &repo,
        pr_number,
        &upper,
        &req.body,
        req.comments.unwrap_or_default(),
    )
    .await
    .map_err(|e| AppError::BadGateway(e.to_string()))?;
    let mut reply_errors = Vec::new();
    let mut replies_posted = 0usize;
    for r in req.replies.unwrap_or_default() {
        if r.body.trim().is_empty() || r.comment_id <= 0 {
            continue;
        }
        match github::reply_to_review_comment(&repo, pr_number, r.comment_id, r.body.trim()).await {
            Ok(_) => replies_posted += 1,
            Err(e) => reply_errors.push(e.to_string()),
        }
    }
    Ok(Json(serde_json::json!({
        "review": res,
        "replies_posted": replies_posted,
        "reply_errors": reply_errors,
    })))
}

fn check_pr_number(pr_number: i64) -> AppResult<()> {
    if pr_number <= 0 {
        return Err(AppError::BadRequest("PR number must be positive".to_string()));
    }
    Ok(())
}

fn gateway(e: anyhow::Error) -> AppError {
    AppError::BadGateway(e.to_string())
}

pub async fn merge_pr(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<MergePrReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    if github::normalize_merge_method(&req.method).is_none() {
        return Err(AppError::BadRequest(format!(
            "Invalid merge method '{}': must be merge, squash, or rebase",
            req.method
        )));
    }
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    let res = github::merge_pr(
        &repo,
        pr_number,
        &req.method,
        req.expected_head_sha.as_deref(),
        req.delete_branch,
    )
    .await
    .map_err(gateway)?;
    Ok(Json(res))
}

pub async fn set_pr_ready(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<ReadyPrReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    Ok(Json(github::set_pr_ready(&repo, pr_number, req.ready).await.map_err(gateway)?))
}

pub async fn update_pr_branch(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<RepoOnlyReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    Ok(Json(github::update_pr_branch(&repo, pr_number).await.map_err(gateway)?))
}

pub async fn rerun_failed_checks(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<RepoOnlyReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    Ok(Json(github::rerun_failed_checks(&repo, pr_number).await.map_err(gateway)?))
}

pub async fn post_pr_comment(
    State(state): State<AppState>,
    Path((project_id, pr_number)): Path<(String, i64)>,
    Json(req): Json<BodyReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    if req.body.trim().is_empty() {
        return Err(AppError::BadRequest("Comment cannot be empty".to_string()));
    }
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    Ok(Json(
        github::post_pr_comment(&repo, pr_number, req.body.trim()).await.map_err(gateway)?,
    ))
}

pub async fn reply_pr_comment(
    State(state): State<AppState>,
    Path((project_id, pr_number, comment_id)): Path<(String, i64, i64)>,
    Json(req): Json<BodyReq>,
) -> AppResult<Json<Value>> {
    check_pr_number(pr_number)?;
    if comment_id <= 0 {
        return Err(AppError::BadRequest("Comment id must be positive".to_string()));
    }
    if req.body.trim().is_empty() {
        return Err(AppError::BadRequest("Reply cannot be empty".to_string()));
    }
    let repo = resolve_github_repo(&state, &project_id, req.repo.as_deref()).await?;
    Ok(Json(
        github::reply_to_review_comment(&repo, pr_number, comment_id, req.body.trim())
            .await
            .map_err(gateway)?,
    ))
}

pub async fn github_viewer() -> AppResult<Json<Value>> {
    Ok(Json(github::viewer().await.map_err(gateway)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use tempfile::TempDir;

    use crate::{config::AppConfig, db};

    #[tokio::test]
    async fn resolve_github_repo_ignores_whitespace_only_github_repo() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("prs.db");
        let pool = db::init_pool(&db_path).await.unwrap();
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 14173,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: None,
        };
        let state = AppState::new(cfg, pool);

        sqlx::query(
            "INSERT INTO projects (id, name, path, kind, github_repo, repos_json, discovered_auto, pinned, created_at)
             VALUES ('p_blank', 'blank', '/tmp/blank', 'repo', '   ', NULL, 0, 0, datetime('now'))",
        )
        .execute(&state.pool)
        .await
        .unwrap();

        let err = resolve_github_repo(&state, "p_blank", None)
            .await
            .unwrap_err();
        assert_eq!(
            err.into_response().status(),
            axum::http::StatusCode::BAD_REQUEST
        );

        sqlx::query(
            "INSERT INTO projects (id, name, path, kind, github_repo, repos_json, discovered_auto, pinned, created_at)
             VALUES ('p_docs', 'docs', '/tmp/docs', 'product_docs', '   ', '{\"repos\":[{\"github\":\"org/api\"}]}', 0, 0, datetime('now'))",
        )
        .execute(&state.pool)
        .await
        .unwrap();

        let resolved = resolve_github_repo(&state, "p_docs", None).await.unwrap();
        assert_eq!(resolved, "org/api");
    }

    async fn test_state(name: &str) -> (TempDir, AppState) {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join(name);
        let pool = db::init_pool(&db_path).await.unwrap();
        let cfg = AppConfig {
            host: "127.0.0.1".to_string(),
            port: 14173,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: None,
        };
        (tmp, AppState::new(cfg, pool))
    }

    #[tokio::test]
    async fn merge_rejects_unknown_method_before_calling_github() {
        let (_tmp, state) = test_state("merge.db").await;
        let err = merge_pr(
            State(state),
            Path(("p_any".to_string(), 7)),
            Json(MergePrReq {
                repo: Some("org/api".to_string()),
                method: "fast-forward".to_string(),
                expected_head_sha: None,
                delete_branch: false,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), axum::http::StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn pr_actions_reject_non_positive_numbers_and_empty_bodies() {
        let (_tmp, state) = test_state("actions.db").await;
        let err = post_pr_comment(
            State(state.clone()),
            Path(("p".to_string(), 3)),
            Json(BodyReq { repo: Some("org/api".to_string()), body: "   ".to_string() }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), axum::http::StatusCode::BAD_REQUEST);

        let err = reply_pr_comment(
            State(state.clone()),
            Path(("p".to_string(), 3, 0)),
            Json(BodyReq { repo: Some("org/api".to_string()), body: "ok".to_string() }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), axum::http::StatusCode::BAD_REQUEST);

        let err = update_pr_branch(
            State(state),
            Path(("p".to_string(), 0)),
            Json(RepoOnlyReq { repo: Some("org/api".to_string()) }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), axum::http::StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn runs_can_be_filtered_by_repo_and_pr_number() {
        use crate::routes::runs::{list_runs, ListRunsQuery};
        let (_tmp, state) = test_state("runs.db").await;
        for (id, repo, pr) in [
            ("a", "org/api", Some(5)),
            ("b", "org/api", Some(6)),
            ("c", "org/web", Some(5)),
            ("d", "org/api", None),
        ] {
            sqlx::query(
                "INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, github_repo, pr_number, created_at)
                 VALUES (?, '/tmp', 't', 'p', 'claude', 'interactive', 'plan', 'completed', ?, ?, datetime('now'))",
            )
            .bind(id)
            .bind(repo)
            .bind(pr)
            .execute(&state.pool)
            .await
            .unwrap();
        }
        let q = |repo: Option<&str>, pr: Option<i64>, has_pr: Option<bool>| ListRunsQuery {
            status: None,
            limit: None,
            github_repo: repo.map(String::from),
            pr_number: pr,
            has_pr,
            host: None,
        };
        let ids = |rows: Vec<crate::models::RunRecord>| {
            let mut v: Vec<String> = rows.into_iter().map(|r| r.id).collect();
            v.sort();
            v
        };
        let Json(rows) = list_runs(State(state.clone()), Query(q(Some("org/api"), Some(5), None))).await.unwrap();
        assert_eq!(ids(rows), vec!["a"]);
        let Json(rows) = list_runs(State(state.clone()), Query(q(Some("org/api"), None, Some(true)))).await.unwrap();
        assert_eq!(ids(rows), vec!["a", "b"]);
        let Json(rows) = list_runs(State(state), Query(q(None, None, None))).await.unwrap();
        assert_eq!(rows.len(), 4);
    }
}
