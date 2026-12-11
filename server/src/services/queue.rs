use std::sync::Arc;

use sqlx::SqlitePool;

use crate::{db, models::RunRecord};

use super::runner::RunManager;

pub fn spawn_queue_scheduler(pool: SqlitePool, runner: Arc<RunManager>) {
    tokio::spawn(async move {
        let notify = Arc::clone(&runner.queue_notify);
        let mut last_reconcile = std::time::Instant::now() - std::time::Duration::from_secs(60);
        loop {
            if last_reconcile.elapsed() >= std::time::Duration::from_secs(15) {
                last_reconcile = std::time::Instant::now();
                if let Err(err) = runner.reconcile_terminals().await {
                    tracing::warn!(error = ?err, "terminal reconcile error");
                }
            }
            if let Err(err) = dispatch_next_eligible(&pool, &runner).await {
                tracing::warn!(error = ?err, "queue scheduler tick error");
            }

            tokio::select! {
                _ = notify.notified() => {}
                _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {}
            }
        }
    });
}

/// Keeps proxy-owner attachments honest: lost proxy panes, drained runs, gone coordinator sessions.
pub fn spawn_proxy_reconciler(state: crate::state::AppState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            if let Err(err) = super::coordinator_proxy::reconcile(&state).await {
                tracing::warn!(error = ?err, "proxy reconcile error");
            }
        }
    });
}

/// Follows every live run's terminal and transcript about once a second, so the Pretty view
/// and the activity spinner keep up with the session.
pub fn spawn_transcript_watcher(runner: Arc<RunManager>) {
    tokio::spawn(async move {
        loop {
            if let Err(err) = runner.sync_live_runs().await {
                tracing::warn!(error = ?err, "transcript watcher tick error");
            }
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        }
    });
}

pub async fn dispatch_next_eligible(
    pool: &SqlitePool,
    runner: &Arc<RunManager>,
) -> anyhow::Result<usize> {
    let settings = db::get_settings(pool).await?;
    let global_cap = settings.max_parallel.max(1);
    let mut started = 0usize;

    loop {
        let active = runner.active_count().await;
        if active >= global_cap {
            break;
        }

        let queued: Vec<RunRecord> = sqlx::query_as(
            "SELECT * FROM runs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 10",
        )
        .fetch_all(pool)
        .await?;

        if queued.is_empty() {
            break;
        }

        let mut picked_id: Option<String> = None;
        for candidate in queued {
            if let Some(batch_id) = candidate.batch_id.as_deref() {
                let batch_cap: Option<(i64,)> =
                    sqlx::query_as("SELECT max_parallel FROM dispatch_batches WHERE id = ?")
                        .bind(batch_id)
                        .fetch_optional(pool)
                        .await?;
                let batch_running: (i64,) = sqlx::query_as(
                    "SELECT COUNT(*) FROM runs WHERE batch_id = ? AND mode NOT IN ('coordinator', 'proxy') AND (status = 'running'
                     OR (status = 'interactive' AND COALESCE(activity, 'working') NOT IN ('done', 'idle')))",
                )
                .bind(batch_id)
                .fetch_one(pool)
                .await?;
                if let Some((cap,)) = batch_cap {
                    if batch_running.0 >= cap.max(1) {
                        continue;
                    }
                }
            }
            picked_id = Some(candidate.id);
            break;
        }

        let Some(run_id) = picked_id else {
            break;
        };

        runner.start_run(&run_id).await?;
        started += 1;
    }

    // Update dispatch_batches statuses from child run states
    let active_batches: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, status FROM dispatch_batches WHERE status IN ('running', 'waiting_for_input')",
    )
    .fetch_all(pool)
    .await?;
    for (batch_id, current_status) in active_batches {
        let counts: Vec<(String, i64)> = sqlx::query_as(
            "SELECT status, COUNT(*) FROM runs WHERE batch_id = ? GROUP BY status",
        )
        .bind(&batch_id)
        .fetch_all(pool)
        .await?;

        let mut queued_or_running = 0i64;
        let mut waiting = 0i64;
        let mut failed = 0i64;
        let mut completed = 0i64;
        let mut cancelled = 0i64;
        for (st, cnt) in counts {
            match st.as_str() {
                "queued" | "running" | "interactive" => queued_or_running += cnt,
                "waiting_for_input" => waiting += cnt,
                "failed" => failed += cnt,
                "completed" => completed += cnt,
                "cancelled" => cancelled += cnt,
                _ => {}
            }
        }

        let next_status = if queued_or_running > 0 {
            "running"
        } else if waiting > 0 {
            "waiting_for_input"
        } else if failed > 0 {
            "failed"
        } else if cancelled > 0 && completed == 0 {
            "cancelled"
        } else {
            "completed"
        };

        if next_status != current_status {
            let _ = sqlx::query("UPDATE dispatch_batches SET status = ? WHERE id = ?")
                .bind(next_status)
                .bind(&batch_id)
                .execute(pool)
                .await;
        }
    }

    Ok(started)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    use tempfile::TempDir;

    #[tokio::test]
    async fn respects_batch_concurrency_cap_query() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("test.db")).await.unwrap();
        let runner = RunManager::new(pool.clone());

        sqlx::query("INSERT INTO dispatch_batches (id, project_id, skill_id, engine, permission_mode, max_parallel, status, created_at) VALUES ('b1', NULL, 'blubird:implement-issue', 'claude', 'plan', 1, 'running', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();

        // Simulate 1 running run already in batch b1
        sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, batch_id, created_at) VALUES ('r1', '/tmp', 't1', 'p1', 'claude', 'headless', 'plan', 'running', 'b1', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, batch_id, created_at) VALUES ('r2', '/tmp', 't2', 'p2', 'claude', 'headless', 'plan', 'queued', 'b1', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();

        let started = dispatch_next_eligible(&pool, &runner).await.unwrap();
        assert_eq!(started, 0);
    }

    #[tokio::test]
    async fn batch_status_tracks_waiting_for_input_and_failed_runs() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("batch.db")).await.unwrap();
        let runner = RunManager::new(pool.clone());

        sqlx::query("INSERT INTO dispatch_batches (id, project_id, skill_id, engine, permission_mode, max_parallel, status, created_at) VALUES ('b_wait', NULL, 'blubird:implement-issue', 'claude', 'plan', 2, 'running', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, batch_id, created_at) VALUES ('rw1', '/tmp', 't1', 'p1', 'claude', 'headless', 'plan', 'waiting_for_input', 'b_wait', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, batch_id, created_at) VALUES ('rw2', '/tmp', 't2', 'p2', 'claude', 'headless', 'plan', 'completed', 'b_wait', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();

        dispatch_next_eligible(&pool, &runner).await.unwrap();
        let (status,): (String,) =
            sqlx::query_as("SELECT status FROM dispatch_batches WHERE id = 'b_wait'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "waiting_for_input");

        // Transition waiting run to failed -> batch becomes failed
        sqlx::query("UPDATE runs SET status = 'failed' WHERE id = 'rw1'")
            .execute(&pool)
            .await
            .unwrap();
        dispatch_next_eligible(&pool, &runner).await.unwrap();
        let (status2,): (String,) =
            sqlx::query_as("SELECT status FROM dispatch_batches WHERE id = 'b_wait'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status2, "failed");

        // Another batch with all completed runs -> completed
        sqlx::query("INSERT INTO dispatch_batches (id, project_id, skill_id, engine, permission_mode, max_parallel, status, created_at) VALUES ('b_ok', NULL, 'blubird:implement-issue', 'claude', 'plan', 2, 'running', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, batch_id, created_at) VALUES ('rok', '/tmp', 't1', 'p1', 'claude', 'headless', 'plan', 'completed', 'b_ok', datetime('now'))")
            .execute(&pool)
            .await
            .unwrap();
        dispatch_next_eligible(&pool, &runner).await.unwrap();
        let (status3,): (String,) =
            sqlx::query_as("SELECT status FROM dispatch_batches WHERE id = 'b_ok'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status3, "completed");
    }
}
