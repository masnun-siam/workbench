use std::path::Path;

use chrono::Utc;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};

use crate::models::WorkbenchSettings;

pub async fn init_pool(db_path: &Path) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(std::time::Duration::from_millis(5000))
        .foreign_keys(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await?;

    sqlx::migrate!("./migrations").run(&pool).await?;

    // Mark any leftover running processes from an unclean daemon exit as failed
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE runs SET status = 'failed', finished_at = ? WHERE status = 'running'",
    )
    .bind(&now)
    .execute(&pool)
    .await?;

    Ok(pool)
}

pub async fn get_settings(pool: &SqlitePool) -> anyhow::Result<WorkbenchSettings> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT value_json FROM settings WHERE key = 'app_settings'")
            .fetch_optional(pool)
            .await?;

    if let Some((json_str,)) = row {
        if let Ok(mut parsed) = serde_json::from_str::<WorkbenchSettings>(&json_str) {
            parsed.migrate_legacy();
            return Ok(parsed);
        }
    }

    let defaults = WorkbenchSettings::default();
    save_settings(pool, &defaults).await?;
    Ok(defaults)
}

pub async fn save_settings(
    pool: &SqlitePool,
    settings: &WorkbenchSettings,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    let json_str = serde_json::to_string(settings)?;
    sqlx::query(
        "INSERT INTO settings (key, value_json, updated_at) VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(json_str)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn get_settings_preserves_intentionally_saved_empty_paths() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("settings.db")).await.unwrap();

        let custom = WorkbenchSettings {
            workspace_roots: vec![],
            obsidian_vault_path: String::new(),
            meeting_manager_folder: String::new(),
            default_engine: "agy".to_string(),
            default_permission_mode: "plan".to_string(),
            max_parallel: 3,
            mcp_make_allowlist: vec![],
            jev_enabled: false,
            auto_end_idle_sessions: true,
            auto_end_idle_minutes: 120,
            idle_nudge_enabled: true,
            idle_nudge_minutes: 5,
            idle_nudge_prompt: crate::models::default_idle_nudge_prompt(),
            idle_nudge_prompt_agy: crate::models::default_idle_nudge_prompt_agy(),
            quick_notes_obsidian_inbox: crate::models::default_quick_notes_obsidian_inbox(),
            dictation: crate::models::DictationSettings::default(),
            ..Default::default()
        };
        save_settings(&pool, &custom).await.unwrap();

        let loaded = get_settings(&pool).await.unwrap();
        assert_eq!(loaded.obsidian_vault_path, "");
        assert_eq!(loaded.meeting_manager_folder, "");
        assert!(loaded.workspace_roots.is_empty());
        assert_eq!(loaded.default_engine, "agy");
        assert_eq!(loaded.max_parallel, 3);
    }

    #[tokio::test]
    async fn legacy_opencode_default_model_moves_into_engine_defaults() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("settings.db")).await.unwrap();
        let mut s = WorkbenchSettings::default();
        s.opencode_default_model = " ep/m ".to_string();
        save_settings(&pool, &s).await.unwrap();
        let loaded = get_settings(&pool).await.unwrap();
        assert_eq!(loaded.default_model("opencode"), Some("ep/m"));

        // An existing engine_defaults model wins over the legacy field.
        let mut s = loaded;
        s.engine_defaults.get_mut("opencode").unwrap().model = Some("ep/other".into());
        save_settings(&pool, &s).await.unwrap();
        assert_eq!(get_settings(&pool).await.unwrap().default_model("opencode"), Some("ep/other"));

        // Old stored JSON without the field still loads.
        sqlx::query("UPDATE settings SET value_json = json_remove(value_json, '$.engine_defaults') WHERE key = 'app_settings'")
            .execute(&pool)
            .await
            .unwrap();
        let loaded = get_settings(&pool).await.unwrap();
        assert_eq!(loaded.default_model("opencode"), Some("ep/m"));
    }
}
