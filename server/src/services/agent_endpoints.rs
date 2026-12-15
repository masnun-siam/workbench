//! OpenAI-compatible endpoints Workbench owns for agents that take a model choice (opencode).
//!
//! Non-secret parts live in the `agent_endpoints` table; each API key lives in `config.toml`
//! (see `AppConfig::write_agent_endpoint_api_key`) and is never sent to the web. A run picks
//! `<endpoint id>/<model>`, stored in `runs.model`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

#[derive(Debug, Clone, sqlx::FromRow)]
struct Row {
    id: String,
    name: String,
    base_url: String,
    models_json: String,
}

/// An endpoint as the web sees it: the key is only reported as set or unset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EndpointView {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub api_key_set: bool,
}

/// An endpoint with its key, for building a launch.
#[derive(Debug, Clone)]
pub struct ResolvedEndpoint {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub api_key: Option<String>,
}

fn parse_models(json: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(json).unwrap_or_default()
}

/// Lower-case slug used as the endpoint id and as opencode's provider id.
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !id.starts_with('-')
}

/// Environment variable carrying an endpoint's API key into the agent process.
pub fn api_key_env_var(endpoint_id: &str) -> String {
    let upper: String = endpoint_id.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '_' }).collect();
    format!("WORKBENCH_ENDPOINT_{upper}_API_KEY")
}

/// Splits `<endpoint>/<model>` at the first slash (model ids may contain slashes and colons).
pub fn split_model(model: &str) -> Option<(&str, &str)> {
    let (ep, m) = model.split_once('/')?;
    (!ep.is_empty() && !m.is_empty()).then_some((ep, m))
}

pub fn normalize_models(models: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for m in models {
        let m = m.trim().to_string();
        if !m.is_empty() && !out.contains(&m) {
            out.push(m);
        }
    }
    out
}

pub async fn list(pool: &SqlitePool, keys: &BTreeMap<String, String>) -> anyhow::Result<Vec<EndpointView>> {
    let rows: Vec<Row> = sqlx::query_as("SELECT id, name, base_url, models_json FROM agent_endpoints ORDER BY created_at, id")
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| EndpointView {
            api_key_set: keys.get(&r.id).is_some_and(|k| !k.trim().is_empty()),
            models: parse_models(&r.models_json),
            id: r.id,
            name: r.name,
            base_url: r.base_url,
        })
        .collect())
}

pub async fn resolved(pool: &SqlitePool, keys: &BTreeMap<String, String>) -> anyhow::Result<Vec<ResolvedEndpoint>> {
    Ok(list(pool, keys)
        .await?
        .into_iter()
        .map(|e| ResolvedEndpoint {
            api_key: keys.get(&e.id).map(|k| k.trim().to_string()).filter(|k| !k.is_empty()),
            id: e.id,
            name: e.name,
            base_url: e.base_url,
            models: e.models,
        })
        .collect())
}

/// Checks a run's `model` against the engine: engines without model choice reject one, opencode
/// needs a configured `<endpoint>/<model>`. Empty means "the agent's own default".
pub async fn validate_model(pool: &SqlitePool, engine: &str, model: Option<&str>) -> Result<Option<String>, String> {
    let Some(model) = model.map(str::trim).filter(|m| !m.is_empty()) else { return Ok(None) };
    let adapter = crate::services::adapters::require(engine)?;
    if !adapter.capabilities().models {
        return Err(format!("{} does not support choosing a model", adapter.label()));
    }
    let (ep, m) = split_model(model).ok_or_else(|| format!("Invalid model '{model}': expected <endpoint>/<model>"))?;
    let row: Option<(String,)> = sqlx::query_as("SELECT models_json FROM agent_endpoints WHERE id = ?")
        .bind(ep)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let Some((models_json,)) = row else {
        return Err(format!("Unknown endpoint '{ep}'. Add it in Settings first."));
    };
    if !parse_models(&models_json).iter().any(|x| x == m) {
        return Err(format!("Endpoint '{ep}' has no model '{m}'"));
    }
    Ok(Some(model.to_string()))
}

/// The settings' default opencode model if it still names an existing endpoint and model.
pub fn resolve_default<'a>(endpoints: &[ResolvedEndpoint], default: &'a str) -> Option<&'a str> {
    let default = default.trim();
    let (ep, m) = split_model(default)?;
    endpoints.iter().any(|e| e.id == ep && e.models.iter().any(|x| x == m)).then_some(default)
}

/// Clears `opencode_default_model` when its endpoint or model no longer exists.
pub async fn clear_dangling_default(pool: &SqlitePool) -> anyhow::Result<()> {
    let mut settings = crate::db::get_settings(pool).await?;
    if settings.opencode_default_model.trim().is_empty() {
        return Ok(());
    }
    let eps = resolved(pool, &BTreeMap::new()).await?;
    if resolve_default(&eps, &settings.opencode_default_model).is_none() {
        settings.opencode_default_model = String::new();
        crate::db::save_settings(pool, &settings).await?;
    }
    Ok(())
}

/// The opencode (v2) config for the endpoints: one OpenAI-compatible provider each.
/// Carries no secret: a provider names the env var its key is read from.
pub fn opencode_providers(endpoints: &[ResolvedEndpoint]) -> Value {
    let mut providers = serde_json::Map::new();
    for e in endpoints {
        let mut models = serde_json::Map::new();
        for m in &e.models {
            models.insert(m.clone(), json!({ "name": m }));
        }
        providers.insert(
            e.id.clone(),
            json!({
                "name": e.name,
                "env": [api_key_env_var(&e.id)],
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": { "baseURL": e.base_url },
                "models": models,
            }),
        );
    }
    Value::Object(providers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_and_ids() {
        assert_eq!(slugify("  My Ollama (local) "), "my-ollama-local");
        assert!(valid_id("my-ollama"));
        assert!(!valid_id("My"));
        assert!(!valid_id("a/b"));
        assert_eq!(api_key_env_var("my-ollama"), "WORKBENCH_ENDPOINT_MY_OLLAMA_API_KEY");
    }

    #[test]
    fn model_split_keeps_inner_slashes_and_colons() {
        assert_eq!(split_model("ollama/gemma4:31b"), Some(("ollama", "gemma4:31b")));
        assert_eq!(split_model("or/meta/llama-3"), Some(("or", "meta/llama-3")));
        assert_eq!(split_model("nomodel"), None);
        assert_eq!(split_model("/x"), None);
    }

    #[test]
    fn providers_json_has_no_secret() {
        let e = ResolvedEndpoint {
            id: "zz".into(),
            name: "ZZ".into(),
            base_url: "http://127.0.0.1:1/v1".into(),
            models: vec!["yy".into()],
            api_key: Some("sk-secret".into()),
        };
        let v = opencode_providers(&[e]);
        let s = v.to_string();
        assert!(!s.contains("sk-secret"));
        assert_eq!(v["zz"]["settings"]["baseURL"], "http://127.0.0.1:1/v1");
        assert_eq!(v["zz"]["env"][0], "WORKBENCH_ENDPOINT_ZZ_API_KEY");
        assert_eq!(v["zz"]["models"]["yy"]["name"], "yy");
    }

    #[tokio::test]
    async fn validate_model_checks_engine_and_endpoint() {
        let tmp = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        sqlx::query("INSERT INTO agent_endpoints (id, name, base_url, models_json, created_at, updated_at) VALUES ('ep', 'EP', 'http://x/v1', '[\"m1\"]', 'n', 'n')")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(validate_model(&pool, "claude", None).await.unwrap(), None);
        assert!(validate_model(&pool, "claude", Some("ep/m1")).await.is_err());
        assert_eq!(validate_model(&pool, "opencode", Some("ep/m1")).await.unwrap().as_deref(), Some("ep/m1"));
        assert!(validate_model(&pool, "opencode", Some("ep/zzz")).await.is_err());
        assert!(validate_model(&pool, "opencode", Some("nope/m1")).await.is_err());
        assert!(validate_model(&pool, "opencode", Some("bad")).await.is_err());
    }
}
