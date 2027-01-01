use std::sync::{Arc, RwLock};

use sqlx::SqlitePool;

use crate::{
    config::AppConfig,
    models::SkillInfo,
    services::{
        attention::AttentionHub, frontdoor::FrontdoorManager, hermes::HermesManager,
        local_stt::LocalModels, pty::PtyManager, runner::RunManager, skills, slack::SlackService, vault_rag::VaultRag,
    },
};

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub pool: SqlitePool,
    pub runner: Arc<RunManager>,
    pub pty: Arc<PtyManager>,
    pub slack: Arc<SlackService>,
    pub frontdoor: Arc<FrontdoorManager>,
    pub hermes: Arc<HermesManager>,
    pub attention: Arc<AttentionHub>,
    pub vault_rag: Arc<VaultRag>,
    pub local_stt: Arc<LocalModels>,
    pub skills_cache: Arc<RwLock<Vec<SkillInfo>>>,
}

impl AppState {
    pub fn new(config: AppConfig, pool: SqlitePool) -> Self {
        let runner = RunManager::new(pool.clone());
        let pty = PtyManager::new();
        runner.set_pty(Arc::clone(&pty));
        runner.set_config(config.clone());
        let slack = SlackService::new();
        let local_stt = Arc::new(LocalModels::new(config.models_dir()));
        let initial_skills = skills::discover_skills();
        Self {
            config,
            pool,
            runner,
            pty,
            slack,
            frontdoor: FrontdoorManager::new(),
            hermes: HermesManager::new(),
            attention: AttentionHub::new(),
            vault_rag: VaultRag::new(),
            local_stt,
            skills_cache: Arc::new(RwLock::new(initial_skills)),
        }
    }

    pub fn refresh_skills(&self) -> Vec<SkillInfo> {
        let fresh = skills::discover_skills();
        if let Ok(mut guard) = self.skills_cache.write() {
            *guard = fresh.clone();
        }
        fresh
    }

    pub fn get_skills(&self) -> Vec<SkillInfo> {
        self.skills_cache
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}
