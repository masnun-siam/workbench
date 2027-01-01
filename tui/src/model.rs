//! The fields of the daemon's JSON that the TUI shows. Everything defaults, so a daemon that
//! adds or drops a field never breaks a screen.
use ratatui::style::Color;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

/// `null` and a missing field both become the default.
fn nil<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

macro_rules! model {
    ($name:ident { $($(#[$m:meta])* $f:ident : $t:ty),* $(,)? }) => {
        #[derive(Debug, Clone, Default, PartialEq, Deserialize)]
        #[serde(default)]
        pub struct $name { $($(#[$m])* #[serde(deserialize_with = "nil")] pub $f: $t),* }
    };
}

model!(Run {
    id: String,
    title: String,
    prompt: String,
    engine: String,
    mode: String,
    status: String,
    activity: String,
    project_id: String,
    repo_path: String,
    github_repo: String,
    pending_question_json: String,
    pty_session_id: String,
    created_at: String,
    finished_at: String,
    host_name: String,
    pr_number: i64,
    pinned: i64,
});
model!(QuestionOption {
    label: String,
    description: String
});
model!(QuestionItem {
    question: String,
    header: String
});
model!(Question {
    source: String, question: String, options: Vec<QuestionOption>,
    questions: Vec<QuestionItem>, current: usize, multi_select: bool, raw: Value,
});
model!(Project {
    id: String,
    name: String,
    path: String,
    github_repo: String,
    repos_json: String,
});
model!(Agent {
    id: String,
    label: String
});
model!(Session {
    id: String,
    backend: String,
    cwd: String,
    command: String,
    name: String,
    state: String,
    status: String,
    run_id: String,
    role: String,
});
model!(Attention {
    key: String,
    kind: String,
    severity: String,
    title: String,
    subtitle: String,
    timestamp: String,
    project_id: String,
    project_name: String,
    run_id: String,
    pr_number: i64,
    pr_url: String,
    task_id: String,
    chat_id: String,
});
model!(AttentionSnapshot { items: Vec<Attention> });
model!(Confirmation {
    token: String, tool: String, args: Value, summary: String, client: String,
    chat_id: String, created_at: String, expires_at: String, risk_level: Option<f64>,
});
model!(Login { login: String });
model!(Check {
    name: String,
    context: String,
    #[serde(rename = "workflowName")]
    workflow: String,
    status: String,
    conclusion: String,
    state: String,
});
model!(Pr {
    number: i64, title: String, body: String, state: String,
    #[serde(rename = "isDraft")] draft: bool,
    #[serde(rename = "headRefName")] head: String,
    #[serde(rename = "baseRefName")] base: String,
    #[serde(rename = "headRefOid")] head_sha: String,
    #[serde(rename = "reviewDecision")] review: String,
    #[serde(rename = "updatedAt")] updated_at: String,
    #[serde(rename = "statusCheckRollup")] checks: Vec<Check>,
    #[serde(rename = "mergeStateStatus")] merge_state: String,
    mergeable: String, url: String, author: Login, additions: i64, deletions: i64,
    reviews: Vec<PrComment>, comments: Vec<PrComment>, github_repo: String,
});
model!(PrComment {
    author: Login,
    user: Login,
    state: String,
    body: String,
    #[serde(alias = "submittedAt", alias = "created_at")]
    #[serde(rename = "createdAt")]
    at: String,
    path: String,
    line: i64,
});
model!(DiffLine {
    kind: String,
    content: String,
    old_line: i64,
    new_line: i64,
});
model!(DiffHunk { header: String, lines: Vec<DiffLine> });
model!(DiffFile {
    old_path: String, new_path: String, status: String, additions: i64, deletions: i64,
    hunks: Vec<DiffHunk>,
});
model!(PrDetail {
    detail: Pr, diff_files: Vec<DiffFile>, inline_comments: Vec<PrComment>, github_repo: String,
});
model!(Note {
    id: String, title: String, body: String, tags: Vec<String>, pinned: bool, updated_at: String,
});
model!(Step {
    short_id: String,
    text: String,
    done: bool
});
model!(TaskReply {
    by: String,
    text: String
});
model!(Block {
    why: String, needs: String, options: Vec<String>, on: String, replies: Vec<TaskReply>,
});
model!(TaskCheck {
    text: String,
    state: String
});
model!(Review {
    done: String, next: String, checks: Vec<TaskCheck>, feedback: Vec<TaskReply>,
});
model!(Task {
    id: String, number: i64, title: String, notes: String, status: String, project: String,
    thread: String, assignee: String, due: String, steps: Vec<Step>, block: Option<Block>,
    review: Option<Review>,
});
model!(RunEvent {
    seq: i64,
    event_type: String,
    payload_json: String
});
model!(StreamItem {
    kind: String, event: Option<RunEvent>, status: String, activity: String,
    pending_question: Option<Question>,
});

impl Run {
    pub fn question(&self) -> Option<Question> {
        serde_json::from_str(&self.pending_question_json).ok()
    }
    pub fn live(&self) -> bool {
        matches!(
            self.status.as_str(),
            "interactive" | "handed_off" | "running" | "waiting_for_input"
        )
    }
    /// Sort rank: waiting on you, live, queued, ended.
    pub fn rank(&self) -> u8 {
        match () {
            _ if self.live() && !self.pending_question_json.is_empty() => 0,
            _ if self.live() => 1,
            _ if self.status == "queued" => 2,
            _ => 3,
        }
    }
    pub fn mark(&self) -> (&'static str, Color) {
        match self.label() {
            "waiting" | "blocked" => ("?", Color::Yellow),
            "working" | "running" => ("●", Color::Green),
            "failed" => ("✗", Color::Red),
            _ if self.live() => ("○", Color::Cyan),
            _ => ("·", Color::DarkGray),
        }
    }
    pub fn label(&self) -> &str {
        if self.live() && !self.pending_question_json.is_empty() {
            "waiting"
        } else if self.live() && !self.activity.is_empty() {
            &self.activity
        } else {
            &self.status
        }
    }
}

impl Question {
    /// Same identity as the server's `PendingQuestion::key`: an answer must never land on the
    /// next question.
    pub fn key(&self) -> String {
        let id = ["request_id", "_tool_use_id"]
            .iter()
            .find_map(|k| self.raw.get(k).and_then(Value::as_str))
            .unwrap_or_default();
        format!("{id}#{}#{}", self.current, self.question)
    }
}

impl Project {
    pub fn has_github(&self) -> bool {
        !self.github_repo.trim().is_empty() || self.repos_json.contains("github")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckState {
    Pass,
    Fail,
    Pending,
}

impl Check {
    pub fn label(&self) -> String {
        let n = if self.name.is_empty() {
            &self.context
        } else {
            &self.name
        };
        if self.workflow.is_empty() {
            n.clone()
        } else {
            format!("{} / {n}", self.workflow)
        }
    }
    pub fn result(&self) -> CheckState {
        let v = if self.conclusion.is_empty() {
            &self.state
        } else {
            &self.conclusion
        };
        match v.to_ascii_uppercase().as_str() {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => CheckState::Pass,
            "" | "PENDING" | "EXPECTED" => CheckState::Pending,
            _ => CheckState::Fail,
        }
    }
}

impl Pr {
    /// (passed, failed, pending)
    pub fn ci(&self) -> (usize, usize, usize) {
        let n = |s| self.checks.iter().filter(|c| c.result() == s).count();
        (
            n(CheckState::Pass),
            n(CheckState::Fail),
            n(CheckState::Pending),
        )
    }
    pub fn ci_text(&self) -> String {
        match self.ci() {
            (0, 0, 0) => "no checks".into(),
            (p, 0, 0) => format!("{p} passed"),
            (_, f, 0) => format!("{f} failed"),
            (_, 0, w) => format!("{w} pending"),
            (_, f, w) => format!("{f} failed, {w} pending"),
        }
    }
}

/// `https://github.com/owner/name/pull/7` -> `owner/name`.
pub fn repo_of_url(url: &str) -> String {
    let mut p = url.split("github.com/").nth(1).unwrap_or("").split('/');
    match (p.next(), p.next()) {
        (Some(o), Some(n)) if !o.is_empty() && !n.is_empty() => format!("{o}/{n}"),
        _ => String::new(),
    }
}

/// "now", "5m", "3h", "2d" since an RFC 3339 (or SQLite) timestamp.
pub fn age(ts: &str) -> String {
    let t = chrono::DateTime::parse_from_rfc3339(ts)
        .map(|t| t.to_utc())
        .or_else(|_| {
            chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%d %H:%M:%S").map(|t| t.and_utc())
        });
    let Ok(t) = t else { return String::new() };
    match (chrono::Utc::now() - t).num_minutes() {
        m if m < 1 => "now".into(),
        m if m < 60 => format!("{m}m"),
        m if m < 1440 => format!("{}h", m / 60),
        m => format!("{}d", m / 1440),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nulls_and_missing_fields_default() {
        let r: Run = serde_json::from_str(r#"{"id":"a","activity":null,"extra":1}"#).unwrap();
        assert_eq!((r.id.as_str(), r.activity.as_str()), ("a", ""));
    }

    #[test]
    fn pr_comments_accept_every_timestamp_name() {
        for k in ["createdAt", "submittedAt", "created_at"] {
            let c: PrComment = serde_json::from_str(&format!(r#"{{"{k}":"x"}}"#)).unwrap();
            assert_eq!(c.at, "x");
        }
    }

    #[test]
    fn check_results() {
        let c = |j: &str| serde_json::from_str::<Check>(j).unwrap().result();
        assert_eq!(
            c(r#"{"status":"COMPLETED","conclusion":"SUCCESS"}"#),
            CheckState::Pass
        );
        assert_eq!(
            c(r#"{"status":"IN_PROGRESS","conclusion":""}"#),
            CheckState::Pending
        );
        assert_eq!(c(r#"{"state":"ERROR"}"#), CheckState::Fail);
        assert_eq!(c(r#"{"conclusion":"CANCELLED"}"#), CheckState::Fail);
    }

    #[test]
    fn repo_from_url() {
        assert_eq!(repo_of_url("https://github.com/o/n/pull/7"), "o/n");
        assert_eq!(repo_of_url("nope"), "");
    }
}
