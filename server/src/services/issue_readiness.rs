//! jev score of how refined a GitHub issue is for `/blubird:implement-issue`.
//! Advisory: every failure (jev off, timeout) yields `None` and callers behave as before.

use serde::Serialize;
use serde_json::json;
use sqlx::SqlitePool;

use super::{github::GitHubIssue, jev};

/// Cache time for one issue body (the cache key already includes the text).
const TTL_SECS: i64 = 86_400;
/// An issue is refused only when it rounds to level 0 at least this confidently.
pub const GATE_CONFIDENCE: f64 = 0.6;

const LEVELS: [&str; 4] = [
    "just a title or one vague line",
    "describes the problem but has no clear scope or acceptance criteria",
    "has what/why and acceptance criteria",
    "fully refined: what, why, out of scope, affected code, acceptance criteria, step-by-step how",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Readiness {
    /// Fractional level 0..=3.
    pub score: f64,
    /// Rounded level 0..=3.
    pub level: u8,
    pub label: &'static str,
    pub confidence: f64,
}

pub fn level_label(level: u8) -> &'static str {
    match level {
        0 => "title only",
        1 => "needs scope",
        2 => "ready",
        _ => "fully refined",
    }
}

pub fn from_score(score: f64, confidence: f64) -> Readiness {
    let level = score.round().clamp(0.0, 3.0) as u8;
    Readiness {
        score,
        level,
        label: level_label(level),
        confidence,
    }
}

/// Should dispatching `/blubird:implement-issue` be refused for this readiness?
pub fn blocks_implement(r: &Readiness) -> bool {
    r.level == 0 && r.confidence >= GATE_CONFIDENCE
}

pub fn question() -> serde_json::Value {
    jev::score(
        "How refined is this GitHub issue for an engineer (or agent) to implement without asking questions?",
        &LEVELS,
    )
}

fn issue_text(title: &str, body: Option<&str>) -> String {
    format!("Title: {}\n\n{}", title.trim(), body.unwrap_or("").trim())
}

/// Scores one issue; `None` when jev is off or fails.
pub async fn assess(pool: &SqlitePool, title: &str, body: Option<&str>) -> Option<Readiness> {
    let ans = jev::eval(
        pool,
        "issues.readiness",
        json!(issue_text(title, body)),
        json!({ "ready": question() }),
        TTL_SECS,
    )
    .await
    .ok()?;
    let (score, conf) = ans.score("ready")?;
    Some(from_score(score, conf))
}

pub async fn assess_issue(pool: &SqlitePool, issue: &GitHubIssue) -> Option<Readiness> {
    assess(pool, &issue.title, issue.body.as_deref()).await
}

/// Refusal message for the dispatch gate.
pub fn refusal_message(unready: &[(String, i64)]) -> String {
    let list = unready
        .iter()
        .map(|(r, n)| format!("{r}#{n}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "Not refined enough for /blubird:implement-issue: {list} look like a title or one vague line. \
         Run /blubird:refine-issues first, or dispatch again with force: true."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_levels() {
        assert_eq!(from_score(0.4, 0.9).level, 0);
        assert_eq!(from_score(0.6, 0.9).level, 1);
        assert_eq!(from_score(2.6, 0.9).level, 3);
        assert_eq!(from_score(9.0, 0.9).level, 3);
        assert_eq!(from_score(-1.0, 0.9).level, 0);
    }

    #[test]
    fn gate_needs_level_zero_and_confidence() {
        assert!(blocks_implement(&from_score(0.1, 0.8)));
        assert!(!blocks_implement(&from_score(0.1, 0.4)));
        assert!(!blocks_implement(&from_score(1.2, 0.95)));
    }

    #[test]
    fn refusal_mentions_refine() {
        let m = refusal_message(&[("a/b".into(), 3)]);
        assert!(m.contains("a/b#3") && m.contains("/blubird:refine-issues") && m.contains("force"));
    }
}
