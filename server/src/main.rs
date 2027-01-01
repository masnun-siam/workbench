mod config;
mod db;
mod error;
mod mcp;
mod models;
mod routes;
mod services;
mod state;

use clap::Parser;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use crate::{
    config::{AppConfig, CliArgs},
    services::queue,
    state::AppState,
};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "workbench_server=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let args = CliArgs::parse();
    let cfg = AppConfig::load(args)?;

    if cfg.bearer_token.is_some() {
        if let Some(ref config_path) = cfg.config_path {
            tracing::info!(
                "Bearer token auth active ({})",
                config_path.display()
            );
        } else {
            tracing::info!("Bearer token auth active (explicit --auth-token)");
        }
    }

    let pool = db::init_pool(&cfg.db_path).await?;
    let state = AppState::new(cfg.clone(), pool.clone());
    if let Ok(settings) = db::get_settings(&pool).await {
        services::slack::set_slack_workspace(&settings.slack_workspace);
    }

    // FR-18: scrub the auth token from Make job logs left from before masking.
    if let Some(token) = cfg.bearer_token.clone() {
        let state_dir = services::make::state_dir_for(&cfg.db_path);
        tokio::task::spawn_blocking(move || services::make::sweep_logs(&state_dir, &token));
    }

    {
        let pool = pool.clone();
        tokio::spawn(async move {
            loop {
                services::jev::prune(&pool).await;
                tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
            }
        });
    }
    services::hosts::load_view(&pool).await;
    services::transfer::fail_interrupted(&pool).await;
    services::hosts::spawn_monitor(pool.clone());
    services::agent_usage::spawn_usage_loop();
    services::run_health::spawn_run_health_loop(pool.clone());
    services::auto_end::spawn_auto_end_loop(pool.clone(), state.runner.clone());
    services::idle_nudge::spawn_idle_nudge_loop(pool.clone(), state.runner.clone());
    services::attention::spawn_attention_loop(state.clone());
    services::scheduler::spawn_scheduler_loop(state.clone());
    services::hermes::spawn_sync_loop(state.clone());
    services::vault_rag::spawn_vault_rag_loop(state.clone());
    queue::spawn_queue_scheduler(pool.clone(), state.runner.clone());
    queue::spawn_transcript_watcher(state.runner.clone());
    tokio::spawn(async move {
        services::transcript::backfill_agy_tool_result_images(&pool).await;
    });
    queue::spawn_proxy_reconciler(state.clone());
    queue::spawn_proxy_relay(state.clone());

    let app = routes::build_router(state.clone());
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!("Workbench daemon listening on http://{addr}");

    // Run terminals live in hc and outlive the daemon; stop the supervised Hermes server cleanly.
    let shutdown_hermes = state.hermes.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            tracing::info!("Shutting down");
            shutdown_hermes.stop().await;
        })
        .await?;

    Ok(())
}
