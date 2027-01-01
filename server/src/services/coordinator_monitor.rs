//! Read-only view of coordinator-plus / project-coordinator runs.
//!
//! Mirrors what `~/.claude/skills/coordinator-plus/scripts/status-cards.sh` renders, from the same
//! run directory (`~/.claude/project-coordinator/runs/<owner>-<repo>/<run>/`), plus the PR data
//! from `prs.json` that the sidebar only surfaces through events.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Seconds a stopped / grind-failed issue keeps its slot (coordinator.sh `PC_HOLD`, default 20 min).
const DEFAULT_HOLD_SECS: i64 = 1200;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RunConfig {
    pub source: Option<String>,
    pub destination: Option<String>,
    pub implement_skill: Option<String>,
    pub product: Option<String>,
    pub auto_merge: bool,
    pub merge_gate: Option<String>,
    pub grind: bool,
    pub grind_mode: Option<String>,
    pub push_queue: bool,
    pub round_robin: bool,
    pub refine: bool,
    /// Agent per role as the run resolves it: a role without its own follows the parent.
    pub parent_engine: String,
    pub implement_engine: String,
    pub implement_model: Option<String>,
    pub grind_engine: String,
    pub refine_engine: String,
    /// Roles that name their own agent instead of following the parent.
    pub own_engines: Vec<String>,
    /// Owner rules given to every pane opened from now on.
    pub note: Option<String>,
}

/// An agent of the run that hit its usage limit or lost its login; nothing new launches on it.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BlockedAgent {
    pub agent: String,
    pub since: Option<i64>,
    pub reason: String,
    pub tag: String,
}

/// A refinement pane (`refine/<n>/`): holds no slot.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RefineState {
    pub number: String,
    pub tag: String,
    pub repo: Option<String>,
    pub title: Option<String>,
    /// open, done or failed.
    pub status: Option<String>,
    pub state: Option<String>,
    pub started: Option<i64>,
    pub session_id: Option<String>,
    pub last_message: Option<String>,
    pub waiting_since: Option<i64>,
    pub engine: Option<String>,
    pub asks_owner: bool,
    pub agent_blocked: bool,
    pub needs_you: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PollStats {
    pub calls: Option<i64>,
    pub last: Option<i64>,
    pub last_ok: Option<i64>,
    pub result: Option<String>,
    pub every: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueEntry {
    pub number: String,
    pub verdict: String,
    pub title: String,
    /// Repo tag for product runs ("" for a single-repo run).
    pub tag: String,
    pub repo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GrindState {
    pub state: Option<String>,
    pub started: Option<i64>,
    pub attempts: Option<i64>,
    pub session_id: Option<String>,
    pub last_message: Option<String>,
    pub exit_code: Option<String>,
    pub engine: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PrInfo {
    pub state: Option<String>,
    pub merged: Option<bool>,
    pub mergeable: Option<String>,
    pub review: Option<String>,
    pub checks: Option<String>,
    pub head: Option<String>,
    pub reviews: Option<i64>,
    pub activity: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IssueState {
    pub number: String,
    pub tag: String,
    pub repo: Option<String>,
    pub title: Option<String>,
    /// Coordinator status (running, waiting, grinding, done, ...).
    pub status: Option<String>,
    /// Hook state of the session (busy, waiting, idle, background, ended).
    pub state: Option<String>,
    /// Sidebar section this issue renders in: needs_you, working, grinding, held, merge,
    /// no_pane, done, stopped.
    pub section: String,
    /// Progress stage 1..5 (implement, PR open, grind, waiting for merge, done).
    pub stage: u8,
    pub needs_you: bool,
    /// Why this issue needs you when that comes from jev rather than a status file.
    pub needs_you_reason: Option<String>,
    /// jev p(agent is waiting for a human) for the latest message, when it was asked.
    pub jev_waiting: Option<f64>,
    pub holds_slot: bool,
    pub pr: Option<i64>,
    pub pr_info: Option<PrInfo>,
    pub gate: Option<String>,
    pub gate_met: Option<bool>,
    pub session_id: Option<String>,
    pub window_id: Option<String>,
    pub last_message: Option<String>,
    pub turns: Option<i64>,
    pub started: Option<i64>,
    pub ended: Option<i64>,
    pub held_since: Option<i64>,
    pub hold_left_secs: Option<i64>,
    pub waiting_since: Option<i64>,
    /// Seconds since the session's `state` file last changed (idle duration).
    pub state_age_secs: Option<i64>,
    pub grind_ok: Option<String>,
    pub grind_retries: Option<i64>,
    pub grind_left: Option<i64>,
    pub merge_anyway: bool,
    pub no_automerge: bool,
    pub merge_failed: Option<String>,
    pub merged_by_coordinator: Option<String>,
    pub grind: Option<GrindState>,
    /// Agent of the implement pane.
    pub engine: Option<String>,
    /// The session ended its turn with a question for the owner (`answer` can reply).
    pub asks_owner: bool,
    /// Its open pane is stopped by the agent's usage limit or login.
    pub agent_blocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunEvent {
    pub time: String,
    pub kind: String,
    pub issue: Option<String>,
    pub message: String,
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PushQueueView {
    /// "#n" of the issue holding this machine's push slot, if any.
    pub owner_issue: Option<String>,
    pub owner_other_run: Option<String>,
    pub owner_since: Option<i64>,
    /// (issue, waiting since epoch) in order.
    pub waiting: Vec<(String, i64)>,
    /// Last push results: (epoch, issue, result).
    pub recent: Vec<(i64, String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChildRun {
    pub name: String,
    pub repo: Option<String>,
    pub path: String,
}

/// The coordinator Claude session Workbench started for a run (from `workbench.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoordinatorSession {
    pub run_id: String,
    pub pty_id: Option<String>,
    /// Filled by `annotate_sessions` (false until then).
    pub alive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoordinatorRunSummary {
    pub id: String,
    pub repo_dir: String,
    pub repo: Option<String>,
    pub launch_path: Option<String>,
    pub max_slots: Option<i64>,
    pub started: Option<String>,
    pub is_live: bool,
    /// running (loop alive), paused (loop ended, work left) or drained (the run finished its queue).
    pub loop_state: String,
    /// Terminal backend Workbench last started the loop with (None: never started from Workbench / auto).
    pub terminal: Option<String>,
    pub coordinator_session: Option<CoordinatorSession>,
    pub loop_pid: Option<i32>,
    pub poll_calls: Option<i64>,
    pub poll_result: Option<String>,
    /// Issue numbers from queue.tsv (all verdicts); kept for claimed-issue detection.
    pub queued_issues: Vec<String>,
    pub tracked_prs: Value,
    pub recent_events: Vec<String>,
    pub run_path: String,

    pub config: RunConfig,
    pub poll: PollStats,
    pub queue: Vec<QueueEntry>,
    pub issues: Vec<IssueState>,
    pub refines: Vec<RefineState>,
    pub blocked_agents: Vec<BlockedAgent>,
    pub events: Vec<RunEvent>,
    pub push: Option<PushQueueView>,
    pub relaunch: Vec<String>,
    pub pull_held: Option<String>,
    pub children: Vec<ChildRun>,
    pub hold_secs: i64,
    /// Server clock when this summary was read (epoch seconds), for age math in the UI.
    pub now: i64,
}

fn runs_root() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude/project-coordinator/runs"))
}

pub fn list_coordinator_runs() -> Vec<CoordinatorRunSummary> {
    let Some(root) = runs_root() else {
        return Vec::new();
    };
    list_combined(&root, &root.with_file_name("products"))
}

/// Single-repo runs plus product runs. A product run stands for its child runs, which are left out.
fn list_combined(runs_root: &Path, products_root: &Path) -> Vec<CoordinatorRunSummary> {
    let mut runs = list_coordinator_runs_in(products_root);
    runs.retain(|r| !r.children.is_empty());
    let covered: HashSet<PathBuf> = runs.iter().flat_map(|r| &r.children).map(|c| PathBuf::from(&c.path)).collect();
    runs.extend(list_coordinator_runs_in(runs_root).into_iter().filter(|r| !covered.contains(Path::new(&r.run_path))));
    runs.sort_by(|a, b| b.id.cmp(&a.id));
    runs
}

pub fn list_coordinator_runs_in(root: &Path) -> Vec<CoordinatorRunSummary> {
    let mut runs = Vec::new();
    let Ok(repo_dirs) = std::fs::read_dir(root) else {
        return runs;
    };

    for repo_entry in repo_dirs.flatten() {
        let repo_path = repo_entry.path();
        if !repo_path.is_dir() {
            continue;
        }
        let repo_dir_name = repo_entry.file_name().to_string_lossy().to_string();
        let Ok(run_entries) = std::fs::read_dir(&repo_path) else {
            continue;
        };

        for run_entry in run_entries.flatten() {
            let run_path = run_entry.path();
            if !run_path.is_dir() {
                continue;
            }
            if let Some(summary) = parse_run_dir(&repo_dir_name, &run_path) {
                runs.push(summary);
            }
        }
    }

    runs.sort_by(|a, b| b.id.cmp(&a.id));
    runs
}

pub fn active_claimed_issues(root: Option<&Path>) -> HashSet<(String, i64)> {
    let default_root = runs_root();
    let Some(base) = root.or(default_root.as_deref()) else {
        return HashSet::new();
    };
    let mut claimed = HashSet::new();
    for run in list_coordinator_runs_in(base) {
        if !run.is_live {
            continue;
        }
        let Some(repo) = run.repo.as_ref() else {
            continue;
        };
        for q in &run.queued_issues {
            if let Ok(num) = q.trim().parse::<i64>() {
                claimed.insert((repo.clone(), num));
            }
        }
        for i in &run.issues {
            if !i.tag.is_empty() {
                continue;
            }
            if let Ok(num) = i.number.parse::<i64>() {
                claimed.insert((repo.clone(), num));
            }
        }
    }
    claimed
}

// ---------- small file helpers ----------

fn read_trim(p: &Path) -> Option<String> {
    std::fs::read_to_string(p)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn read_i64(p: &Path) -> Option<i64> {
    read_trim(p).and_then(|s| s.parse().ok())
}

fn read_json(p: &Path) -> Value {
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

fn jstr(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

fn jbool(v: &Value, k: &str) -> bool {
    match v.get(k) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s == "true",
        _ => false,
    }
}

fn file_age_secs(p: &Path, now: i64) -> Option<i64> {
    let modified = std::fs::metadata(p).ok()?.modified().ok()?;
    let secs = modified
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs() as i64;
    Some((now - secs).max(0))
}

fn epoch_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn hold_secs() -> i64 {
    std::env::var("PC_HOLD")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(DEFAULT_HOLD_SECS)
}

/// `asks_owner` from lib.sh: the last non-empty line is the NEEDS_INPUT status.
fn asks_owner(state: Option<&str>, msg: Option<&str>) -> bool {
    state == Some("waiting")
        && msg
            .and_then(|m| m.lines().rev().find(|l| !l.trim().is_empty()))
            .map(|l| l.trim_start_matches(|c: char| !c.is_ascii_alphabetic()))
            .and_then(|l| l.strip_prefix("COORDINATOR_STATUS:"))
            .is_some_and(|l| l.trim_start().starts_with("NEEDS_INPUT"))
}

fn parse_config(v: &Value, run: &Path) -> RunConfig {
    let parent = jstr(v, "parent_engine").unwrap_or_else(|| "claude".to_string());
    let role = |k: &str| jstr(v, k).unwrap_or_else(|| parent.clone());
    RunConfig {
        refine: jbool(v, "refine"),
        implement_engine: role("implement_engine"),
        implement_model: jstr(v, "implement_model"),
        grind_engine: role("grind_engine"),
        refine_engine: role("refine_engine"),
        own_engines: ["implement", "grind", "refine"]
            .iter()
            .filter(|r| jstr(v, &format!("{r}_engine")).is_some())
            .map(|r| r.to_string())
            .collect(),
        parent_engine: parent.clone(),
        note: read_trim(&run.join("session_note")),
        source: jstr(v, "source"),
        destination: jstr(v, "destination"),
        implement_skill: jstr(v, "implement_skill"),
        product: jstr(v, "product"),
        auto_merge: jbool(v, "auto_merge"),
        merge_gate: jstr(v, "merge_gate"),
        grind: jbool(v, "grind"),
        grind_mode: jstr(v, "grind_mode"),
        push_queue: jbool(v, "push_queue"),
        round_robin: jbool(v, "round_robin"),
    }
}

fn parse_pr(v: &Value) -> PrInfo {
    PrInfo {
        state: jstr(v, "state"),
        merged: v.get("merged").and_then(|x| x.as_bool()),
        mergeable: jstr(v, "mergeable"),
        review: jstr(v, "review"),
        checks: jstr(v, "checks"),
        head: jstr(v, "head"),
        reviews: v.get("reviews").and_then(|x| x.as_i64()),
        activity: v.get("activity").and_then(|x| x.as_i64()),
    }
}

/// `gate_met` from coordinator.sh.
pub fn gate_met(gate: &str, merge_anyway: bool, pr: Option<&PrInfo>, grind_ok: Option<&str>) -> bool {
    if merge_anyway {
        return true;
    }
    let approved = pr.and_then(|p| p.review.as_deref()) == Some("APPROVED");
    let head = pr.and_then(|p| p.head.as_deref());
    let grind = matches!((grind_ok, head), (Some(g), Some(h)) if g == h);
    match gate {
        "approval" => approved,
        "grind" => grind,
        "both" => approved && grind,
        "either" => approved || grind,
        "none" => true,
        _ => false,
    }
}

/// Classify one issue the way `cards_collect` in status-cards.sh does.
fn classify(issue: &mut IssueState, now: i64, hold: i64) {
    let st = issue.status.as_deref().unwrap_or("");
    let state = issue.state.as_deref().unwrap_or("");
    let has_pr = issue.pr.is_some();
    issue.stage = match st {
        "running" | "exiting" | "stopped_hold" | "stopped" => {
            if has_pr {
                2
            } else {
                1
            }
        }
        "grinding" | "grind_hold" => 3,
        "waiting" | "waiting_nowindow" | "merge_pending" => 4,
        _ => 5,
    };
    let (section, needs, slot) = match st {
        "running" => (
            if state == "waiting" { "needs_you" } else { "working" },
            state == "waiting",
            true,
        ),
        "exiting" => ("merge", false, false),
        "grinding" => {
            let gs = issue.grind.as_ref().and_then(|g| g.state.as_deref()).unwrap_or("");
            (if gs == "waiting" { "needs_you" } else { "grinding" }, gs == "waiting", true)
        }
        "grind_hold" | "stopped_hold" => {
            let since = issue.held_since.unwrap_or(now);
            issue.hold_left_secs = Some((hold - (now - since)).max(0));
            ("held", true, true)
        }
        "waiting" | "post_merge" | "after_merge" => {
            let n = state == "waiting" || issue.merge_failed.is_some();
            (if n { "needs_you" } else { "merge" }, n, false)
        }
        "waiting_nowindow" | "merge_pending" => {
            let n = state == "waiting" || issue.merge_failed.is_some();
            (if n { "needs_you" } else { "no_pane" }, n, false)
        }
        "done" | "finished" => ("done", false, false),
        "stopped" => ("stopped", false, false),
        _ => ("working", false, false),
    };
    issue.section = section.to_string();
    issue.needs_you = needs;
    issue.holds_slot = slot;
}

/// Promote at or above this p(waiting).
const WAITING_PROMOTE: f64 = 0.75;
const WAITING_TTL_SECS: i64 = 86_400;

/// The latest agent message worth asking jev about: issues in `working` / `grinding` whose
/// session is not mid-turn. Status-file `needs_you` issues are never re-judged.
pub fn waiting_candidate(issue: &IssueState) -> Option<String> {
    if issue.needs_you {
        return None;
    }
    let (msg, busy) = match issue.section.as_str() {
        "working" => (issue.last_message.as_deref(), issue.state.as_deref() == Some("busy")),
        "grinding" => {
            let g = issue.grind.as_ref();
            (
                g.and_then(|g| g.last_message.as_deref()).or(issue.last_message.as_deref()),
                g.and_then(|g| g.state.as_deref()) == Some("busy"),
            )
        }
        _ => return None,
    };
    let msg = msg?.trim();
    if busy || msg.is_empty() {
        return None;
    }
    Some(msg.to_string())
}

pub fn waiting_question() -> Value {
    crate::services::jev::noul(
        "Is the agent waiting for a human decision or answer before it can continue?",
        Some("It asks a question, needs approval, or is blocked on a choice only the human can make"),
        Some("It reports progress, gives a finished summary, or is still working on its own"),
    )
}

/// Fills `coordinator_session.alive` from the terminal backend.
pub async fn annotate_sessions(pty: &crate::services::pty::PtyManager, runs: &mut [CoordinatorRunSummary]) {
    for run in runs.iter_mut() {
        if let Some(sess) = run.coordinator_session.as_mut() {
            sess.alive = match sess.pty_id.as_deref() {
                Some(id) => pty.is_alive(id).await,
                None => false,
            };
        }
    }
}

/// Records jev's p(waiting) on the issue; promotes it to `needs_you` at or above the threshold.
/// Never touches an issue that already needs you.
pub fn apply_waiting(issue: &mut IssueState, p: f64) {
    if issue.needs_you {
        return;
    }
    issue.jev_waiting = Some(p);
    if p >= WAITING_PROMOTE {
        issue.needs_you = true;
        issue.section = "needs_you".to_string();
        issue.needs_you_reason = Some(format!("Looks blocked on a question (jev {p:.2})"));
    }
}

/// Async post-step over a listing: asks jev about each candidate's latest message (cached, so
/// repeated polls of the same message are free). Fails soft: on any error or timeout the
/// issues keep their status-file classification. Evals run in spawned tasks so a timeout
/// does not cancel them (they still fill the cache for the next poll).
pub async fn annotate_needs_you(pool: &sqlx::SqlitePool, runs: &mut [CoordinatorRunSummary]) {
    if !crate::services::jev::enabled(pool).await {
        return;
    }
    let mut jobs = Vec::new();
    for (ri, run) in runs.iter().enumerate() {
        for (ii, issue) in run.issues.iter().enumerate() {
            if let Some(msg) = waiting_candidate(issue) {
                let pool = pool.clone();
                let h = tokio::spawn(async move {
                    let a = crate::services::jev::eval(
                        &pool,
                        "coordinator.needs_you",
                        serde_json::json!(msg),
                        serde_json::json!({"waiting": waiting_question()}),
                        WAITING_TTL_SECS,
                    )
                    .await
                    .ok()?;
                    a.noul("waiting")
                });
                jobs.push((ri, ii, h));
            }
        }
    }
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(8);
    for (ri, ii, h) in jobs {
        if let Ok(Ok(Some(p))) = tokio::time::timeout_at(deadline, h).await {
            apply_waiting(&mut runs[ri].issues[ii], p);
        }
    }
}

fn parse_issue(run: &Path, n: &str, cfg: &RunConfig, prs: &Value, now: i64, hold: i64) -> IssueState {
    let d = run.join("issues").join(n);
    let f = |name: &str| read_trim(&d.join(name));
    let fi = |name: &str| read_i64(&d.join(name));
    let gd = d.join("grind");
    let grind = if gd.is_dir() {
        Some(GrindState {
            state: read_trim(&gd.join("state")),
            started: read_i64(&gd.join("started")),
            attempts: read_i64(&gd.join("attempts")),
            session_id: read_trim(&gd.join("session_id")),
            last_message: read_trim(&gd.join("last_message")),
            exit_code: read_trim(&gd.join("exit_code")),
            engine: read_trim(&gd.join("engine")),
        })
    } else {
        None
    };
    let pr = fi("pr");
    let pr_info = pr.and_then(|p| prs.get(p.to_string())).map(parse_pr);
    let merge_anyway = d.join("merge_anyway").exists();
    let gate = f("merge_gate")
        .or_else(|| cfg.merge_gate.clone())
        .unwrap_or_else(|| "both".to_string());
    let grind_ok = f("grind_ok");
    let gate_met_v = pr_info
        .as_ref()
        .map(|p| gate_met(&gate, merge_anyway, Some(p), grind_ok.as_deref()));

    let mut issue = IssueState {
        number: n.to_string(),
        title: f("title"),
        status: f("status"),
        state: f("state"),
        pr,
        pr_info,
        gate: Some(gate),
        gate_met: gate_met_v,
        session_id: f("session_id"),
        window_id: f("window_id"),
        last_message: f("last_message"),
        turns: fi("turns"),
        started: fi("started"),
        ended: fi("ended"),
        held_since: fi("held_since"),
        waiting_since: fi("waiting_since"),
        state_age_secs: file_age_secs(&d.join("state"), now),
        grind_ok,
        grind_retries: fi("grind_retries"),
        grind_left: fi("grind_left"),
        merge_anyway,
        no_automerge: d.join("no_automerge").exists(),
        merge_failed: f("merge_failed"),
        merged_by_coordinator: f("merged_by_coordinator"),
        grind,
        engine: f("engine"),
        ..Default::default()
    };
    classify(&mut issue, now, hold);
    let st = issue.status.as_deref().unwrap_or("");
    let open = matches!(st, "running" | "waiting" | "post_merge" | "exiting");
    issue.asks_owner = open && asks_owner(issue.state.as_deref(), issue.last_message.as_deref());
    issue.agent_blocked = (open && d.join("agent_blocked").exists()) || (st == "grinding" && gd.join("agent_blocked").exists());
    if issue.agent_blocked {
        issue.needs_you = true;
        issue.section = "needs_you".to_string();
        issue.needs_you_reason = Some("Its agent hit a usage limit or lost its login".to_string());
    }
    issue
}

fn parse_events(run: &Path, tag: &str, keep: usize) -> (Vec<String>, Vec<RunEvent>) {
    let Some(text) = std::fs::read_to_string(run.join("events.log")).ok() else {
        return (Vec::new(), Vec::new());
    };
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(keep);
    let raw: Vec<String> = lines[start..].iter().map(|l| l.to_string()).collect();
    let events = raw
        .iter()
        .map(|l| {
            let mut parts = l.splitn(4, '\t');
            let time = parts.next().unwrap_or("").to_string();
            let kind = parts.next().unwrap_or("").to_string();
            let issue = parts
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s != "-");
            let message = parts.next().unwrap_or("").to_string();
            if kind.is_empty() {
                RunEvent { time: String::new(), kind: "LOG".into(), issue: None, message: l.clone(), tag: tag.into() }
            } else {
                RunEvent { time, kind, issue, message, tag: tag.into() }
            }
        })
        .collect();
    (raw, events)
}

fn parse_queue(run: &Path, tag: &str, repo: Option<&String>) -> Vec<QueueEntry> {
    std::fs::read_to_string(run.join("queue.tsv"))
        .ok()
        .map(|s| {
            s.lines()
                .filter_map(|l| {
                    let mut p = l.splitn(3, '\t');
                    let number = p.next()?.trim().to_string();
                    if number.is_empty() {
                        return None;
                    }
                    Some(QueueEntry {
                        number,
                        verdict: p.next().unwrap_or("").trim().to_string(),
                        title: p.next().unwrap_or("").trim().to_string(),
                        tag: tag.to_string(),
                        repo: repo.cloned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_push(run: &Path, run_root_home: Option<&Path>) -> PushQueueView {
    let mut view = PushQueueView::default();
    if let Some(home) = run_root_home {
        if let Some(o) = read_trim(&home.join("locks/push/owner")) {
            let (r, n) = o.split_once('\t').unwrap_or(("", o.as_str()));
            let r_path = Path::new(r);
            view.owner_issue = Some(n.trim().to_string());
            view.owner_since = read_i64(&r_path.join("issues").join(n.trim()).join("push_granted"));
            if r_path != run {
                view.owner_other_run = Some(r.to_string());
            }
        }
    }
    if let Ok(s) = std::fs::read_to_string(run.join("push_queue")) {
        for l in s.lines() {
            let mut p = l.split('\t');
            if let (Some(n), Some(t)) = (p.next(), p.next()) {
                if !n.is_empty() {
                    view.waiting.push((n.to_string(), t.trim().parse().unwrap_or(0)));
                }
            }
        }
    }
    if let Ok(s) = std::fs::read_to_string(run.join("push.log")) {
        let lines: Vec<&str> = s.lines().filter(|l| !l.is_empty()).collect();
        for l in &lines[lines.len().saturating_sub(3)..] {
            let p: Vec<&str> = l.split('\t').collect();
            if p.len() >= 2 {
                view.recent.push((
                    p[0].parse().unwrap_or(0),
                    p[1].to_string(),
                    p.get(3).copied().unwrap_or("").to_string(),
                ));
            }
        }
    }
    view
}

fn parse_refines(run: &Path, tag: &str, repo: Option<&String>, queue: &[QueueEntry]) -> Vec<RefineState> {
    let Ok(entries) = std::fs::read_dir(run.join("refine")) else { return Vec::new() };
    let mut out: Vec<RefineState> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| {
            let d = e.path();
            let f = |name: &str| read_trim(&d.join(name));
            let number = e.file_name().to_string_lossy().to_string();
            let (status, state, last_message) = (f("status"), f("state"), f("last_message"));
            let open = status.as_deref() == Some("open");
            let asks = open && asks_owner(state.as_deref(), last_message.as_deref());
            let agent_blocked = open && d.join("agent_blocked").exists();
            RefineState {
                title: queue.iter().find(|q| q.number == number).map(|q| q.title.clone()),
                needs_you: agent_blocked || status.as_deref() == Some("failed") || (open && state.as_deref() == Some("waiting")),
                started: read_i64(&d.join("started")),
                session_id: f("session_id"),
                waiting_since: read_i64(&d.join("waiting_since")),
                engine: f("engine"),
                asks_owner: asks,
                agent_blocked,
                tag: tag.to_string(),
                repo: repo.cloned(),
                number,
                status,
                state,
                last_message,
            }
        })
        .collect();
    out.sort_by_key(|r| r.number.parse::<i64>().unwrap_or(i64::MAX));
    out
}

fn parse_blocked(run: &Path, tag: &str) -> Vec<BlockedAgent> {
    let Ok(entries) = std::fs::read_dir(run.join("blocked")) else { return Vec::new() };
    let mut out: Vec<BlockedAgent> = entries
        .flatten()
        .filter_map(|e| read_trim(&e.path()))
        .map(|s| {
            let mut p = s.splitn(3, '\t');
            BlockedAgent {
                agent: p.next().unwrap_or("").to_string(),
                since: p.next().and_then(|t| t.parse().ok()),
                reason: p.next().unwrap_or("").to_string(),
                tag: tag.to_string(),
            }
        })
        .collect();
    out.sort_by(|a, b| a.agent.cmp(&b.agent));
    out
}

struct RunParts {
    refines: Vec<RefineState>,
    blocked_agents: Vec<BlockedAgent>,
    queue: Vec<QueueEntry>,
    issues: Vec<IssueState>,
    raw_events: Vec<String>,
    events: Vec<RunEvent>,
    relaunch: Vec<String>,
    pull_held: Option<String>,
    prs: Value,
}

fn parse_parts(run: &Path, tag: &str, repo: Option<&String>, cfg: &RunConfig, now: i64, hold: i64) -> RunParts {
    let prs = match read_json(&run.join("prs.json")) {
        Value::Null => Value::Object(Default::default()),
        v => v,
    };
    let mut issues = Vec::new();
    if let Ok(entries) = std::fs::read_dir(run.join("issues")) {
        for e in entries.flatten() {
            if !e.path().is_dir() {
                continue;
            }
            let n = e.file_name().to_string_lossy().to_string();
            let mut i = parse_issue(run, &n, cfg, &prs, now, hold);
            i.tag = tag.to_string();
            i.repo = repo.cloned();
            issues.push(i);
        }
    }
    issues.sort_by_key(|i| i.number.parse::<i64>().unwrap_or(i64::MAX));
    let (raw_events, events) = parse_events(run, tag, 200);
    let mut relaunch = Vec::new();
    if let Ok(entries) = std::fs::read_dir(run.join("control")) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(n) = name.strip_prefix("relaunch-") {
                relaunch.push(n.to_string());
            }
        }
    }
    let pull_held = std::fs::read_to_string(run.join("pull_held"))
        .ok()
        .map(|s| s.chars().take(200).collect::<String>().replace('\n', " "));
    let queue = parse_queue(run, tag, repo);
    RunParts {
        refines: parse_refines(run, tag, repo, &queue),
        blocked_agents: parse_blocked(run, tag),
        queue,
        issues,
        raw_events,
        events,
        relaunch,
        pull_held,
        prs,
    }
}

fn parse_poll(run: &Path) -> PollStats {
    let v = read_json(&run.join("poll_stats.json"));
    let n = |k: &str| v.get(k).and_then(|x| x.as_i64());
    PollStats { calls: n("calls"), last: n("last"), last_ok: n("last_ok"), result: jstr(&v, "result"), every: n("every") }
}

/// The poll to show for a product run: a failing one first, else the latest, among the repos still
/// polling (all of them once every loop has ended).
fn merge_polls(polls: Vec<(bool, PollStats)>) -> PollStats {
    let any_live = polls.iter().any(|(live, _)| *live);
    polls
        .into_iter()
        .filter(|(live, p)| (*live || !any_live) && p.last.is_some())
        .map(|(_, p)| p)
        .max_by_key(|p| (p.result.as_deref() != Some("ok"), p.last))
        .unwrap_or_default()
}

/// Adds a child run's push queue to the product's, naming issues as `<repo name>#<n>`.
fn merge_push(into: &mut PushQueueView, child: PushQueueView, name: &str) {
    // The push slot is machine-wide: every child reads the same owner, and only the owning one knows it as its own.
    if child.owner_issue.is_some() && (child.owner_other_run.is_none() || into.owner_issue.is_none()) {
        into.owner_issue = match child.owner_other_run {
            None => child.owner_issue.map(|n| format!("{name}#{n}")),
            Some(_) => child.owner_issue,
        };
        into.owner_since = child.owner_since;
        into.owner_other_run = child.owner_other_run;
    }
    into.waiting.extend(child.waiting.into_iter().map(|(n, t)| (format!("{name}#{n}"), t)));
    into.recent.extend(child.recent.into_iter().map(|(t, n, r)| (t, format!("{name}#{n}"), r)));
}

fn last_loop_event(events: &[RunEvent]) -> Option<&str> {
    events.iter().rev().map(|e| e.kind.as_str()).find(|k| matches!(*k, "DRAINED" | "LOOP_STARTED" | "LOOP_STOPPED"))
}

pub fn parse_run_dir(repo_dir_name: &str, run_path: &Path) -> Option<CoordinatorRunSummary> {
    let config_path = run_path.join("config.json");
    if !config_path.is_file() {
        return None;
    }
    let now = epoch_now();
    let hold = hold_secs();
    let config_val = read_json(&config_path);
    let mut config = parse_config(&config_val, run_path);

    let repo = jstr(&config_val, "repo");
    let mut launch_path = jstr(&config_val, "launch_path");
    let max_slots = config_val.get("max").and_then(|v| v.as_i64());
    let started = jstr(&config_val, "started");

    let loop_pid = read_trim(&run_path.join("loop.pid")).and_then(|s| s.parse::<i32>().ok());
    let is_live = crate::services::coordinator_control::loop_alive(run_path).is_some();

    let mut poll = parse_poll(run_path);

    let mut parts = parse_parts(run_path, "", repo.as_ref(), &config, now, hold);

    let pc_home = run_path.parent().and_then(|p| p.parent()).and_then(|p| p.parent());
    let mut push = config.push_queue.then(|| parse_push(run_path, pc_home));

    // Product run: merge every child run into one view, tagged by repo name.
    let child_dirs = crate::services::coordinator_control::children(run_path);
    let mut children = Vec::new();
    let mut drained = !child_dirs.is_empty() || last_loop_event(&parts.events) == Some("DRAINED");
    if !child_dirs.is_empty() {
        let mut polls = Vec::new();
        for (name, cpath) in &child_dirs {
            let cpath = cpath.as_path();
            let ccfg_val = read_json(&cpath.join("config.json"));
            let ccfg = parse_config(&ccfg_val, cpath);
            let crepo = jstr(&ccfg_val, "repo");
            // Every child has the run's settings; the product's own config holds only the shared limit.
            if children.is_empty() {
                config = RunConfig { product: None, destination: config.destination.or(ccfg.destination.clone()), ..ccfg.clone() };
            }
            // Sessions of the product itself run in the Documentation Repo.
            if launch_path.is_none() || (crepo.is_some() && crepo == repo) {
                launch_path = jstr(&ccfg_val, "launch_path").or(launch_path);
            }
            children.push(ChildRun { name: name.clone(), repo: crepo.clone(), path: cpath.to_string_lossy().to_string() });
            let live = crate::services::coordinator_control::loop_alive(cpath).is_some();
            polls.push((live, parse_poll(cpath)));
            if ccfg.push_queue {
                merge_push(push.get_or_insert_with(PushQueueView::default), parse_push(cpath, pc_home), name);
            }
            let cp = parse_parts(cpath, name, crepo.as_ref(), &ccfg, now, hold);
            drained &= last_loop_event(&cp.events) == Some("DRAINED");
            parts.queue.extend(cp.queue);
            parts.issues.extend(cp.issues);
            parts.refines.extend(cp.refines);
            // One decision on an agent covers every repo it is blocked in.
            for b in cp.blocked_agents {
                if !parts.blocked_agents.iter().any(|x| x.agent == b.agent) {
                    parts.blocked_agents.push(b);
                }
            }
            parts.events.extend(cp.events);
            parts.relaunch.extend(cp.relaunch.into_iter().map(|n| format!("{name}#{n}")));
            if parts.pull_held.is_none() {
                parts.pull_held = cp.pull_held.map(|m| format!("{name}: {m}"));
            }
        }
        poll = merge_polls(polls);
        if let Some(p) = push.as_mut() {
            p.waiting.sort_by_key(|w| w.1);
            p.recent.sort_by_key(|r| r.0);
            p.recent = p.recent.split_off(p.recent.len().saturating_sub(3));
        }
        parts.events.sort_by(|a, b| a.time.cmp(&b.time));
        let start = parts.events.len().saturating_sub(200);
        parts.events = parts.events.split_off(start);
    }

    let queued_issues = parts
        .queue
        .iter()
        .filter(|q| q.tag.is_empty())
        .map(|q| q.number.clone())
        .collect();
    let recent_events = {
        let s = parts.raw_events.len().saturating_sub(50);
        parts.raw_events[s..].to_vec()
    };

    let loop_state = if is_live {
        "running"
    } else if drained {
        "drained"
    } else {
        "paused"
    }
    .to_string();
    let meta = crate::services::coordinator_control::read_meta(run_path);
    let terminal = meta.terminal.clone();
    let coordinator_session = meta.coordinator_run_id.clone().map(|run_id| CoordinatorSession {
        run_id,
        pty_id: meta.coordinator_pty_id.clone(),
        alive: false,
    });

    let id = run_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    Some(CoordinatorRunSummary {
        id,
        repo_dir: repo_dir_name.to_string(),
        repo,
        launch_path,
        max_slots,
        started,
        is_live,
        loop_state,
        terminal,
        coordinator_session,
        loop_pid,
        poll_calls: poll.calls,
        poll_result: poll.result.clone(),
        queued_issues,
        tracked_prs: parts.prs,
        recent_events,
        run_path: run_path.to_string_lossy().to_string(),
        config,
        poll,
        queue: parts.queue,
        issues: parts.issues,
        refines: parts.refines,
        blocked_agents: parts.blocked_agents,
        events: parts.events,
        push,
        relaunch: parts.relaunch,
        pull_held: parts.pull_held,
        children,
        hold_secs: hold,
        now,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn w(p: &Path, s: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, s).unwrap();
    }

    #[test]
    fn parses_coordinator_run_directory() {
        let tmp = TempDir::new().unwrap();
        let run_dir = tmp.path().join("org-repo/20261209-120000");
        w(
            &run_dir.join("config.json"),
            r#"{"repo":"org/repo","max":3,"launch_path":"/tmp/repo","started":"2026-12-09 12:00:00","auto_merge":true,"merge_gate":"approval","grind":true,"grind_mode":"simple"}"#,
        );
        w(&run_dir.join("poll_stats.json"), r#"{"calls":12,"last":100,"result":"ok","every":60}"#);
        w(
            &run_dir.join("queue.tsv"),
            "101\tok\tFirst\n102\tblocked:#101\tSecond\n",
        );
        w(
            &run_dir.join("events.log"),
            "2026-12-09 12:00:01\tLAUNCHED\t103\tThird\n2026-12-09 12:00:02\tPOLL_OK\t-\tok\n",
        );
        let i = run_dir.join("issues/103");
        w(&i.join("status"), "running\n");
        w(&i.join("state"), "waiting\n");
        w(&i.join("title"), "Third\n");
        w(&i.join("session_id"), "t54\n");
        let j = run_dir.join("issues/104");
        w(&j.join("status"), "waiting_nowindow\n");
        w(&j.join("state"), "ended\n");
        w(&j.join("pr"), "7\n");
        w(
            &run_dir.join("prs.json"),
            r#"{"7":{"state":"OPEN","merged":false,"mergeable":"MERGEABLE","review":"APPROVED","checks":"SUCCESS","head":"abc"}}"#,
        );

        let runs = list_coordinator_runs_in(tmp.path());
        assert_eq!(runs.len(), 1);
        let r = &runs[0];
        assert_eq!(r.repo.as_deref(), Some("org/repo"));
        assert_eq!(r.max_slots, Some(3));
        assert_eq!(r.queued_issues, vec!["101", "102"]);
        assert_eq!(r.queue[1].verdict, "blocked:#101");
        assert_eq!(r.queue[0].title, "First");
        assert!(r.config.auto_merge && r.config.grind);
        assert_eq!(r.poll.every, Some(60));
        assert_eq!(r.events.len(), 2);
        assert_eq!(r.events[0].kind, "LAUNCHED");
        assert_eq!(r.events[0].issue.as_deref(), Some("103"));
        assert_eq!(r.events[1].issue, None);
        assert!(!r.is_live);
        assert_eq!(r.loop_state, "paused");

        let a = r.issues.iter().find(|i| i.number == "103").unwrap();
        assert_eq!(a.section, "needs_you");
        assert!(a.needs_you && a.holds_slot);
        assert_eq!(a.session_id.as_deref(), Some("t54"));
        assert_eq!(a.stage, 1);

        let b = r.issues.iter().find(|i| i.number == "104").unwrap();
        assert_eq!(b.section, "no_pane");
        assert_eq!(b.stage, 4);
        assert_eq!(b.pr_info.as_ref().unwrap().checks.as_deref(), Some("SUCCESS"));
        assert_eq!(b.gate_met, Some(true));
    }

    #[test]
    fn product_run_replaces_its_child_runs() {
        let tmp = TempDir::new().unwrap();
        let (runs, products) = (tmp.path().join("runs"), tmp.path().join("products"));
        let prod = products.join("o-wiki/20261231-194734");
        let (wiki, back) = (runs.join("o-wiki/20261231-194735"), runs.join("o-back/20261231-194737"));
        w(&prod.join("config.json"), r#"{"kind":"product","repo":"o/wiki","destination":"d","max":15}"#);
        w(&prod.join("children"), &format!("backend\t{}\nwiki\t{}\n", back.display(), wiki.display()));
        for (dir, repo) in [(&wiki, "o/wiki"), (&back, "o/back")] {
            w(
                &dir.join("config.json"),
                &format!(r#"{{"repo":"{repo}","product":"{}","max":5,"launch_path":"/src/{repo}","grind":true,"push_queue":true,"parent_engine":"claude:box"}}"#, prod.display()),
            );
            w(&dir.join("issues/7/status"), "running");
            w(&dir.join("blocked/claude_box"), "claude:box\t100\tlimit\n");
            w(&dir.join("push_queue"), "7\t50\n");
        }
        w(&wiki.join("poll_stats.json"), r#"{"calls":3,"last":100,"result":"ok","every":60}"#);
        w(&back.join("poll_stats.json"), r#"{"calls":9,"last":90,"result":"failed","every":60}"#);
        w(&wiki.join("events.log"), "2026-12-31 20:00:00\tDRAINED\t-\tdone\n");
        w(&back.join("events.log"), "2026-12-31 19:50:00\tLOOP_STOPPED\t-\tx\n");
        w(&tmp.path().join("locks/push/owner"), &format!("{}\t7", back.display()));
        // A lone run, a child whose product folder is gone, and a product that never got a child.
        w(&runs.join("o-x/1/config.json"), r#"{"repo":"o/x","max":3}"#);
        w(&runs.join("o-y/2/config.json"), r#"{"repo":"o/y","product":"/gone","max":3}"#);
        w(&products.join("o-wiki/3/config.json"), r#"{"kind":"product","repo":"o/wiki"}"#);

        let list = list_combined(&runs, &products);
        assert_eq!(list.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["20261231-194734", "2", "1"]);
        let r = &list[0];
        assert_eq!(r.max_slots, Some(15));
        assert_eq!(r.launch_path.as_deref(), Some("/src/o/wiki"));
        assert!(r.config.grind && r.config.product.is_none());
        assert_eq!((r.config.parent_engine.as_str(), r.config.destination.as_deref()), ("claude:box", Some("d")));
        assert_eq!(r.issues.iter().map(|i| (i.tag.as_str(), i.repo.as_deref().unwrap())).collect::<Vec<_>>(), [("backend", "o/back"), ("wiki", "o/wiki")]);
        assert_eq!(r.blocked_agents.len(), 1);
        assert_eq!((r.poll.calls, r.poll.result.as_deref()), (Some(9), Some("failed")));
        let push = r.push.as_ref().unwrap();
        assert_eq!(push.owner_issue.as_deref(), Some("backend#7"));
        assert!(push.owner_other_run.is_none() && push.waiting.len() == 2);
        // One repo drained is not the whole run drained.
        assert_eq!(r.loop_state, "paused");
        w(&back.join("events.log"), "2026-12-31 20:01:00\tDRAINED\t-\tdone\n");
        assert_eq!(list_combined(&runs, &products)[0].loop_state, "drained");
        // A child loop on its own keeps the product live.
        w(&back.join("loop.pid"), &std::process::id().to_string());
        assert!(list_combined(&runs, &products)[0].is_live);
    }

    #[test]
    fn reads_agents_questions_and_refinements() {
        let tmp = TempDir::new().unwrap();
        let run = tmp.path().join("o-r/1");
        w(&run.join("config.json"), r#"{"repo":"o/r","refine":true,"parent_engine":"claude:box","implement_engine":"","grind_engine":"claude"}"#);
        w(&run.join("queue.tsv"), "3\tnot-refined\tThird\n");
        w(&run.join("session_note"), "no Docker\n");
        w(&run.join("blocked/claude_box"), "claude:box\t100\tYou've hit your session limit\n");
        for (n, msg, blocked) in [("1", "Q?\n1. a\n**COORDINATOR_STATUS: NEEDS_INPUT**\n", false), ("2", "x", true)] {
            let d = run.join("issues").join(n);
            w(&d.join("status"), "running");
            w(&d.join("state"), if blocked { "busy" } else { "waiting" });
            w(&d.join("last_message"), msg);
            w(&d.join("engine"), "claude:box");
            if blocked {
                w(&d.join("agent_blocked"), "");
            }
        }
        w(&run.join("refine/3/status"), "failed");
        let r = &list_coordinator_runs_in(tmp.path())[0];
        assert!(r.config.refine);
        assert_eq!((r.config.implement_engine.as_str(), r.config.grind_engine.as_str()), ("claude:box", "claude"));
        assert_eq!(r.config.own_engines, ["grind"]);
        assert_eq!(r.config.note.as_deref(), Some("no Docker"));
        assert!(r.issues[0].asks_owner && !r.issues[0].agent_blocked);
        assert!(r.issues[1].agent_blocked && r.issues[1].section == "needs_you" && !r.issues[1].asks_owner);
        assert_eq!(r.blocked_agents[0].agent, "claude:box");
        assert!(r.blocked_agents[0].reason.contains("session limit"));
        assert!(r.refines[0].needs_you);
        assert_eq!(r.refines[0].title.as_deref(), Some("Third"));
        // A run from before agents: everything on the main account.
        let old = parse_config(&serde_json::json!({"implement_engine":"claude"}), tmp.path());
        assert_eq!((old.parent_engine.as_str(), old.refine_engine.as_str()), ("claude", "claude"));
    }

    #[test]
    fn gate_logic_matches_coordinator() {
        let pr = PrInfo { review: Some("APPROVED".into()), head: Some("h1".into()), ..Default::default() };
        assert!(gate_met("approval", false, Some(&pr), None));
        assert!(!gate_met("both", false, Some(&pr), None));
        assert!(gate_met("both", false, Some(&pr), Some("h1")));
        assert!(!gate_met("grind", false, Some(&pr), Some("old")));
        assert!(gate_met("either", false, Some(&pr), None));
        assert!(gate_met("grind", true, Some(&pr), None));
        assert!(!gate_met("bogus", false, Some(&pr), Some("h1")));
    }

    #[test]
    fn held_issue_reports_time_left() {
        let mut i = IssueState {
            status: Some("grind_hold".into()),
            held_since: Some(1000),
            ..Default::default()
        };
        classify(&mut i, 1300, 1200);
        assert_eq!(i.section, "held");
        assert_eq!(i.hold_left_secs, Some(900));
        assert!(i.needs_you);
    }

    #[test]
    fn jev_waiting_promotes_working_but_never_demotes() {
        let mut i = IssueState {
            status: Some("running".into()),
            state: Some("idle".into()),
            last_message: Some("Which approach do you prefer, A or B?".into()),
            ..Default::default()
        };
        classify(&mut i, 0, 1200);
        assert_eq!(i.section, "working");
        assert!(waiting_candidate(&i).is_some());
        apply_waiting(&mut i, 0.5);
        assert_eq!(i.section, "working");
        assert_eq!(i.jev_waiting, Some(0.5));
        apply_waiting(&mut i, 0.87);
        assert_eq!(i.section, "needs_you");
        assert!(i.needs_you);
        assert_eq!(i.needs_you_reason.as_deref(), Some("Looks blocked on a question (jev 0.87)"));
        // status-file needs_you stays, untouched, and is not a candidate
        let mut w = IssueState { status: Some("running".into()), state: Some("waiting".into()), ..Default::default() };
        classify(&mut w, 0, 1200);
        assert!(waiting_candidate(&w).is_none());
        apply_waiting(&mut w, 0.0);
        assert!(w.needs_you && w.jev_waiting.is_none());
        // busy session is not judged
        let mut b = IssueState { status: Some("running".into()), state: Some("busy".into()), last_message: Some("x".into()), ..Default::default() };
        classify(&mut b, 0, 1200);
        assert!(waiting_candidate(&b).is_none());
    }
}
