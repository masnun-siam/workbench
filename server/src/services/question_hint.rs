//! jev hint for a run's pending AskUserQuestion-style question: which option would the user most
//! likely pick? Advisory only, never answers for the user.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::{jev, run_health};
use crate::models::PendingQuestion;

pub const UNSURE: &str = "unsure";
const CONTEXT_EVENTS: i64 = 14;
const CACHE_TTL_SECS: i64 = 3600;

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct QuestionHint {
    pub question_id: Option<String>,
    pub tool_id: Option<String>,
    pub likely_option: Option<String>,
    pub confidence: f64,
    pub probabilities: BTreeMap<String, f64>,
}

pub fn tool_id(pq: &PendingQuestion) -> Option<String> {
    pq.raw
        .as_ref()?
        .get("_tool_use_id")?
        .as_str()
        .map(String::from)
}

/// Choice question over the options plus an `unsure` escape; `None` when there is nothing to choose.
pub fn build_question(pq: &PendingQuestion) -> Option<Value> {
    // A permission prompt is about a command, which must not leave the machine.
    if pq.is_permission() || pq.multi_select || pq.options.len() < 2 {
        return None;
    }
    let mut opts: Vec<(&str, Option<&str>)> = pq
        .options
        .iter()
        .map(|o| (o.label.as_str(), o.description.as_deref()))
        .collect();
    opts.push((
        UNSURE,
        Some("The context does not show which option the user would prefer"),
    ));
    Some(jev::choice(
        "The agent asked the user this question. Which option would the user most likely pick, given the recent conversation?",
        &opts,
    ))
}

/// Maps jev's answer to a hint: `unsure` or an unknown label gives no likely option.
pub fn hint_from_answer(
    pq: &PendingQuestion,
    choice: Option<(String, f64)>,
    probs: Option<&Value>,
) -> QuestionHint {
    let tid = tool_id(pq);
    let mut hint = QuestionHint {
        question_id: tid.as_ref().map(|t| format!("{t}#{}", pq.current)),
        tool_id: tid,
        ..Default::default()
    };
    if let Some(m) = probs.and_then(Value::as_object) {
        for (k, v) in m {
            if let Some(p) = v.as_f64() {
                hint.probabilities.insert(k.clone(), p);
            }
        }
    }
    if let Some((c, conf)) = choice {
        hint.confidence = conf;
        if c != UNSURE && pq.options.iter().any(|o| o.label == c) {
            hint.likely_option = Some(c);
        }
    }
    hint
}

pub fn render_state(pq: &PendingQuestion, prompt: &str, events: &[(String, String)]) -> String {
    let mut out = vec![format!("Task given to the agent: {}", clip(prompt, 400))];
    out.push("Recent conversation (oldest first):".to_string());
    out.extend(events.iter().map(|(t, p)| run_health::render_event(t, p)));
    out.push(format!("QUESTION TO THE USER: {}", pq.question));
    for o in &pq.options {
        out.push(format!(
            "- {}{}",
            o.label,
            o.description
                .as_deref()
                .map(|d| format!(": {}", clip(d, 160)))
                .unwrap_or_default()
        ));
    }
    out.join("\n")
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

/// Fail-soft: any jev problem yields a hint with no likely option.
pub async fn hint_for_run(
    pool: &SqlitePool,
    run_id: &str,
    prompt: &str,
    pq: &PendingQuestion,
) -> QuestionHint {
    let empty = hint_from_answer(pq, None, None);
    let Some(q) = build_question(pq) else {
        return empty;
    };
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT event_type, payload_json FROM run_events WHERE run_id = ? AND event_type != 'question' ORDER BY id DESC LIMIT ?",
    )
    .bind(run_id)
    .bind(CONTEXT_EVENTS)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let events: Vec<(String, String)> = rows.into_iter().rev().collect();
    let state = render_state(pq, prompt, &events);
    match jev::eval(
        pool,
        "runs.question_hint",
        json!(state),
        json!({"pick": q}),
        CACHE_TTL_SECS,
    )
    .await
    {
        Ok(a) => hint_from_answer(pq, a.choice("pick"), a.probabilities("pick").as_ref()),
        Err(_) => empty,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::QuestionOption;

    fn pq() -> PendingQuestion {
        PendingQuestion {
            source: "AskUserQuestion".into(),
            question: "Which db?".into(),
            options: vec![
                QuestionOption {
                    label: "Postgres".into(),
                    description: None,
                },
                QuestionOption {
                    label: "SQLite".into(),
                    description: Some("local".into()),
                },
            ],
            raw: Some(json!({"_tool_use_id": "toolu_1"})),
            ..Default::default()
        }
    }

    #[test]
    fn builds_question_with_escape() {
        let q = build_question(&pq()).unwrap();
        assert!(q["criteria"].get(UNSURE).is_some());
        assert_eq!(q["criteria"].as_object().unwrap().len(), 3);
        let mut multi = pq();
        multi.multi_select = true;
        assert!(build_question(&multi).is_none());
    }

    #[test]
    fn maps_answers() {
        let p = json!({"Postgres": 0.1, "SQLite": 0.82, "unsure": 0.08});
        let h = hint_from_answer(&pq(), Some(("SQLite".into(), 0.82)), Some(&p));
        assert_eq!(h.likely_option.as_deref(), Some("SQLite"));
        assert_eq!(h.question_id.as_deref(), Some("toolu_1#0"));
        assert_eq!(h.probabilities.len(), 3);
        let u = hint_from_answer(&pq(), Some((UNSURE.into(), 0.9)), None);
        assert!(u.likely_option.is_none());
        let bad = hint_from_answer(&pq(), Some(("Mongo".into(), 0.9)), None);
        assert!(bad.likely_option.is_none());
    }
}
