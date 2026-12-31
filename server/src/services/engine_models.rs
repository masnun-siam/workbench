//! Models and reasoning efforts a run can pick per engine: the lists behind
//! `GET /api/engines/{engine}/models`, and the validation every create/continue/dispatch/
//! schedule/pinned/settings write goes through.

use std::{
    collections::BTreeMap,
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;

use crate::{models::EngineDefault, services::adapters};

use super::agent_endpoints;

/// How long the `agy models` output is reused (it spawns the CLI and calls the network).
const AGY_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// How long the `opencode models` output is reused (it spawns the CLI and its own server).
const OPENCODE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct EngineModel {
    pub id: String,
    pub label: String,
    /// agy: the id ends with its effort (`gemini-4-neon-high`), so `--effort` is not passed.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub effort_in_id: bool,
}

impl EngineModel {
    fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self { id: id.into(), label: label.into(), effort_in_id: false }
    }
}

/// `GET /api/engines/{engine}/models`.
#[derive(Debug, Clone, Serialize)]
pub struct ModelList {
    pub models: Vec<EngineModel>,
    /// A model id outside `models` is accepted (free text).
    pub custom: bool,
    pub error: Option<String>,
}

static AGY_CACHE: Mutex<Option<(Instant, Vec<EngineModel>)>> = Mutex::new(None);
static OPENCODE_CACHE: Mutex<Option<(Instant, Vec<EngineModel>)>> = Mutex::new(None);

/// Claude Code's aliases (resolved by the CLI to the newest model of each family).
fn claude_models() -> Vec<EngineModel> {
    [("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]
        .into_iter()
        .map(|(id, label)| EngineModel::new(id, label))
        .collect()
}

/// Parses `agy models` stdout: one `<id>\t<display name>` per line; anything else (the
/// "Fetching available models..." banner) is skipped.
pub fn parse_agy_models(stdout: &str) -> Vec<EngineModel> {
    let mut out: Vec<EngineModel> = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        let (id, label) = match line.split_once('\t') {
            Some((id, label)) => (id.trim(), label.trim()),
            None => match line.split_once("  ") {
                Some((id, label)) => (id.trim(), label.trim()),
                None => continue,
            },
        };
        if id.is_empty() || id.contains(char::is_whitespace) || out.iter().any(|m| m.id == id) {
            continue;
        }
        let label = if label.is_empty() { id } else { label };
        let mut m = EngineModel::new(id, label);
        m.effort_in_id = adapters::effort_in_model_id(id);
        out.push(m);
    }
    out
}

async fn run_agy_models() -> Result<Vec<EngineModel>, String> {
    let child = tokio::process::Command::new("agy")
        .arg("models")
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .output();
    let out = tokio::time::timeout(Duration::from_secs(20), child)
        .await
        .map_err(|_| "`agy models` timed out".to_string())?
        .map_err(|e| format!("could not run `agy models`: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("`agy models` failed: {}", err.trim().lines().next().unwrap_or("unknown error")));
    }
    let models = parse_agy_models(&String::from_utf8_lossy(&out.stdout));
    if models.is_empty() {
        return Err("`agy models` listed no models".to_string());
    }
    Ok(models)
}

/// The Antigravity model list, cached for 10 minutes per process; `refresh` bypasses it.
pub async fn agy_models(refresh: bool) -> Result<Vec<EngineModel>, String> {
    if !refresh {
        if let Some((at, models)) = AGY_CACHE.lock().unwrap().as_ref() {
            if at.elapsed() < AGY_CACHE_TTL {
                return Ok(models.clone());
            }
        }
    }
    let models = run_agy_models().await?;
    *AGY_CACHE.lock().unwrap() = Some((Instant::now(), models.clone()));
    Ok(models)
}

/// Parses `opencode models` stdout: one `<provider>/<model>` id per line; blank lines,
/// whitespace and duplicates are skipped.
pub fn parse_opencode_models(stdout: &str) -> Vec<EngineModel> {
    let mut out: Vec<EngineModel> = Vec::new();
    for line in stdout.lines() {
        let id = line.trim();
        if id.is_empty() || id.chars().any(char::is_whitespace) || out.iter().any(|m| m.id == id) {
            continue;
        }
        out.push(EngineModel::new(id, id));
    }
    out
}

async fn run_opencode_models() -> Result<Vec<EngineModel>, String> {
    let child = tokio::process::Command::new("opencode")
        .args(["models", "--standalone"])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .output();
    let out = tokio::time::timeout(Duration::from_secs(20), child)
        .await
        .map_err(|_| "`opencode models` timed out".to_string())?
        .map_err(|e| format!("could not run `opencode models`: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("`opencode models` failed: {}", err.trim().lines().next().unwrap_or("unknown error")));
    }
    let models = parse_opencode_models(&String::from_utf8_lossy(&out.stdout));
    if models.is_empty() {
        return Err("`opencode models` listed no models".to_string());
    }
    Ok(models)
}

/// The models opencode itself offers and is connected to (its own config and auth), cached
/// for 10 minutes per process; `refresh` bypasses it.
pub async fn opencode_models(refresh: bool) -> Result<Vec<EngineModel>, String> {
    if !refresh {
        if let Some((at, models)) = OPENCODE_CACHE.lock().unwrap().as_ref() {
            if at.elapsed() < OPENCODE_CACHE_TTL {
                return Ok(models.clone());
            }
        }
    }
    let models = run_opencode_models().await?;
    *OPENCODE_CACHE.lock().unwrap() = Some((Instant::now(), models.clone()));
    Ok(models)
}

/// Model ids from a parsed `~/.qwen/settings.json`: `modelProviders.*[].id` (label = `name` or
/// the id), then `model.name` when not listed. Never reads base URLs or keys.
pub fn qwen_models_from_settings(settings: &Value) -> Vec<EngineModel> {
    let mut out: Vec<EngineModel> = Vec::new();
    let mut push = |id: &str, label: Option<&str>| {
        let id = id.trim();
        if !id.is_empty() && !out.iter().any(|m| m.id == id) {
            out.push(EngineModel::new(id, label.map(str::trim).filter(|l| !l.is_empty()).unwrap_or(id)));
        }
    };
    if let Some(providers) = settings.get("modelProviders").and_then(Value::as_object) {
        for list in providers.values().filter_map(Value::as_array) {
            for m in list {
                if let Some(id) = m.get("id").and_then(Value::as_str) {
                    push(id, m.get("name").and_then(Value::as_str));
                }
            }
        }
    }
    if let Some(name) = settings.get("model").and_then(|m| m.get("name")).and_then(Value::as_str) {
        push(name, None);
    }
    out
}

fn qwen_models() -> Vec<EngineModel> {
    let Some(path) = dirs::home_dir().map(|h| h.join(".qwen/settings.json")) else { return Vec::new() };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .map(|v| qwen_models_from_settings(&v))
        .unwrap_or_default()
}

/// The models of `engine` for the picker. Failures to list (agy) come back as `error`, not Err.
pub async fn list(pool: &SqlitePool, engine: &str, refresh: bool) -> Result<ModelList, String> {
    let adapter = adapters::require(engine)?;
    let custom = adapter.capabilities().custom_model;
    let (models, error) = match adapters::profiles::base_engine(engine) {
        "claude" => (claude_models(), None),
        "agy" => match agy_models(refresh).await {
            Ok(m) => (m, None),
            Err(e) => (Vec::new(), Some(e)),
        },
        "opencode" => {
            let eps = agent_endpoints::list(pool, &BTreeMap::new()).await.map_err(|e| e.to_string())?;
            let mut models: Vec<EngineModel> = eps
                .iter()
                .flat_map(|e| e.models.iter().map(move |m| format!("{}/{m}", e.id)))
                .map(|id| EngineModel::new(id.clone(), id))
                .collect();
            let (native, error) = match opencode_models(refresh).await {
                Ok(m) => (m, None),
                Err(e) => (Vec::new(), Some(e)),
            };
            for m in native {
                if !models.iter().any(|existing| existing.id == m.id) {
                    models.push(m);
                }
            }
            (models, error)
        }
        "qwen" => (qwen_models(), None),
        _ => (Vec::new(), None),
    };
    Ok(ModelList { models, custom, error })
}

fn trimmed(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

/// Checks a model id for `engine`; `Ok(None)` for empty.
async fn validate_model(pool: &SqlitePool, engine: &str, model: Option<&str>) -> Result<Option<String>, String> {
    let Some(model) = trimmed(model) else { return Ok(None) };
    match engine {
        "opencode" => match agent_endpoints::validate_endpoint_model(pool, model).await {
            Ok(()) => {}
            Err(endpoint_err) => match opencode_models(false).await {
                Ok(models) if models.iter().any(|m| m.id == model) => {}
                Ok(_) => {
                    return Err(format!(
                        "Unknown opencode model '{model}'. Pick one listed by `opencode models` or a Workbench endpoint."
                    ))
                }
                Err(e) => return Err(format!("{endpoint_err} (could not list opencode models: {e})")),
            },
        },
        "agy" => {
            // A list that cannot be fetched must not block a launch: accept.
            if let Ok(models) = agy_models(false).await {
                if !models.iter().any(|m| m.id == model) {
                    return Err(format!("Unknown Antigravity model '{model}'. Pick one of `agy models`."));
                }
            }
        }
        _ => {
            if model.chars().any(char::is_whitespace) {
                return Err(format!("Invalid model '{model}': must not contain whitespace"));
            }
            if model.chars().count() > 200 {
                return Err("Invalid model: at most 200 characters".to_string());
            }
        }
    }
    Ok(Some(model.to_string()))
}

/// Checks an effort against the engine's list; `Ok(None)` for empty.
pub fn validate_effort(engine: &str, effort: Option<&str>) -> Result<Option<String>, String> {
    let Some(effort) = trimmed(effort) else { return Ok(None) };
    let adapter = adapters::require(engine)?;
    let efforts = adapter.capabilities().efforts;
    if !efforts.contains(&effort) {
        return Err(format!("Invalid effort '{effort}' for {engine}: must be one of {}", efforts.join(", ")));
    }
    Ok(Some(effort.to_string()))
}

/// Validates and normalises a (model, effort) choice for `engine`: trims, maps empty to None, and
/// drops an agy effort when the chosen model id already carries one.
pub async fn validate_choice(
    pool: &SqlitePool,
    engine: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    adapters::require(engine)?;
    let model = validate_model(pool, engine, model).await?;
    let mut effort = validate_effort(engine, effort)?;
    if engine == "agy" && model.as_deref().is_some_and(adapters::effort_in_model_id) {
        effort = None;
    }
    Ok((model, effort))
}

/// Validates Settings `engine_defaults`; returns the normalised map (empty entries removed).
pub async fn validate_defaults(
    pool: &SqlitePool,
    defaults: &BTreeMap<String, EngineDefault>,
) -> Result<BTreeMap<String, EngineDefault>, String> {
    let mut out = BTreeMap::new();
    for (engine, d) in defaults {
        let (model, effort) = validate_choice(pool, engine, d.model.as_deref(), d.effort.as_deref())
            .await
            .map_err(|e| format!("engine_defaults.{engine}: {e}"))?;
        if model.is_some() || effort.is_some() {
            out.insert(engine.clone(), EngineDefault { model, effort });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_agy_models_output() {
        let out = "Fetching available models...\n\
                   gemini-4-neon-high\tGemini 4 Neon (High)\n\
                   gemini-pro-orchestrator\tOrchestrator (Carbon)\n\
                   claude-opus-5-5-xhigh\tClaude Opus 5.5 (XHigh)\n\
                   gemini-pro-orchestrator\tdup\n";
        let m = parse_agy_models(out);
        assert_eq!(m.len(), 3);
        assert_eq!(m[0], EngineModel { id: "gemini-4-neon-high".into(), label: "Gemini 4 Neon (High)".into(), effort_in_id: true });
        assert!(!m[1].effort_in_id);
        assert!(m[2].effort_in_id);
        let json = serde_json::to_value(&m[1]).unwrap();
        assert_eq!(json, json!({ "id": "gemini-pro-orchestrator", "label": "Orchestrator (Carbon)" }));
        assert_eq!(serde_json::to_value(&m[0]).unwrap()["effort_in_id"], json!(true));
        assert!(parse_agy_models("Fetching available models...\n").is_empty());
    }

    #[test]
    fn parses_opencode_models_output() {
        let out = "\nopencode-go/deepseek-v4.1-flash\nopencode/free-model\nmasum/Qwen4-35B-A3B\n  \nopencode-go/deepseek-v4.1-flash\nnot a model\n";
        let m = parse_opencode_models(out);
        assert_eq!(
            m,
            vec![
                EngineModel::new("opencode-go/deepseek-v4.1-flash", "opencode-go/deepseek-v4.1-flash"),
                EngineModel::new("opencode/free-model", "opencode/free-model"),
                EngineModel::new("masum/Qwen4-35B-A3B", "masum/Qwen4-35B-A3B"),
            ]
        );
        assert!(parse_opencode_models("").is_empty());
    }

    #[test]
    fn qwen_models_come_from_providers_and_current_model_without_secrets() {
        let s = json!({
            "modelProviders": {
                "openai": [
                    { "id": "qwen3-coder-plus", "name": "Qwen3 Coder", "baseUrl": "http://secret", "envKey": "K" },
                    { "id": "other" }
                ]
            },
            "model": { "name": "qwen3-coder-plus" }
        });
        let m = qwen_models_from_settings(&s);
        assert_eq!(m.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(), [("qwen3-coder-plus", "Qwen3 Coder"), ("other", "other")]);
        assert!(!serde_json::to_string(&m).unwrap().contains("secret"));
        let m = qwen_models_from_settings(&json!({ "model": { "name": "solo" } }));
        assert_eq!(m, vec![EngineModel::new("solo", "solo")]);
        assert!(qwen_models_from_settings(&json!({})).is_empty());
    }

    #[test]
    fn claude_list_is_the_four_aliases_and_serializes_as_documented() {
        let list = ModelList { models: claude_models(), custom: true, error: None };
        assert_eq!(
            serde_json::to_value(&list).unwrap(),
            json!({
                "models": [
                    { "id": "fable", "label": "Fable" },
                    { "id": "opus", "label": "Opus" },
                    { "id": "sonnet", "label": "Sonnet" },
                    { "id": "haiku", "label": "Haiku" }
                ],
                "custom": true,
                "error": null
            })
        );
    }

    #[test]
    fn effort_validation_names_the_valid_values() {
        assert_eq!(validate_effort("claude", Some(" high ")).unwrap().as_deref(), Some("high"));
        assert_eq!(validate_effort("claude", Some("")).unwrap(), None);
        assert_eq!(validate_effort("claude", None).unwrap(), None);
        let e = validate_effort("claude", Some("none")).unwrap_err();
        assert_eq!(e, "Invalid effort 'none' for claude: must be one of low, medium, high, xhigh, max");
        assert!(validate_effort("opencode", Some("max")).unwrap_err().ends_with("low, medium, high"));
        assert!(validate_effort("qwen", Some("none")).is_ok());
        assert!(validate_effort("agy", Some("none")).is_ok());
    }

    async fn pool() -> (tempfile::TempDir, SqlitePool) {
        let tmp = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&tmp.path().join("t.db")).await.unwrap();
        sqlx::query("INSERT INTO agent_endpoints (id, name, base_url, models_json, created_at, updated_at) VALUES ('ep', 'EP', 'http://x/v1', '[\"m1\"]', 'n', 'n')")
            .execute(&pool)
            .await
            .unwrap();
        (tmp, pool)
    }

    #[tokio::test]
    async fn choice_validation_per_engine() {
        let (_t, pool) = pool().await;
        // claude / qwen: free text, no whitespace, <= 200.
        assert_eq!(validate_choice(&pool, "claude", Some(" opus "), Some("low")).await.unwrap(), (Some("opus".into()), Some("low".into())));
        assert_eq!(validate_choice(&pool, "qwen", Some("anything-1"), None).await.unwrap(), (Some("anything-1".into()), None));
        assert_eq!(validate_choice(&pool, "claude", Some("  "), Some(" ")).await.unwrap(), (None, None));
        assert!(validate_choice(&pool, "claude", Some("two words"), None).await.is_err());
        assert!(validate_choice(&pool, "qwen", Some(&"x".repeat(201)), None).await.is_err());
        // Previously rejected: engines without model choice now accept one.
        assert!(validate_choice(&pool, "claude", Some("ep/m1"), None).await.is_ok());
        // opencode: configured endpoint model.
        assert_eq!(validate_choice(&pool, "opencode", Some("ep/m1"), Some("medium")).await.unwrap(), (Some("ep/m1".into()), Some("medium".into())));
        assert!(validate_choice(&pool, "opencode", Some("ep/zzz"), None).await.is_err());
        assert!(validate_choice(&pool, "opencode", Some("bad"), None).await.is_err());
        // effort errors.
        let e = validate_choice(&pool, "opencode", None, Some("xhigh")).await.unwrap_err();
        assert!(e.starts_with("Invalid effort 'xhigh' for opencode"));
        assert!(validate_choice(&pool, "bogus", None, None).await.is_err());
    }

    #[tokio::test]
    async fn opencode_accepts_models_listed_by_its_cli() {
        let (_t, pool) = pool().await;
        *OPENCODE_CACHE.lock().unwrap() = Some((
            Instant::now(),
            parse_opencode_models("opencode-go/deepseek-v4.1-flash\nmasum/Qwen4-35B-A3B\n"),
        ));
        assert_eq!(
            validate_choice(&pool, "opencode", Some("opencode-go/deepseek-v4.1-flash"), Some("high")).await.unwrap(),
            (Some("opencode-go/deepseek-v4.1-flash".into()), Some("high".into()))
        );
        assert_eq!(
            validate_choice(&pool, "opencode", Some("ep/m1"), None).await.unwrap(),
            (Some("ep/m1".into()), None)
        );
        assert!(validate_choice(&pool, "opencode", Some("opencode-go/nope"), None).await.is_err());
    }

    #[tokio::test]
    async fn agy_effort_dropped_when_model_id_carries_one() {
        let (_t, pool) = pool().await;
        // Seed the cache so no CLI is spawned.
        *AGY_CACHE.lock().unwrap() = Some((Instant::now(), parse_agy_models("m-high\tM (High)\nplain\tPlain\n")));
        assert_eq!(validate_choice(&pool, "agy", Some("m-high"), Some("low")).await.unwrap(), (Some("m-high".into()), None));
        assert_eq!(validate_choice(&pool, "agy", Some("plain"), Some("low")).await.unwrap(), (Some("plain".into()), Some("low".into())));
        assert!(validate_choice(&pool, "agy", Some("nope"), None).await.is_err());
        *AGY_CACHE.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn defaults_validation_drops_empty_entries() {
        let (_t, pool) = pool().await;
        let mut d = BTreeMap::new();
        d.insert("claude".to_string(), EngineDefault { model: Some("opus".into()), effort: Some("high".into()) });
        d.insert("qwen".to_string(), EngineDefault { model: Some("".into()), effort: None });
        let v = validate_defaults(&pool, &d).await.unwrap();
        assert_eq!(v.len(), 1);
        d.insert("claude".to_string(), EngineDefault { model: None, effort: Some("bogus".into()) });
        let e = validate_defaults(&pool, &d).await.unwrap_err();
        assert!(e.starts_with("engine_defaults.claude: Invalid effort 'bogus'"));
    }
}
