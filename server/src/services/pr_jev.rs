//! jev-backed PR triage (review priority) and review-comment classification. Advisory only:
//! any jev failure simply yields no entry for that item.

use std::collections::HashMap;

use futures::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::jev::{self, Answers};

const TRIAGE_TTL: i64 = 1800;
const COMMENT_TTL: i64 = 86_400;
const MAX_ITEMS: usize = 60;

#[derive(Debug, Clone, Deserialize)]
pub struct TriagePrInput {
    /// Client-chosen key (e.g. `repo#number`) echoed back in the result.
    pub key: String,
    pub number: i64,
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub review_decision: Option<String>,
    /// "passing" | "failing" | "pending" | "none" (computed by the client)
    #[serde(default)]
    pub ci: String,
    #[serde(default)]
    pub additions: i64,
    #[serde(default)]
    pub deletions: i64,
    #[serde(default)]
    pub conflicting: bool,
    /// e.g. "3 days" (computed by the client)
    #[serde(default)]
    pub age: String,
    #[serde(default)]
    pub review_requested_of_me: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PrPriority {
    /// 0 can wait .. 3 urgent
    pub level: u8,
    pub label: &'static str,
    pub confidence: f64,
}

pub const PRIORITY_LEVELS: [&str; 4] = [
    "can wait: draft, stale, low-impact or not ready",
    "normal: ordinary PR, review in due course",
    "review soon: blocking others, small and ready, or part of a release",
    "urgent: hotfix, production bug or security fix",
];

pub fn priority_label(level: u8) -> &'static str {
    match level {
        0 => "can wait",
        1 => "normal",
        2 => "review soon",
        _ => "urgent",
    }
}

pub fn size_text(additions: i64, deletions: i64) -> &'static str {
    let n = additions + deletions;
    if n <= 50 {
        "tiny"
    } else if n <= 300 {
        "small"
    } else if n <= 1000 {
        "medium"
    } else {
        "large"
    }
}

pub fn triage_state(p: &TriagePrInput) -> String {
    let labels = if p.labels.is_empty() {
        "none".to_string()
    } else {
        p.labels.join(", ")
    };
    format!(
        "Pull request #{} awaiting review.\nTitle: {}\nAuthor: {}\nLabels: {}\nDraft: {}\nReview decision: {}\nCI: {}\nMerge conflicts: {}\nSize: {} ({} added, {} deleted lines)\nAge: {}\nReview requested from the reader: {}",
        p.number,
        p.title,
        if p.author.is_empty() { "unknown" } else { &p.author },
        labels,
        if p.is_draft { "yes" } else { "no" },
        p.review_decision.as_deref().filter(|s| !s.is_empty()).unwrap_or("none yet"),
        if p.ci.is_empty() { "none" } else { &p.ci },
        if p.conflicting { "yes" } else { "no" },
        size_text(p.additions, p.deletions),
        p.additions,
        p.deletions,
        if p.age.is_empty() { "unknown" } else { &p.age },
        if p.review_requested_of_me { "yes" } else { "no" },
    )
}

pub fn triage_questions() -> Value {
    json!({
        "priority": jev::score(
            "How soon should a reviewer look at this pull request?",
            &PRIORITY_LEVELS,
        )
    })
}

pub fn map_triage(a: &Answers) -> Option<PrPriority> {
    let (s, conf) = a.score("priority")?;
    let level = s.round().clamp(0.0, 3.0) as u8;
    Some(PrPriority {
        level,
        label: priority_label(level),
        confidence: conf,
    })
}

pub async fn triage(pool: &SqlitePool, prs: Vec<TriagePrInput>) -> HashMap<String, PrPriority> {
    let futs = prs.into_iter().take(MAX_ITEMS).map(|p| async move {
        let state = Value::String(triage_state(&p));
        let r = jev::eval(pool, "prs.triage", state, triage_questions(), TRIAGE_TTL).await;
        (p.key, r.ok().and_then(|a| map_triage(&a)))
    });
    join_all(futs)
        .await
        .into_iter()
        .filter_map(|(k, v)| v.map(|v| (k, v)))
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
pub struct CommentInput {
    pub id: String,
    #[serde(default)]
    pub author: String,
    pub body: String,
    /// "approved" | "requested changes" | "reviewed" | "comment"
    #[serde(default)]
    pub context: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CommentKind {
    pub kind: String,
    pub confidence: f64,
}

pub const COMMENT_KINDS: [&str; 6] = [
    "blocking",
    "question",
    "suggestion",
    "nit",
    "praise",
    "other",
];

pub fn comment_questions() -> Value {
    json!({
        "kind": jev::choice(
            "What kind of pull request comment is this?",
            &[
                ("blocking", Some("must be changed before the PR can merge: bug, broken behaviour, required fix")),
                ("question", Some("asks the author something")),
                ("suggestion", Some("proposes an optional improvement or alternative")),
                ("nit", Some("tiny style or wording remark, not important")),
                ("praise", Some("compliment or approval, nothing to change")),
                ("other", Some("none of the above: status update, bot output, chatter")),
            ],
        )
    })
}

pub fn comment_state(c: &CommentInput) -> String {
    format!(
        "Comment by {} ({}):\n{}",
        if c.author.is_empty() {
            "someone"
        } else {
            &c.author
        },
        if c.context.is_empty() {
            "comment"
        } else {
            &c.context
        },
        c.body
    )
}

pub fn map_comment(a: &Answers) -> Option<CommentKind> {
    let (k, conf) = a.choice("kind")?;
    if !COMMENT_KINDS.contains(&k.as_str()) {
        return None;
    }
    Some(CommentKind {
        kind: k,
        confidence: conf,
    })
}

pub async fn classify_comments(
    pool: &SqlitePool,
    comments: Vec<CommentInput>,
) -> HashMap<String, CommentKind> {
    let futs = comments
        .into_iter()
        .filter(|c| !c.body.trim().is_empty())
        .take(MAX_ITEMS)
        .map(|c| async move {
            let r = jev::eval(
                pool,
                "prs.comment_kind",
                Value::String(comment_state(&c)),
                comment_questions(),
                COMMENT_TTL,
            )
            .await;
            (c.id, r.ok().and_then(|a| map_comment(&a)))
        });
    join_all(futs)
        .await
        .into_iter()
        .filter_map(|(k, v)| v.map(|v| (k, v)))
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
pub struct AgentSuggestInput {
    pub title: String,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub review_decision: Option<String>,
    #[serde(default)]
    pub ci: String,
    #[serde(default)]
    pub conflicting: bool,
    #[serde(default)]
    pub blocking_comments: i64,
    #[serde(default)]
    pub unanswered_questions: i64,
    #[serde(default)]
    pub total_comments: i64,
    #[serde(default)]
    pub is_own: bool,
    #[serde(default)]
    pub active_runs: i64,
}

pub const AGENT_IDS: [&str; 4] = ["review", "fix", "qa", "grind"];

pub fn agent_state(i: &AgentSuggestInput) -> String {
    format!(
        "Pull request: {}\nDraft: {}\nReview decision: {}\nCI: {}\nMerge conflicts: {}\nUnresolved blocking review comments: {}\nOpen questions in comments: {}\nTotal comments: {}\nAuthored by the reader: {}\nAgent runs already active: {}",
        i.title,
        if i.is_draft { "yes" } else { "no" },
        i.review_decision.as_deref().filter(|s| !s.is_empty()).unwrap_or("none yet"),
        if i.ci.is_empty() { "none" } else { &i.ci },
        if i.conflicting { "yes" } else { "no" },
        i.blocking_comments,
        i.unanswered_questions,
        i.total_comments,
        if i.is_own { "yes" } else { "no" },
        i.active_runs,
    )
}

pub fn agent_questions() -> Value {
    json!({
        "agent": jev::choice(
            "Which agent action is the most useful next step for this pull request?",
            &[
                ("review", Some("review the PR: nobody has reviewed it yet and it is not the reader's own")),
                ("fix", Some("fix review comments or failing CI on the reader's own PR: blocking comments, requested changes, failing checks, conflicts")),
                ("qa", Some("test the change locally: PR already reviewed or approved and green, needs verification")),
                ("grind", Some("drive the PR through the Slack reviewer loop until approved: own PR that is ready, green and waiting for review")),
                ("none", Some("nothing useful to run: already merged-ready, draft with no work to do, or unclear")),
            ],
        )
    })
}

/// Maps the answer to an agent id; `none` and unknown values give `None`.
pub fn map_agent(a: &Answers) -> Option<CommentKind> {
    let (k, conf) = a.choice("agent")?;
    if !AGENT_IDS.contains(&k.as_str()) {
        return None;
    }
    Some(CommentKind {
        kind: k,
        confidence: conf,
    })
}

pub async fn suggest_agent(pool: &SqlitePool, i: &AgentSuggestInput) -> Option<CommentKind> {
    let a = jev::eval(
        pool,
        "prs.agent",
        Value::String(agent_state(i)),
        agent_questions(),
        900,
    )
    .await
    .ok()?;
    map_agent(&a)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> TriagePrInput {
        TriagePrInput {
            key: "o/r#1".into(),
            number: 1,
            title: "Hotfix: crash on checkout".into(),
            author: "a".into(),
            labels: vec!["bug".into()],
            is_draft: false,
            review_decision: None,
            ci: "passing".into(),
            additions: 10,
            deletions: 2,
            conflicting: false,
            age: "2 hours".into(),
            review_requested_of_me: true,
        }
    }

    #[test]
    fn state_mentions_key_facts() {
        let s = triage_state(&input());
        assert!(s.contains("Hotfix: crash on checkout"));
        assert!(s.contains("Size: tiny"));
        assert!(s.contains("CI: passing"));
        assert!(s.contains("none yet"));
    }

    #[test]
    fn size_buckets() {
        assert_eq!(size_text(10, 10), "tiny");
        assert_eq!(size_text(200, 50), "small");
        assert_eq!(size_text(600, 100), "medium");
        assert_eq!(size_text(2000, 0), "large");
    }

    #[test]
    fn maps_triage_score_and_clamps() {
        let a = Answers(json!({"priority": {"score": 2.6, "confidence": 0.8}}));
        let p = map_triage(&a).unwrap();
        assert_eq!((p.level, p.label), (3, "urgent"));
        let a = Answers(json!({"priority": {"score": -0.2, "confidence": 0.5}}));
        assert_eq!(map_triage(&a).unwrap().level, 0);
        assert!(map_triage(&Answers(json!({}))).is_none());
    }

    #[test]
    fn maps_comment_kind() {
        let a = Answers(json!({"kind": {"choice": "blocking", "confidence": 0.9}}));
        assert_eq!(map_comment(&a).unwrap().kind, "blocking");
        let a = Answers(json!({"kind": {"choice": "weird", "confidence": 0.9}}));
        assert!(map_comment(&a).is_none());
    }

    #[test]
    fn maps_agent_choice() {
        let a = Answers(json!({"agent": {"choice": "fix", "confidence": 0.8}}));
        assert_eq!(map_agent(&a).unwrap().kind, "fix");
        let a = Answers(json!({"agent": {"choice": "none", "confidence": 0.9}}));
        assert!(map_agent(&a).is_none());
        let i: AgentSuggestInput =
            serde_json::from_value(json!({"title": "t", "ci": "failing"})).unwrap();
        assert!(agent_state(&i).contains("CI: failing"));
    }

    #[test]
    fn questions_are_well_formed() {
        assert_eq!(triage_questions()["priority"]["type"], "score");
        assert_eq!(
            comment_questions()["kind"]["criteria"]
                .as_object()
                .unwrap()
                .len(),
            6
        );
    }
}
