//! jev-backed intent routing: pick the best option for a natural-language query.

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    services::jev,
    state::AppState,
};

pub const MAX_OPTIONS: usize = 250;
/// Name of the escape option ("none of these").
pub const NONE_ID: &str = "none";

#[derive(Debug, Deserialize)]
pub struct RouteOption {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RouteReq {
    pub query: String,
    pub options: Vec<RouteOption>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Prob {
    pub id: String,
    pub p: f64,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct RouteResp {
    /// Best option id, or null when jev picked `none` or is unavailable.
    pub id: Option<String>,
    pub confidence: f64,
    pub probabilities: Vec<Prob>,
}

/// Top `n` option probabilities (escape option excluded), highest first.
pub fn top_probs(probs: &Value, n: usize) -> Vec<Prob> {
    let mut v: Vec<Prob> = probs
        .as_object()
        .map(|m| {
            m.iter()
                .filter(|(k, _)| k.as_str() != NONE_ID)
                .filter_map(|(k, p)| {
                    Some(Prob {
                        id: k.clone(),
                        p: p.as_f64()?,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort_by(|a, b| b.p.partial_cmp(&a.p).unwrap_or(std::cmp::Ordering::Equal));
    v.truncate(n);
    v
}

/// Builds the jev choice question; the escape option is added last.
pub fn route_question(instructions: &str, options: &[(String, String)]) -> Value {
    let mut opts: Vec<(&str, Option<&str>)> = options
        .iter()
        .map(|(id, d)| {
            (
                id.as_str(),
                if d.is_empty() { None } else { Some(d.as_str()) },
            )
        })
        .collect();
    opts.push((NONE_ID, Some("None of the other options fits")));
    jev::choice(instructions, &opts)
}

/// Maps a choice answer to a response; a `none` pick yields no id.
pub fn to_resp(answers: &jev::Answers, qid: &str) -> RouteResp {
    let probabilities = answers
        .probabilities(qid)
        .map(|p| top_probs(&p, 3))
        .unwrap_or_default();
    match answers.choice(qid) {
        Some((c, conf)) if c != NONE_ID => RouteResp {
            id: Some(c),
            confidence: conf,
            probabilities,
        },
        Some((_, conf)) => RouteResp {
            id: None,
            confidence: conf,
            probabilities,
        },
        None => RouteResp {
            probabilities,
            ..Default::default()
        },
    }
}

fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

pub async fn route(
    State(state): State<AppState>,
    Json(req): Json<RouteReq>,
) -> AppResult<Json<RouteResp>> {
    let query = req.query.trim().to_string();
    if query.is_empty() {
        return Err(AppError::BadRequest("query is required".to_string()));
    }
    if req.options.is_empty() || req.options.len() > MAX_OPTIONS {
        return Err(AppError::BadRequest(format!(
            "options must hold 1 to {MAX_OPTIONS} entries"
        )));
    }
    let options: Vec<(String, String)> = req
        .options
        .iter()
        .filter(|o| o.id != NONE_ID)
        .map(|o| {
            let d = match &o.description {
                Some(d) if !d.trim().is_empty() => format!("{}: {}", o.label, clip(d, 120)),
                _ => o.label.clone(),
            };
            (o.id.clone(), d)
        })
        .collect();
    let questions = json!({"route": route_question(
        "Which command of a developer tool best matches what the user typed? Pick none if nothing clearly fits.",
        &options,
    )});
    // Advisory: any jev failure returns an empty suggestion, never an error.
    match jev::eval(
        &state.pool,
        "palette.route",
        json!({"user_input": query}),
        questions,
        3600,
    )
    .await
    {
        Ok(a) => Ok(Json(to_resp(&a, "route"))),
        Err(_) => Ok(Json(RouteResp::default())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn top_probs_sorts_and_skips_none() {
        let p = json!({"a": 0.1, "none": 0.5, "b": 0.3, "c": 0.05, "d": 0.2});
        let t = top_probs(&p, 3);
        assert_eq!(
            t.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(),
            ["b", "d", "a"]
        );
    }

    #[test]
    fn none_pick_has_no_id() {
        let a = jev::Answers(
            json!({"q": {"choice": "none", "confidence": 0.9, "probabilities": {"none": 0.9, "x": 0.1}}}),
        );
        let r = to_resp(&a, "q");
        assert_eq!(r.id, None);
        assert_eq!(r.probabilities.len(), 1);
        let a = jev::Answers(
            json!({"q": {"choice": "x", "confidence": 0.8, "probabilities": {"x": 0.8, "none": 0.2}}}),
        );
        assert_eq!(to_resp(&a, "q").id.as_deref(), Some("x"));
    }

    #[test]
    fn question_appends_escape() {
        let q = route_question("i", &[("a".into(), "A".into())]);
        assert!(q["criteria"].get("none").is_some() && q["criteria"].get("a").is_some());
    }
}
