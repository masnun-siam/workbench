use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    error::{AppError, AppResult},
    models::SkillInfo,
    routes::jev::{route_question, to_resp, MAX_OPTIONS},
    services::{
        jev,
        plugin_update::{self, PluginStatus},
    },
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct SkillSummary {
    pub id: String,
    pub name: String,
    pub namespace: String,
    pub command: String,
    pub description: String,
    pub argument_hint: String,
    pub category: String,
    pub source_path: String,
}

impl From<&SkillInfo> for SkillSummary {
    fn from(s: &SkillInfo) -> Self {
        Self {
            id: s.id.clone(),
            name: s.name.clone(),
            namespace: s.namespace.clone(),
            command: s.command.clone(),
            description: s.description.clone(),
            argument_hint: s.argument_hint.clone(),
            category: s.category.clone(),
            source_path: s.source_path.clone(),
        }
    }
}

pub async fn list_skills(State(state): State<AppState>) -> AppResult<Json<Vec<SkillSummary>>> {
    let skills = state.get_skills();
    Ok(Json(skills.iter().map(SkillSummary::from).collect()))
}

pub async fn get_skill(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<SkillInfo>> {
    let skills = state.get_skills();
    let found = skills
        .into_iter()
        .find(|s| s.id == id || s.name == id)
        .ok_or_else(|| AppError::NotFound(format!("Skill '{id}' not found")))?;
    Ok(Json(found))
}

pub async fn refresh_skills(State(state): State<AppState>) -> AppResult<Json<Vec<SkillSummary>>> {
    let refreshed = state.refresh_skills();
    Ok(Json(refreshed.iter().map(SkillSummary::from).collect()))
}

/// Which blubird plugin version the catalog (and the Flows playbook check) is reading.
pub async fn skills_meta() -> AppResult<Json<serde_json::Value>> {
    let home = dirs::home_dir().unwrap_or_default();
    let cache = home.join(".claude/plugins/cache/agentic-workflow/blubird");
    let latest = crate::services::skills::pick_latest_semver_dir(&cache);
    let version = latest
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().trim_start_matches('v').to_string());
    let playbook = latest.as_ref().map(|p| p.join("PLAYBOOK.md")).filter(|p| p.is_file());
    Ok(Json(serde_json::json!({
        "blubird_version": version,
        "playbook_path": playbook.map(|p| p.to_string_lossy().to_string()),
    })))
}

#[derive(Debug, Deserialize)]
pub struct PluginStatusQuery {
    /// Pull the marketplace now instead of reusing a recent check.
    #[serde(default)]
    pub force: bool,
}

/// The globally installed blubird version against the marketplace's latest.
pub async fn blubird_plugin_status(Query(q): Query<PluginStatusQuery>) -> AppResult<Json<PluginStatus>> {
    plugin_update::status(q.force).await.map(Json).map_err(AppError::BadGateway)
}

/// Updates the global blubird install, then re-reads the skill catalog.
pub async fn update_blubird_plugin(State(state): State<AppState>) -> AppResult<Json<PluginStatus>> {
    let status = plugin_update::update().await.map_err(AppError::BadGateway)?;
    state.refresh_skills();
    Ok(Json(status))
}

#[derive(Debug, Deserialize)]
pub struct SuggestReq {
    pub text: String,
    #[allow(dead_code)]
    pub project_id: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SkillSuggestion {
    pub id: String,
    pub name: String,
    pub command: String,
    pub p: f64,
}

#[derive(Debug, Serialize, Default)]
pub struct SuggestResp {
    pub suggestions: Vec<SkillSuggestion>,
}

/// The skills offered to jev (capped), as (id, "name: short description").
pub fn skill_options(skills: &[SkillInfo]) -> Vec<(String, String)> {
    skills
        .iter()
        .take(MAX_OPTIONS)
        .map(|s| {
            let d: String = s.description.chars().take(120).collect();
            (s.id.clone(), format!("{}: {}", s.name, d))
        })
        .collect()
}

/// Maps the top-3 probabilities back to skills; unknown ids are dropped.
pub fn suggestions_from(top: &[crate::routes::jev::Prob], skills: &[SkillInfo]) -> Vec<SkillSuggestion> {
    top.iter()
        .filter_map(|t| {
            let s = skills.iter().find(|s| s.id == t.id)?;
            Some(SkillSuggestion { id: s.id.clone(), name: s.name.clone(), command: s.command.clone(), p: t.p })
        })
        .collect()
}

/// Top skills for a free-text goal. Advisory: empty on any jev failure.
pub async fn suggest_skills(State(state): State<AppState>, Json(req): Json<SuggestReq>) -> AppResult<Json<SuggestResp>> {
    let text = req.text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::BadRequest("text is required".to_string()));
    }
    let skills: Vec<SkillInfo> = state.get_skills().into_iter().take(MAX_OPTIONS).collect();
    if skills.is_empty() {
        return Ok(Json(SuggestResp::default()));
    }
    let q = json!({"skill": route_question(
        "Which skill best does what the user wants to do? Pick none if no skill clearly fits.",
        &skill_options(&skills),
    )});
    match jev::eval(&state.pool, "skills.suggest", json!({"user_goal": text}), q, 3600).await {
        Ok(a) => {
            let r = to_resp(&a, "skill");
            Ok(Json(SuggestResp { suggestions: suggestions_from(&r.probabilities, &skills) }))
        }
        Err(_) => Ok(Json(SuggestResp::default())),
    }
}

#[cfg(test)]
mod suggest_tests {
    use super::*;
    use crate::routes::jev::Prob;

    fn sk(id: &str) -> SkillInfo {
        SkillInfo {
            id: id.into(),
            name: id.into(),
            namespace: "n".into(),
            command: format!("/{id}"),
            description: "d".into(),
            argument_hint: String::new(),
            category: "c".into(),
            source_path: String::new(),
            body: String::new(),
        }
    }

    #[test]
    fn maps_known_ids_only() {
        let skills = vec![sk("a"), sk("b")];
        let top = vec![Prob { id: "b".into(), p: 0.6 }, Prob { id: "zz".into(), p: 0.3 }];
        let s = suggestions_from(&top, &skills);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "b");
        assert_eq!(skill_options(&skills)[0].1, "a: d");
    }
}
