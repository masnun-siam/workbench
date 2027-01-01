use std::{collections::HashMap, sync::Arc};

use chrono::Utc;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::sync::{broadcast, Notify};
use uuid::Uuid;

use crate::models::{PendingQuestion, RunEventRecord, RunRecord};

use super::transcript;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunStreamItem {
    pub run_id: String,
    pub kind: String, // "event" | "status" | "activity"
    pub event: Option<RunEventRecord>,
    pub status: Option<String>,
    pub pending_question: Option<PendingQuestion>,
    /// Terminal activity from hc (`working` | `blocked` | `done` | `idle`), on "activity" items.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<String>,
}

impl RunStreamItem {
    fn status(run_id: &str, status: &str, pending_question: Option<PendingQuestion>) -> Self {
        Self {
            run_id: run_id.to_string(),
            kind: "status".to_string(),
            event: None,
            status: Some(status.to_string()),
            pending_question,
            activity: None,
        }
    }
}

/// Every run lives in a terminal (hc when installed). Its Pretty view is built by following the
/// agent's transcript on disk, so the same session can be watched raw or rendered.
pub struct RunManager {
    pool: SqlitePool,
    broadcasters: DashMap<String, broadcast::Sender<RunStreamItem>>,
    pub queue_notify: Arc<Notify>,
    /// Terminal backend (set once at startup).
    pty: std::sync::OnceLock<Arc<crate::services::pty::PtyManager>>,
    /// Serialises transcript ingestion per run (watcher tick vs. reconcile).
    ingest_locks: DashMap<String, Arc<tokio::sync::Mutex<()>>>,
    /// App config (set once at startup): adapters read endpoint API keys from it.
    config: std::sync::OnceLock<crate::config::AppConfig>,
    /// Last transcript poll of runs on other machines (they are polled at most every 3s).
    remote_polled: DashMap<String, std::time::Instant>,
    /// One answer at a time per run: the owner's click and the proxy must not both type.
    reply_locks: DashMap<String, Arc<tokio::sync::Mutex<()>>>,
}

/// Minimum time between transcript polls of one remote run (each poll is an SSH round trip).
const REMOTE_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(3);

/// Whether a run on `host_name` can be observed now: the hub always, a machine only while
/// `hc ls` reports it connected.
pub fn host_observable(machines: &HashMap<String, String>, host_id: Option<&str>) -> bool {
    match host_id.filter(|s| !s.is_empty()) {
        None => true,
        Some(id) => crate::services::hosts::host_view(Some(id))
            .0
            .is_some_and(|name| machines.get(&name).map(String::as_str) == Some("connected")),
    }
}

impl RunManager {
    pub fn new(pool: SqlitePool) -> Arc<Self> {
        Arc::new(Self {
            pool,
            broadcasters: DashMap::new(),
            queue_notify: Arc::new(Notify::new()),
            pty: std::sync::OnceLock::new(),
            ingest_locks: DashMap::new(),
            config: std::sync::OnceLock::new(),
            remote_polled: DashMap::new(),
            reply_locks: DashMap::new(),
        })
    }

    pub fn set_config(&self, config: crate::config::AppConfig) {
        let _ = self.config.set(config);
    }

    pub fn set_pty(&self, pty: Arc<crate::services::pty::PtyManager>) {
        let _ = self.pty.set(pty);
    }

    fn pty(&self) -> anyhow::Result<Arc<crate::services::pty::PtyManager>> {
        self.pty
            .get()
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("terminal backend not available"))
    }

    async fn load(&self, run_id: &str) -> anyhow::Result<RunRecord> {
        Ok(sqlx::query_as("SELECT * FROM runs WHERE id = ?")
            .bind(run_id)
            .fetch_one(&self.pool)
            .await?)
    }

    async fn terminal_alive(&self, run: &RunRecord) -> bool {
        match (self.pty.get(), run.pty_session_id.as_deref()) {
            (Some(pty), Some(sid)) => pty.is_alive(sid).await,
            _ => false,
        }
    }

    /// Opens (or re-attaches) the run's terminal. A run that never started launches its prompt
    /// (Claude with a fixed `--session-id`); a run whose terminal is gone resumes its
    /// conversation, submitting `prompt` first when given.
    pub async fn open_terminal(self: &Arc<Self>, run_id: &str) -> anyhow::Result<RunRecord> {
        self.open_terminal_with(run_id, None).await
    }

    /// The user wrote to this session: it may be nudged again.
    pub async fn reset_idle_nudges(&self, run_id: &str) {
        let _ = sqlx::query("UPDATE runs SET idle_nudges = 0 WHERE id = ? AND idle_nudges > 0")
            .bind(run_id)
            .execute(&self.pool)
            .await;
    }

    /// Types `text` into the live terminal of an idle run and counts it as a nudge.
    pub async fn nudge(&self, run: &RunRecord, text: &str) -> anyhow::Result<()> {
        let Some(sid) = run.pty_session_id.as_deref() else {
            anyhow::bail!("run has no terminal");
        };
        if !self.terminal_alive(run).await {
            anyhow::bail!("terminal is not alive");
        }
        self.pty()?.send_text(sid, text, false).await?;
        sqlx::query("UPDATE runs SET idle_nudges = idle_nudges + 1 WHERE id = ?")
            .bind(&run.id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The machine a run lives on, ready to launch on (home known); None for hub runs.
    async fn launch_host(&self, run: &RunRecord) -> anyhow::Result<Option<crate::services::hosts::HostCtx>> {
        use crate::services::hosts;
        let Some(id) = run.host_id.as_deref().filter(|s| !s.is_empty()) else { return Ok(None) };
        let rec = hosts::get_host(&self.pool, id).await?.ok_or_else(|| anyhow::anyhow!("The machine of this run is no longer known"))?;
        // A terminal on an offline machine is out of sight, not gone: never relaunch over it.
        if hosts::host_view(Some(id)).1.as_deref() != Some("connected") {
            anyhow::bail!("{} is offline", rec.name);
        }
        let mut home = rec.home.clone().unwrap_or_default();
        if home.is_empty() {
            home = hosts::refresh_health(&self.pool, &rec, "connected").await.home.unwrap_or_default();
        }
        anyhow::ensure!(!home.is_empty(), "Cannot reach {} to launch the run", rec.name);
        Ok(Some(hosts::HostCtx { id: rec.id, name: rec.name, home }))
    }

    async fn open_terminal_with(self: &Arc<Self>, run_id: &str, prompt: Option<&str>) -> anyhow::Result<RunRecord> {
        use crate::services::adapters::{self, EnvCtx, LaunchReq, ResumeReq, SkillDelivery};
        use crate::services::pty::PtyLaunch;
        let run = self.load(run_id).await?;

        if self.terminal_alive(&run).await {
            if let (Some(p), Some(sid)) = (prompt, run.pty_session_id.as_deref()) {
                self.pty()?.send_text(sid, p, false).await?;
                self.reset_idle_nudges(&run.id).await;
            }
            return Ok(run);
        }

        let adapter = adapters::require(&run.engine).map_err(|e| anyhow::anyhow!(e))?;
        // The run's own choice, else the Settings default of its engine (resolved at every
        // launch and resume, never frozen into the run).
        let settings = crate::db::get_settings(&self.pool).await.unwrap_or_default();
        // A disabled agent blocks only a fresh launch; resuming an existing run still works.
        if run.started_at.is_none() && !settings.agent_enabled(&run.engine) {
            anyhow::bail!("Agent '{}' is disabled in Settings", run.engine);
        }
        let (model, effort) = adapters::effective_choice(&settings, &run.engine, run.model.as_deref(), run.effort.as_deref());
        let run_dir = adapters::run_dir(&run.id);
        let host = self.launch_host(&run).await?;
        let fresh = run.started_at.is_none();
        let mut session_id = run.provider_session_id.clone().filter(|s| !s.is_empty());
        let mut cursor = run.transcript_cursor;
        let mut sent_prompt = run.sent_prompt.clone();
        let mut skill_path = run.skill_path.clone();
        let (argv, event_kind) = if fresh {
            if adapter.assigns_session_id() && session_id.is_none() {
                session_id = Some(adapter.new_session_id());
            }
            cursor = Some(adapter.initial_cursor());
            // Agents that cannot expand a slash skill get it as a file to read.
            // If `sent_prompt` was already set (e.g. a spilled handoff.md), use it verbatim.
            let mut typed = sent_prompt.clone().unwrap_or_else(|| run.prompt.clone());
            if sent_prompt.is_none() && adapter.skill_delivery() == SkillDelivery::Inline {
                if let Some(path) = adapters::skill_inline::run_skill_path(&run.id) {
                    let skills = super::skills::discover_skills();
                    match adapters::skill_inline::deliver(&run.prompt, &skills, adapter.tool_preamble(), &path) {
                        Ok(Some(d)) => {
                            typed = d.prompt.clone();
                            sent_prompt = Some(d.prompt);
                            skill_path = Some(d.skill_md.to_string_lossy().to_string());
                        }
                        Ok(None) => {}
                        Err(e) => tracing::warn!(run = %run.id, error = ?e, "could not write skill.md; sending the prompt as is"),
                    }
                }
            }
            (
                adapter.launch_argv(&LaunchReq {
                    prompt: &typed,
                    permission_mode: &run.permission_mode,
                    cwd: &run.repo_path,
                    model: model.as_deref(),
                    effort: effort.as_deref(),
                    session_id: session_id.as_deref(),
                    run_dir: run_dir.as_deref(),
                }),
                "terminal_started",
            )
        } else {
            let Some(sid) = session_id.clone() else {
                anyhow::bail!("This run has no provider session ID to resume in a terminal");
            };
            if cursor.is_none() {
                // An old headless run: its history is already in the timeline.
                cursor = Some(adapter.transcript_end(&run.engine, &run.repo_path, &sid, host.as_ref()).await);
            }
            (
                adapter.resume_argv(&ResumeReq {
                    session_id: &sid,
                    permission_mode: &run.permission_mode,
                    cwd: &run.repo_path,
                    model: model.as_deref(),
                    effort: effort.as_deref(),
                    prompt,
                    run_dir: run_dir.as_deref(),
                }),
                "terminal_resumed",
            )
        };

        let mut env = adapter
            .extra_env(&EnvCtx { pool: &self.pool, config: self.config.get() }, &run)
            .await?;
        if let Some(dir) = run_dir.as_deref() {
            adapter.prepare_launch(dir).await?;
        }
        let pty = self.pty()?;
        let mut argv = argv;
        adapters::profiles::wrap(&run.engine, &mut argv, &mut env);
        let mut remote_script: Option<(String, String)> = None;
        if let Some(h) = &host {
            // The run dir (inline skill, structured transcript/control files, spilled handoff)
            // is written on the hub; the agent reads it on its machine, so mirror it and point
            // argv and env at the copy.
            let local_dir = run_dir.clone().ok_or_else(|| anyhow::anyhow!("no home directory for the run dir"))?;
            tokio::fs::create_dir_all(&local_dir).await?;
            let remote_dir = crate::services::hosts::remote_run_dir(&h.home, &run.id);
            let rw = |s: &str| crate::services::hosts::rewrite_run_dir(s, &local_dir, &remote_dir);
            argv = argv.iter().map(|a| rw(a)).collect();
            env = env.into_iter().map(|(k, v)| (k, rw(&v))).collect();
            if !env.is_empty() && !argv.is_empty() {
                // Secrets stay out of argv (`ps`, hc state): a 0700 launcher script `exec`s the agent.
                crate::services::pty::write_launch_script(&local_dir, &env, &argv)?;
                argv = vec![format!("{remote_dir}/launch.sh")];
                env = Vec::new();
                remote_script = Some((h.name.clone(), argv[0].clone()));
            }
            crate::services::hosts::mirror_run_dir(h, &local_dir, &remote_dir).await?;
            if remote_script.is_some() {
                let _ = tokio::fs::remove_file(local_dir.join("launch.sh")).await;
            }
        }
        let launch = PtyLaunch {
            argv,
            command_label: run.engine.clone(),
            labels: vec![("workbench_run".to_string(), run.id.clone())],
            env,
        };
        let name = format!("wb-{}", &run.id[..8.min(run.id.len())]);
        let info = pty
            .launch(&run.repo_path, launch, Some(&name), 120, 32, host.as_ref().map(|h| h.name.as_str()))
            .await;
        if let Some((machine, path)) = remote_script {
            // The script `exec`s the agent; give the shell a moment to read it, then drop the secrets.
            crate::services::hosts::delete_remote_launch_script_later(machine, path);
        }
        let info = info?;

        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE runs SET status = 'interactive',
             mode = CASE WHEN mode IN ('coordinator', 'proxy') THEN mode ELSE 'interactive' END, pty_session_id = ?, provider_session_id = ?,
             transcript_cursor = ?, activity = 'working', started_at = COALESCE(started_at, ?), finished_at = NULL,
             pending_question_json = NULL, idle_since = NULL, auto_end_checked_at = NULL,
             sent_prompt = ?, skill_path = ? WHERE id = ?",
        )
        .bind(&info.id)
        .bind(&session_id)
        .bind(cursor)
        .bind(&now)
        .bind(&sent_prompt)
        .bind(&skill_path)
        .bind(run_id)
        .execute(&self.pool)
        .await?;
        let seq = self.next_seq(run_id).await;
        let mut payload = json!({ "terminal": info.id, "backend": info.backend });
        if let Some(p) = &skill_path {
            payload["skill_md"] = json!(p);
        }
        let _ = self.record_event(run_id, seq, event_kind, payload, None).await;
        self.emit(RunStreamItem::status(run_id, "interactive", None));
        self.load(run_id).await
    }

    /// Marks runs whose terminal is gone as completed, after reading the last of their transcript.
    pub async fn reconcile_terminals(&self) -> anyhow::Result<usize> {
        let rows: Vec<RunRecord> =
            sqlx::query_as("SELECT * FROM runs WHERE status IN ('interactive', 'handed_off') AND mode != 'frontdoor'")
                .fetch_all(&self.pool)
                .await?;
        if rows.is_empty() {
            return Ok(0);
        }
        let Some(pty) = self.pty.get() else { return Ok(0) };
        let (sessions, machines) = pty.list_sessions_with_machines().await;
        let live: std::collections::HashSet<String> = sessions
            .into_iter()
            .filter(|s| s.state != "exited" && s.state != "dead")
            .map(|s| s.id)
            .collect();
        let now = Utc::now().to_rfc3339();
        let mut closed = 0;
        for run in rows {
            // A run on an offline machine is not gone, only out of sight: leave it alone.
            if !host_observable(&machines, run.host_id.as_deref()) {
                continue;
            }
            if run.pty_session_id.as_deref().is_some_and(|s| live.contains(s)) {
                continue;
            }
            let _ = self.ingest_transcript(&run).await;
            sqlx::query("UPDATE runs SET status = 'completed', activity = NULL, pending_question_json = NULL, finished_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&run.id)
                .execute(&self.pool)
                .await?;
            self.emit(RunStreamItem::status(&run.id, "completed", None));
            closed += 1;
        }
        if closed > 0 {
            self.queue_notify.notify_one();
        }
        Ok(closed)
    }

    /// One watcher tick: refresh terminal activity and read new transcript entries for every
    /// live run.
    pub async fn sync_live_runs(&self) -> anyhow::Result<()> {
        let rows: Vec<RunRecord> =
            sqlx::query_as("SELECT * FROM runs WHERE status IN ('interactive', 'handed_off') AND mode != 'frontdoor'")
                .fetch_all(&self.pool)
                .await?;
        if rows.is_empty() {
            return Ok(());
        }
        let (activity, machines): (HashMap<String, String>, HashMap<String, String>) = match self.pty.get() {
            Some(pty) => {
                let (sessions, machines) = pty.list_sessions_with_machines().await;
                let activity = sessions
                    .into_iter()
                    .filter_map(|s| {
                        let a = if s.backend == "local" { Some("working".to_string()) } else { s.status };
                        a.map(|a| (s.id, a))
                    })
                    .collect();
                (activity, machines)
            }
            None => (HashMap::new(), HashMap::new()),
        };
        let mut freed_slot = false;
        for run in rows {
            if !host_observable(&machines, run.host_id.as_deref()) {
                continue; // offline machine: no completion, no activity change
            }
            let reported = run.pty_session_id.as_deref().and_then(|id| activity.get(id));
            if let Some(a) = reported {
                // The dialog left the screen: a prompt answered in the terminal is settled.
                if run.host_id.is_none() && run.activity.as_deref() == Some("blocked") && a != "blocked" {
                    self.settle_permissions(&run).await?;
                }
                if run.activity.as_deref() != Some(a.as_str()) {
                    sqlx::query("UPDATE runs SET activity = ? WHERE id = ?")
                        .bind(a)
                        .bind(&run.id)
                        .execute(&self.pool)
                        .await?;
                    freed_slot |= matches!(a.as_str(), "done" | "idle");
                    self.emit(RunStreamItem {
                        run_id: run.id.clone(),
                        kind: "activity".to_string(),
                        event: None,
                        status: None,
                        pending_question: None,
                        activity: Some(a.clone()),
                    });
                }
            }
            // Idle clock for auto-end: starts when the activity turns done/idle, resets otherwise.
            let current = reported.map(String::as_str).or(run.activity.as_deref());
            if matches!(current, Some("done" | "idle")) {
                if run.idle_since.is_none() {
                    sqlx::query("UPDATE runs SET idle_since = ?, auto_end_checked_at = NULL WHERE id = ? AND idle_since IS NULL")
                        .bind(Utc::now().to_rfc3339())
                        .bind(&run.id)
                        .execute(&self.pool)
                        .await?;
                }
            } else if run.idle_since.is_some() || run.auto_end_checked_at.is_some() {
                sqlx::query("UPDATE runs SET idle_since = NULL, auto_end_checked_at = NULL WHERE id = ?")
                    .bind(&run.id)
                    .execute(&self.pool)
                    .await?;
            }
            if run.host_id.is_some() {
                // One SSH round trip per poll: remote runs are followed every ~3s, and only
                // engines with a remote transcript reader (Claude) have anything to read.
                let due = self.remote_polled.get(&run.id).is_none_or(|t| t.elapsed() >= REMOTE_POLL_INTERVAL);
                if !due {
                    continue;
                }
                self.remote_polled.insert(run.id.clone(), std::time::Instant::now());
            }
            if let Err(err) = self.ingest_transcript(&run).await {
                tracing::debug!(run = %run.id, error = ?err, "transcript ingest");
            }
            // After the transcript, so an answer it already holds is known. On another machine
            // the check costs a round trip: only when the agent is waiting for something.
            if run.host_id.is_none() || current == Some("blocked") {
                if let Err(err) = self.ingest_question(&run).await {
                    tracing::debug!(run = %run.id, error = ?err, "question ingest");
                }
            }
        }
        if freed_slot {
            self.queue_notify.notify_one();
        }
        Ok(())
    }

    /// Flushes any unread transcript entries for `run_id` into `run_events`.
    pub async fn flush_transcript(&self, run_id: &str) -> anyhow::Result<()> {
        let run = self.load(run_id).await?;
        self.ingest_transcript(&run).await
    }

    /// Reads transcript entries past the run's cursor into `run_events`.
    async fn ingest_transcript(&self, run: &RunRecord) -> anyhow::Result<()> {
        let lock = self
            .ingest_locks
            .entry(run.id.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone();
        let _guard = lock.lock().await;
        // Re-read: the cursor may have moved while we waited for the lock.
        let run = self.load(&run.id).await?;
        let Some(cursor) = run.transcript_cursor else { return Ok(()) };
        let Some(adapter) = super::adapters::get(&run.engine) else { return Ok(()) };
        let claimed: Vec<String> = if run.provider_session_id.as_deref().is_none_or(str::is_empty) {
            sqlx::query_as::<_, (String,)>(
                "SELECT provider_session_id FROM runs WHERE engine = ? AND provider_session_id IS NOT NULL",
            )
            .bind(&run.engine)
            .fetch_all(&self.pool)
            .await?
            .into_iter()
            .map(|r| r.0)
            .collect()
        } else {
            Vec::new()
        };
        let sent_prompt = run.sent_prompt.clone().unwrap_or_else(|| run.prompt.clone());
        let host = super::hosts::ctx_for(&self.pool, run.host_id.as_deref()).await;
        let ctx = super::adapters::PollCtx { run: &run, cursor, claimed: &claimed, sent_prompt: &sent_prompt, host: host.as_ref() };
        let Some(outcome) = adapter.poll(&ctx).await? else { return Ok(()) };
        if let Some(id) = &outcome.session_id {
            sqlx::query("UPDATE runs SET provider_session_id = ? WHERE id = ?")
                .bind(id)
                .bind(&run.id)
                .execute(&self.pool)
                .await?;
            let pending = run
                .pending_question_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok());
            self.emit(RunStreamItem::status(&run.id, &run.status, pending));
        }
        self.apply_transcript_events(&run, outcome.events, outcome.cursor).await
    }

    /// Opens a question the agent handed over outside its transcript.
    async fn ingest_question(&self, run: &RunRecord) -> anyhow::Result<()> {
        let Some(adapter) = super::adapters::get(&run.engine) else { return Ok(()) };
        let host = super::hosts::ctx_for(&self.pool, run.host_id.as_deref()).await;
        let ctx = super::adapters::PollCtx { run, cursor: 0, claimed: &[], sent_prompt: "", host: host.as_ref() };
        if let Some(pq) = adapter.take_question(&ctx).await {
            return self.open_question(&run.id, pq).await;
        }
        if run.host_id.is_none() && super::adapters::profiles::base_engine(&run.engine) == "claude" {
            return self.ingest_permission(&run.id).await;
        }
        Ok(())
    }

    /// Follows the open permission prompts of a Claude run: the card is there while its request is.
    async fn ingest_permission(&self, run_id: &str) -> anyhow::Result<()> {
        use super::adapters::claude_permission as perm;
        let Some(dir) = super::adapters::run_dir(run_id) else { return Ok(()) };
        let run = self.load(run_id).await?;
        let pending = run.open_question();
        let next = match &pending {
            Some(pq) if pq.source != perm::SOURCE => return Ok(()),
            Some(pq) if perm::is_open(&dir, pq) => return Ok(()),
            _ => perm::oldest(&dir),
        };
        match (pending, next) {
            (None, None) => Ok(()),
            (_, Some(pq)) => self.open_question(run_id, pq).await,
            (Some(_), None) => self.close_question(&run).await,
        }
    }

    async fn settle_permissions(&self, run: &RunRecord) -> anyhow::Result<()> {
        use super::adapters::claude_permission as perm;
        if let Some(dir) = super::adapters::run_dir(&run.id) {
            perm::clear_all(&dir);
        }
        if run.open_question().is_some_and(|pq| pq.source == perm::SOURCE) {
            self.close_question(run).await?;
        }
        Ok(())
    }

    /// Clears the open question, unless another one took its place meanwhile.
    async fn close_question(&self, run: &RunRecord) -> anyhow::Result<()> {
        let n = sqlx::query("UPDATE runs SET pending_question_json = NULL WHERE id = ? AND pending_question_json IS ?")
            .bind(&run.id)
            .bind(&run.pending_question_json)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if n > 0 {
            self.emit(RunStreamItem::status(&run.id, &run.status, None));
        }
        Ok(())
    }

    /// Marks `pq` as the run's open question, unless the transcript already has its tool call
    /// (it is written there once answered).
    async fn open_question(&self, run_id: &str, pq: PendingQuestion) -> anyhow::Result<()> {
        let lock = self
            .ingest_locks
            .entry(run_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone();
        let _guard = lock.lock().await;
        if let Some(id) = question_tool_id(&pq) {
            let (seen,): (i64,) =
                sqlx::query_as("SELECT COUNT(*) FROM run_events WHERE run_id = ? AND instr(payload_json, ?) > 0")
                    .bind(run_id)
                    .bind(&id)
                    .fetch_one(&self.pool)
                    .await?;
            if seen > 0 {
                return Ok(());
            }
        }
        sqlx::query("UPDATE runs SET pending_question_json = ? WHERE id = ?")
            .bind(serde_json::to_string(&pq)?)
            .bind(run_id)
            .execute(&self.pool)
            .await?;
        let run = self.load(run_id).await?;
        self.emit(RunStreamItem::status(run_id, &run.status, Some(pq)));
        Ok(())
    }

    /// Stores mapped events, tracks an open question (cleared once answered), saves the cursor.
    async fn apply_transcript_events(
        &self,
        run: &RunRecord,
        events: Vec<(super::adapters::NormalizedEvent, Option<String>)>,
        new_cursor: i64,
    ) -> anyhow::Result<()> {
        let mut pending: Option<PendingQuestion> = run
            .pending_question_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok());
        let before = run.pending_question_json.clone();
        let mut seq = self.next_seq(&run.id).await;
        for (ev, raw) in events {
            use super::adapters::claude_permission as perm;
            if let Some(pq) = pending.as_mut().filter(|pq| pq.source == perm::SOURCE) {
                // The hook does not name the call it is about; the transcript does.
                if let (Some(id), Some(Value::Object(m))) = (perm::tool_call_id(pq, &ev.payload), pq.raw.as_mut()) {
                    m.insert("_tool_use_id".to_string(), Value::String(id));
                }
                let answered = question_tool_id(pq).is_some_and(|id| transcript::answered_tool_ids(&ev).contains(&id));
                if answered {
                    if let Some(dir) = super::adapters::run_dir(&run.id) {
                        perm::clear(&dir, pq);
                    }
                    pending = None;
                }
            } else if ev.event_type == "tool_result" || ev.event_type == "user_reply" {
                if ev.event_type == "user_reply" || pending.as_ref().is_some_and(|pq| {
                    let ids = transcript::answered_tool_ids(&ev);
                    question_tool_id(pq).is_none_or(|id| ids.contains(&id))
                }) {
                    pending = None;
                }
            }
            if let Some(mut pq) = ev.pending_question.clone() {
                if let (Some(raw), Some(id)) = (pq.raw.as_mut(), first_tool_id(&ev.payload)) {
                    if let Value::Object(m) = raw {
                        m.insert("_tool_use_id".to_string(), Value::String(id));
                    }
                }
                pending = Some(pq);
            }
            self.record_event(&run.id, seq, &ev.event_type, ev.payload, raw).await?;
            seq += 1;
        }
        let pending_json = pending.as_ref().and_then(|p| serde_json::to_string(p).ok());
        if pending_json == before {
            // Untouched by these events: leave the column alone so a reply that moved a
            // multi-question picker on meanwhile is not overwritten by this stale copy.
            sqlx::query("UPDATE runs SET transcript_cursor = ? WHERE id = ?")
                .bind(new_cursor)
                .bind(&run.id)
                .execute(&self.pool)
                .await?;
        } else {
            sqlx::query("UPDATE runs SET transcript_cursor = ?, pending_question_json = ? WHERE id = ?")
                .bind(new_cursor)
                .bind(&pending_json)
                .bind(&run.id)
                .execute(&self.pool)
                .await?;
        }
        if pending_json != before {
            self.emit(RunStreamItem::status(&run.id, &run.status, pending));
        }
        Ok(())
    }

    pub fn subscribe(&self, run_id: &str) -> broadcast::Receiver<RunStreamItem> {
        let tx = self
            .broadcasters
            .entry(run_id.to_string())
            .or_insert_with(|| broadcast::channel(512).0)
            .clone();
        tx.subscribe()
    }

    /// Publishes a status change on the run's stream (front-door turns drive their own status).
    pub(crate) fn emit_status(&self, run_id: &str, status: &str) {
        self.emit(RunStreamItem::status(run_id, status, None));
    }

    fn emit(&self, item: RunStreamItem) {
        if let Some(tx) = self.broadcasters.get(&item.run_id) {
            let _ = tx.send(item);
        }
    }

    /// Runs holding a parallelism slot: terminals still working (an agent that finished its
    /// turn and sits idle at the prompt frees its slot).
    pub async fn active_count(&self) -> i64 {
        let row: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM runs WHERE mode NOT IN ('frontdoor', 'coordinator', 'proxy') AND (status = 'running'
             OR (status = 'interactive' AND COALESCE(activity, 'working') NOT IN ('done', 'idle')))",
        )
        .fetch_one(&self.pool)
        .await
        .unwrap_or((0,));
        row.0
    }

    /// `active_count` of one machine: `None` for the hub, a host id for a remote machine.
    pub async fn active_count_for(&self, host_id: Option<&str>) -> i64 {
        let row: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM runs WHERE mode NOT IN ('frontdoor', 'coordinator', 'proxy') AND host_id IS ?
             AND (status = 'running' OR (status = 'interactive' AND COALESCE(activity, 'working') NOT IN ('done', 'idle')))",
        )
        .bind(host_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or((0,));
        row.0
    }

    /// Like `make_run_record` for a helper session of a coordinator run (`coordinator` or `proxy`): it never
    /// holds a dispatch slot.
    pub fn helper_run_record(mode: &str, repo_path: String, title: String, prompt: String, permission_mode: String) -> RunRecord {
        let mut r = make_run_record(None, repo_path, None, title, prompt, "claude".into(), permission_mode, None, None, None, false);
        r.mode = mode.to_string();
        r
    }

    pub async fn create_and_maybe_start(
        self: &Arc<Self>,
        mut run: RunRecord,
        start_immediately: bool,
    ) -> anyhow::Result<RunRecord> {
        sqlx::query(
            "INSERT INTO runs (id, project_id, repo_path, skill_id, title, prompt, engine, mode, permission_mode, status, provider_session_id, issue_number, github_repo, batch_id, pending_question_json, exit_code, created_at, started_at, finished_at, pr_number, model, sent_prompt, parent_run_id, effort, host_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&run.id)
        .bind(&run.project_id)
        .bind(&run.repo_path)
        .bind(&run.skill_id)
        .bind(&run.title)
        .bind(&run.prompt)
        .bind(&run.engine)
        .bind(&run.mode)
        .bind(&run.permission_mode)
        .bind(&run.status)
        .bind(&run.provider_session_id)
        .bind(run.issue_number)
        .bind(&run.github_repo)
        .bind(&run.batch_id)
        .bind(&run.pending_question_json)
        .bind(run.exit_code)
        .bind(&run.created_at)
        .bind(&run.started_at)
        .bind(&run.finished_at)
        .bind(run.pr_number)
        .bind(&run.model)
        .bind(&run.sent_prompt)
        .bind(&run.parent_run_id)
        .bind(&run.effort)
        .bind(&run.host_id)
        .execute(&self.pool)
        .await?;

        if start_immediately {
            if let Err(err) = self.start_run(&run.id).await {
                self.mark_failed_with_error(&run.id, &err.to_string()).await;
                return Err(err);
            }
            run = sqlx::query_as::<_, RunRecord>("SELECT * FROM runs WHERE id = ?")
                .bind(&run.id)
                .fetch_one(&self.pool)
                .await?;
        } else {
            self.queue_notify.notify_one();
        }

        Ok(run)
    }

    pub async fn mark_failed_with_error(&self, run_id: &str, message: &str) {
        let now = Utc::now().to_rfc3339();
        let updated = sqlx::query(
            "UPDATE runs SET status = 'failed', finished_at = COALESCE(finished_at, ?) WHERE id = ? AND status IN ('queued', 'running')",
        )
        .bind(&now)
        .bind(run_id)
        .execute(&self.pool)
        .await;

        let changed = updated.map(|r| r.rows_affected() > 0).unwrap_or(false);
        if !changed {
            return;
        }

        let seq = self.next_seq(run_id).await;
        let _ = self
            .record_event(run_id, seq, "error", json!({ "message": message }), None)
            .await;
        self.emit(RunStreamItem::status(run_id, "failed", None));
        self.queue_notify.notify_one();
    }

    pub async fn start_run(self: &Arc<Self>, run_id: &str) -> anyhow::Result<()> {
        let run = self.load(run_id).await?;
        let host = super::hosts::ctx_for(&self.pool, run.host_id.as_deref()).await;
        if run.host_id.is_some() && host.is_none() {
            anyhow::bail!("The machine of this run is no longer known");
        }
        if !super::hosts::dir_exists(host.as_ref(), &run.repo_path).await {
            anyhow::bail!("Working directory does not exist: {}", run.repo_path);
        }
        let seq = self.next_seq(run_id).await;
        self.record_event(
            run_id,
            seq,
            "user_prompt",
            json!({ "prompt": run.prompt, "engine": run.engine, "mode": "interactive" }),
            None,
        )
        .await?;
        self.open_terminal(run_id).await?;
        Ok(())
    }

    /// Sends a reply into the run's terminal (resuming the conversation in a new terminal if the
    /// old one is gone). With `option_indices`, answers the open question by picking those
    /// options (several only for a multi-select question). A Claude AskUserQuestion with several
    /// questions stays open, moved to its next question, until the last one is answered; then
    /// its "Submit answers" step is confirmed.
    pub async fn reply_run(
        self: &Arc<Self>,
        run_id: &str,
        message: String,
        option_indices: Vec<usize>,
        custom_answer: bool,
    ) -> anyhow::Result<RunRecord> {
        let lock = self.reply_lock(run_id);
        let _guard = lock.lock().await;
        self.reply_locked(run_id, message, option_indices, custom_answer).await
    }

    fn reply_lock(&self, run_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.reply_locks.entry(run_id.to_string()).or_default().clone()
    }

    /// Picks options of the question identified by `key`. `Ok(false)`: another question (or none)
    /// is open now, or its picker is not on screen, so nothing was typed.
    pub async fn answer_question(self: &Arc<Self>, run_id: &str, key: &str, picks: Vec<usize>) -> anyhow::Result<bool> {
        let lock = self.reply_lock(run_id);
        let _guard = lock.lock().await;
        let run = self.load(run_id).await?;
        let Some(pq) = run.open_question().filter(|pq| pq.key() == key) else { return Ok(false) };
        // Claude's picker is answered with number keys: they must not land in its prompt box.
        if !pq.is_permission() && super::adapters::profiles::base_engine(&run.engine) == "claude" {
            let sessions = self.pty()?.list_sessions().await;
            let status = sessions.into_iter().find(|s| Some(&s.id) == run.pty_session_id.as_ref()).and_then(|s| s.status);
            if status.as_deref() != Some("blocked") {
                return Ok(false);
            }
        }
        let labels: Vec<&str> = picks.iter().filter_map(|i| pq.options.get(*i)).map(|o| o.label.as_str()).collect();
        anyhow::ensure!(!labels.is_empty() && labels.len() == picks.len(), "not an option of the question");
        self.reply_locked(run_id, labels.join(", "), picks, false).await?;
        Ok(true)
    }

    async fn reply_locked(
        self: &Arc<Self>,
        run_id: &str,
        message: String,
        option_indices: Vec<usize>,
        custom_answer: bool,
    ) -> anyhow::Result<RunRecord> {
        let run = self.load(run_id).await?;
        if matches!(run.status.as_str(), "queued") {
            anyhow::bail!("Run has not started yet");
        }
        let alive = self.terminal_alive(&run).await;
        let pending: Option<PendingQuestion> = run
            .pending_question_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok());
        let mut still_open: Option<PendingQuestion> = None;

        // An engine with a structured control channel (qwen) answers its approval cards by
        // appending a command to the control file of the run, not by typing into the terminal.
        // (Only while the terminal lives: a relaunch skips whatever the file already holds.)
        let mut answered_via_control = false;
        if let Some(pq) = pending.as_ref().filter(|pq| pq.source == super::adapters::claude_permission::SOURCE) {
            if let (true, Some(&pick)) = (alive, option_indices.first()) {
                let dir = super::adapters::run_dir(run_id).ok_or_else(|| anyhow::anyhow!("no home directory"))?;
                super::adapters::claude_permission::answer(&dir, pq, pick == 0).await?;
                answered_via_control = true;
            }
        }
        if !answered_via_control && alive && run.host_id.is_none() && !option_indices.is_empty() {
            if let (Some(pq), Some(adapter)) = (pending.as_ref(), crate::services::adapters::get(&run.engine)) {
                if let Some((file, cmd)) = adapter.control_reply(pq, &option_indices) {
                    if let Some(dir) = crate::services::adapters::run_dir(run_id) {
                        use tokio::io::AsyncWriteExt;
                        let mut f = tokio::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(dir.join(file))
                            .await?;
                        let mut line = serde_json::to_string(&cmd)?;
                        line.push('\n');
                        f.write_all(line.as_bytes()).await?;
                        f.flush().await?;
                        answered_via_control = true;
                    }
                }
            }
        }

        if !answered_via_control {
            // Answer an open interactive question either via preset option picks, an explicit
            // custom free-text answer, or a plain text reply while an AskUserQuestion picker is
            // blocking the terminal.
            let answering_question = !option_indices.is_empty()
                || custom_answer
                || (pending.as_ref().is_some_and(|pq| pq.source == "AskUserQuestion")
                    && !message.trim().is_empty());

            if let (true, true, Some(term)) = (answering_question, alive, run.pty_session_id.as_deref()) {
                let pty = self.pty()?;
                let use_custom = (custom_answer || option_indices.is_empty()) && !message.trim().is_empty();
                let (steps, next_open) = build_question_reply_steps(
                    &run.engine,
                    pending.as_ref(),
                    &message,
                    &option_indices,
                    use_custom,
                );
                still_open = next_open;
                for step in steps {
                    match step {
                        PickerStep::Keys(keys) => {
                            let refs: Vec<&str> = keys.iter().map(String::as_str).collect();
                            pty.send_keys(term, &refs).await?;
                        }
                        PickerStep::Text(text) => {
                            pty.send_text(term, &text, true).await?;
                        }
                        PickerStep::WaitMs(ms) => {
                            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
                        }
                    }
                }
            } else if alive {
                let term = run.pty_session_id.as_deref().unwrap_or_default();
                self.pty()?.send_text(term, &message, false).await?;
            } else {
                if run.provider_session_id.as_deref().is_none_or(str::is_empty) {
                    anyhow::bail!("This run has no provider session ID to resume");
                }
                self.open_terminal_with(run_id, Some(&message)).await?;
            }
        }

        let pending_json = still_open.as_ref().and_then(|p| serde_json::to_string(p).ok());
        sqlx::query("UPDATE runs SET pending_question_json = ?, activity = ?, idle_since = NULL, auto_end_checked_at = NULL WHERE id = ?")
            .bind(&pending_json)
            .bind(if still_open.is_some() { "blocked" } else { "working" })
            .bind(run_id)
            .execute(&self.pool)
            .await?;
        let updated = self.load(run_id).await?;
        self.emit(RunStreamItem::status(run_id, &updated.status, still_open));
        Ok(updated)
    }

    /// Cancels a queued run, or ends a live run by killing its terminal.
    pub async fn cancel_run(self: &Arc<Self>, run_id: &str) -> anyhow::Result<()> {
        let run = self.load(run_id).await?;
        if let (Some(pty), Some(term)) = (self.pty.get(), run.pty_session_id.as_deref()) {
            if matches!(run.status.as_str(), "interactive" | "handed_off") {
                let _ = self.ingest_transcript(&run).await;
                let _ = pty.kill_session(term).await;
            }
        }
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE runs SET status = 'cancelled', activity = NULL, pending_question_json = NULL, finished_at = ?
             WHERE id = ? AND status IN ('queued', 'running', 'waiting_for_input', 'interactive', 'handed_off')",
        )
        .bind(&now)
        .bind(run_id)
        .execute(&self.pool)
        .await?;

        self.emit(RunStreamItem::status(run_id, "cancelled", None));
        self.queue_notify.notify_one();
        Ok(())
    }

    /// Ends a live interactive session whose work is finished: reads the last of its transcript,
    /// kills the terminal and marks it `completed` (resumable like any completed run).
    /// Returns false when the run is not `interactive` any more (nothing was changed).
    pub async fn finish_run(self: &Arc<Self>, run_id: &str, event_text: &str) -> anyhow::Result<bool> {
        let run = self.load(run_id).await?;
        if run.status != "interactive" {
            return Ok(false);
        }
        let _ = self.ingest_transcript(&run).await;
        let now = Utc::now().to_rfc3339();
        let res = sqlx::query(
            "UPDATE runs SET status = 'completed', activity = NULL, pending_question_json = NULL,
             idle_since = NULL, auto_end_checked_at = NULL, finished_at = ?
             WHERE id = ? AND status = 'interactive'",
        )
        .bind(&now)
        .bind(run_id)
        .execute(&self.pool)
        .await?;
        if res.rows_affected() == 0 {
            return Ok(false);
        }
        if let (Some(pty), Some(term)) = (self.pty.get(), run.pty_session_id.as_deref()) {
            let _ = pty.kill_session(term).await;
        }
        let seq = self.next_seq(run_id).await;
        let _ = self.record_event(run_id, seq, "auto_ended", json!({ "text": event_text }), None).await;
        self.emit(RunStreamItem::status(run_id, "completed", None));
        self.queue_notify.notify_one();
        Ok(true)
    }

    pub(crate) async fn next_seq(&self, run_id: &str) -> i64 {
        let row: (Option<i64>,) =
            sqlx::query_as("SELECT MAX(seq) FROM run_events WHERE run_id = ?")
                .bind(run_id)
                .fetch_one(&self.pool)
                .await
                .unwrap_or((None,));
        row.0.unwrap_or(0) + 1
    }

    pub(crate) async fn record_event(
        &self,
        run_id: &str,
        seq: i64,
        event_type: &str,
        payload: Value,
        raw_json: Option<String>,
    ) -> anyhow::Result<RunEventRecord> {
        let now = Utc::now().to_rfc3339();
        let payload_json = serde_json::to_string(&payload)?;
        let res = sqlx::query(
            "INSERT INTO run_events (run_id, seq, event_type, payload_json, raw_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(run_id)
        .bind(seq)
        .bind(event_type)
        .bind(&payload_json)
        .bind(&raw_json)
        .bind(&now)
        .execute(&self.pool)
        .await?;

        let record = RunEventRecord {
            id: res.last_insert_rowid(),
            run_id: run_id.to_string(),
            seq,
            event_type: event_type.to_string(),
            payload_json,
            raw_json,
            created_at: now,
        };

        self.emit(RunStreamItem {
            run_id: run_id.to_string(),
            kind: "event".to_string(),
            event: Some(record.clone()),
            status: None,
            pending_question: None,
            activity: None,
        });

        Ok(record)
    }
}

fn first_tool_id(payload: &Value) -> Option<String> {
    payload
        .get("tool_uses")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(String::from)
}

/// One terminal step needed to answer an interactive question picker.
#[derive(Debug, PartialEq, Eq)]
enum PickerStep {
    Keys(Vec<String>),
    Text(String),
    WaitMs(u64),
}

/// Keys that select the "Other / Type something" row that sits right after `option_count` options.
fn other_option_keys(option_count: usize) -> Vec<String> {
    if option_count == 0 {
        Vec::new()
    } else if option_count < 9 {
        vec![(option_count + 1).to_string()]
    } else {
        vec!["down".to_string(); option_count]
    }
}

/// Builds the terminal keystroke sequence for answering an open interactive question, plus the
/// next `PendingQuestion` state if a multi-question call still has unanswered questions.
fn build_question_reply_steps(
    engine: &str,
    pending: Option<&PendingQuestion>,
    message: &str,
    option_indices: &[usize],
    use_custom: bool,
) -> (Vec<PickerStep>, Option<PendingQuestion>) {
    let mut steps = Vec::new();
    let mut still_open = None;

    if crate::services::adapters::profiles::base_engine(engine) == "claude" && option_indices.iter().all(|&i| i < 9) {
        let multi = pending.is_some_and(|pq| pq.multi_select);
        if use_custom {
            if multi && !option_indices.is_empty() {
                steps.push(PickerStep::Keys(
                    option_indices.iter().map(|i| (i + 1).to_string()).collect(),
                ));
                steps.push(PickerStep::WaitMs(80));
            }
            let other_keys = other_option_keys(pending.map_or(0, |pq| pq.options.len()));
            if !other_keys.is_empty() {
                steps.push(PickerStep::Keys(other_keys));
                steps.push(PickerStep::WaitMs(80));
            }
            steps.push(PickerStep::Text(message.to_string()));
            if multi {
                steps.push(PickerStep::WaitMs(80));
                steps.push(PickerStep::Keys(vec!["right".to_string()]));
            }
        } else {
            // Claude's question picker selects (or, multi-select, toggles) an option by its
            // number; a multi-select tab is left with → once the picks are made.
            let picks = if multi { option_indices } else { &option_indices[..1] };
            let mut keys: Vec<String> = picks.iter().map(|i| (i + 1).to_string()).collect();
            if multi {
                keys.push("right".to_string());
            }
            steps.push(PickerStep::Keys(keys));
        }

        let count = pending.map_or(0, |pq| pq.questions.len());
        let mut pq = pending.cloned().filter(|pq| pq.questions.len() > 1);
        if pq.as_mut().is_some_and(PendingQuestion::advance) {
            still_open = pq;
        } else if let Some(key) = claude_submit_key(count, multi) {
            // Last (or only) question answered: confirm the picker's Submit step.
            steps.push(PickerStep::WaitMs(400));
            steps.push(PickerStep::Keys(vec![key.to_string()]));
        }
    } else if engine == "qwen" && option_indices.iter().all(|&i| i < 9) {
        let multi = pending.is_some_and(|pq| pq.multi_select);
        if use_custom {
            if multi && !option_indices.is_empty() {
                for i in option_indices {
                    steps.push(PickerStep::Keys(vec![(i + 1).to_string()]));
                    steps.push(PickerStep::WaitMs(80));
                    steps.push(PickerStep::Keys(vec![" ".to_string()]));
                    steps.push(PickerStep::WaitMs(80));
                }
            }
            for key in other_option_keys(pending.map_or(0, |pq| pq.options.len())) {
                steps.push(PickerStep::Keys(vec![key]));
                steps.push(PickerStep::WaitMs(80));
            }
            steps.push(PickerStep::Text(message.to_string()));
        } else {
            // qwen's picker selects by number too, but one key per read: a batched "1 "
            // would arrive as one sequence, so each key goes on its own after a render.
            for key in qwen_picker_keys(option_indices, multi) {
                steps.push(PickerStep::Keys(vec![key]));
                steps.push(PickerStep::WaitMs(80));
            }
        }
        if let Some(mut pq) = pending.cloned().filter(|pq| pq.questions.len() > 1) {
            if pq.advance() {
                still_open = Some(pq);
            } else {
                // Last question answered: the picker moves to its Submit tab, with
                // "Submit answers" highlighted.
                steps.push(PickerStep::WaitMs(400));
                steps.push(PickerStep::Keys(vec!["enter".to_string()]));
            }
        }
    } else {
        steps.push(PickerStep::Text(message.to_string()));
        if engine == "opencode" {
            // opencode's picker takes the typed answer and moves to the next question
            // of the call; after the last one it shows a Submit tab that needs Enter.
            if let Some(mut pq) = pending.cloned().filter(|pq| pq.questions.len() > 1) {
                if pq.advance() {
                    still_open = Some(pq);
                } else {
                    steps.push(PickerStep::WaitMs(400));
                    steps.push(PickerStep::Keys(vec!["enter".to_string()]));
                }
            }
        }
    }

    (steps, still_open)
}

/// Keys that answer qwen's question picker. A number selects an option (and, single-select,
/// confirms it); in a multi-select a number only moves the cursor, so each pick is toggled with
/// space and Enter confirms the set.
fn qwen_picker_keys(option_indices: &[usize], multi_select: bool) -> Vec<String> {
    if !multi_select {
        return option_indices.first().map(|i| vec![(i + 1).to_string()]).unwrap_or_default();
    }
    let mut keys = Vec::new();
    for i in option_indices {
        keys.push((i + 1).to_string());
        keys.push(" ".to_string());
    }
    keys.push("enter".to_string());
    keys
}

/// The key that confirms Claude's question picker once its last question is answered, if any.
/// A call of several questions ends on a review tab ("1" = Submit answers); a lone multi-select
/// question ends with the cursor on its inline Submit row (Enter); a lone single-select question
/// is submitted by its number key alone.
fn claude_submit_key(question_count: usize, multi_select: bool) -> Option<&'static str> {
    if question_count > 1 {
        Some("1")
    } else if multi_select {
        Some("enter")
    } else {
        None
    }
}

fn question_tool_id(pq: &PendingQuestion) -> Option<String> {
    pq.raw
        .as_ref()
        .and_then(|r| r.get("_tool_use_id"))
        .and_then(Value::as_str)
        .map(String::from)
}

pub fn make_run_record(
    project_id: Option<String>,
    repo_path: String,
    skill_id: Option<String>,
    title: String,
    prompt: String,
    engine: String,
    permission_mode: String,
    issue_number: Option<i64>,
    github_repo: Option<String>,
    batch_id: Option<String>,
    queued: bool,
) -> RunRecord {
    RunRecord {
        id: Uuid::new_v4().to_string(),
        project_id,
        repo_path,
        skill_id,
        title,
        prompt,
        engine,
        mode: "interactive".to_string(),
        permission_mode,
        status: if queued { "queued" } else { "running" }.to_string(),
        provider_session_id: None,
        issue_number,
        github_repo,
        batch_id,
        pending_question_json: None,
        exit_code: None,
        created_at: Utc::now().to_rfc3339(),
        started_at: None,
        finished_at: None,
        pty_session_id: None,
        transcript_cursor: None,
        activity: None,
        pr_number: None,
        jev_health: None,
        idle_since: None,
        auto_end_checked_at: None,
        idle_nudges: 0,
        model: None,
        effort: None,
        skill_path: None,
        sent_prompt: None,
        parent_run_id: None,
        pinned: 0,
        host_id: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    use tempfile::TempDir;

    #[test]
    fn claude_submit_key_confirms_every_picker_that_waits() {
        // Several questions: the review tab's "1. Submit answers".
        assert_eq!(claude_submit_key(2, false), Some("1"));
        assert_eq!(claude_submit_key(3, true), Some("1"));
        // A lone multi-select question: → left the cursor on its Submit row.
        assert_eq!(claude_submit_key(1, true), Some("enter"));
        assert_eq!(claude_submit_key(0, true), Some("enter"));
        // A lone single-select question submits on its number key.
        assert_eq!(claude_submit_key(1, false), None);
    }

    /// Claude Code writes a question to its transcript only once answered: the hook opens it, the
    /// transcript closes it, and a late hook file does not reopen it.
    #[tokio::test]
    async fn hooked_question_opens_until_the_transcript_answers_it() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("runner.db")).await.unwrap();
        let mgr = RunManager::new(pool.clone());
        sqlx::query(
            "INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, transcript_cursor, created_at)
             VALUES ('r1', '/tmp', 't', 'hi', 'claude', 'interactive', 'auto', 'interactive', 0, datetime('now'))",
        )
        .execute(&pool)
        .await
        .unwrap();
        let pq = PendingQuestion {
            source: "AskUserQuestion".into(),
            question: "Tea?".into(),
            raw: Some(json!({ "_tool_use_id": "tu_1" })),
            ..Default::default()
        };
        let mut rx = mgr.subscribe("r1");
        mgr.open_question("r1", pq.clone()).await.unwrap();
        let run = mgr.load("r1").await.unwrap();
        assert!(run.pending_question_json.as_deref().unwrap().contains("Tea?"));
        assert_eq!(rx.try_recv().unwrap().pending_question.unwrap().question, "Tea?");

        let events = [
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu_1","name":"AskUserQuestion","input":{"questions":[{"question":"Tea?","options":[]}]}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu_1","content":"Yes"}]}}"#,
        ]
        .iter()
        .map(|l| (transcript::map_claude_line(l, "hi").unwrap(), Some(l.to_string())))
        .collect();
        mgr.apply_transcript_events(&run, events, 10).await.unwrap();
        assert!(mgr.load("r1").await.unwrap().pending_question_json.is_none());

        mgr.open_question("r1", pq).await.unwrap();
        assert!(mgr.load("r1").await.unwrap().pending_question_json.is_none());
    }

    #[test]
    fn qwen_picker_keys_select_by_number() {
        assert_eq!(qwen_picker_keys(&[1], false), vec!["2"]);
        assert_eq!(qwen_picker_keys(&[0, 2], true), vec!["1", " ", "3", " ", "enter"]);
        assert!(qwen_picker_keys(&[], false).is_empty());
    }

    #[test]
    fn build_question_reply_steps_handles_custom_free_text_for_claude_qwen_and_opencode() {
        use crate::models::{QuestionItem, QuestionOption};

        let single_pq = PendingQuestion {
            source: "AskUserQuestion".to_string(),
            question: "Which DB?".to_string(),
            options: vec![
                QuestionOption { label: "SQLite".into(), description: None },
                QuestionOption { label: "Postgres".into(), description: None },
            ],
            raw: None,
            questions: Vec::new(),
            current: 0,
            multi_select: false,
        };

        // Claude single-select custom answer selects option N+1 ("3"), waits, then types text.
        let (steps, next) =
            build_question_reply_steps("claude", Some(&single_pq), "DuckDB", &[], true);
        assert_eq!(
            steps,
            vec![
                PickerStep::Keys(vec!["3".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Text("DuckDB".into()),
            ]
        );
        assert!(next.is_none());

        // Claude multi-select custom answer with a preset pick toggles the pick, selects N+1,
        // types text, arrows right, and confirms Submit with enter.
        let mut multi_pq = single_pq.clone();
        multi_pq.multi_select = true;
        let (steps, next) =
            build_question_reply_steps("claude", Some(&multi_pq), "DuckDB", &[0], true);
        assert_eq!(
            steps,
            vec![
                PickerStep::Keys(vec!["1".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Keys(vec!["3".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Text("DuckDB".into()),
                PickerStep::WaitMs(80),
                PickerStep::Keys(vec!["right".into()]),
                PickerStep::WaitMs(400),
                PickerStep::Keys(vec!["enter".into()]),
            ]
        );
        assert!(next.is_none());

        // Claude multi-question custom answer advances to question 2 instead of submitting.
        let multi_q_pq = PendingQuestion {
            source: "AskUserQuestion".to_string(),
            question: "Q1?".to_string(),
            options: single_pq.options.clone(),
            raw: None,
            questions: vec![
                QuestionItem {
                    question: "Q1?".into(),
                    header: Some("One".into()),
                    options: single_pq.options.clone(),
                    multi_select: false,
                },
                QuestionItem {
                    question: "Q2?".into(),
                    header: Some("Two".into()),
                    options: single_pq.options.clone(),
                    multi_select: false,
                },
            ],
            current: 0,
            multi_select: false,
        };
        let (steps, next) =
            build_question_reply_steps("claude", Some(&multi_q_pq), "Custom Q1", &[], true);
        assert_eq!(
            steps,
            vec![
                PickerStep::Keys(vec!["3".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Text("Custom Q1".into()),
            ]
        );
        let next = next.expect("should advance to Q2");
        assert_eq!(next.current, 1);
        assert_eq!(next.question, "Q2?");

        // Answering Q2 (the last question) with custom text confirms the review tab with "1".
        let (steps, next2) =
            build_question_reply_steps("claude", Some(&next), "Custom Q2", &[], true);
        assert_eq!(
            steps,
            vec![
                PickerStep::Keys(vec!["3".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Text("Custom Q2".into()),
                PickerStep::WaitMs(400),
                PickerStep::Keys(vec!["1".into()]),
            ]
        );
        assert!(next2.is_none());

        // Qwen single-select custom answer selects N+1 then sends text.
        let (steps, next) =
            build_question_reply_steps("qwen", Some(&single_pq), "DuckDB", &[], true);
        assert_eq!(
            steps,
            vec![
                PickerStep::Keys(vec!["3".into()]),
                PickerStep::WaitMs(80),
                PickerStep::Text("DuckDB".into()),
            ]
        );
        assert!(next.is_none());

        // OpenCode custom answer sends text directly and advances multi-question calls.
        let (steps, next) =
            build_question_reply_steps("opencode", Some(&multi_q_pq), "Custom Q1", &[], true);
        assert_eq!(steps, vec![PickerStep::Text("Custom Q1".into())]);
        assert_eq!(next.unwrap().current, 1);
    }

    #[tokio::test]
    async fn marks_run_failed_if_start_run_errors_after_inserting_running_row() {
        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("runner.db")).await.unwrap();
        let mgr = RunManager::new(pool.clone());

        let missing_dir = tmp.path().join("does-not-exist");
        let rec = make_run_record(
            None,
            missing_dir.to_string_lossy().to_string(),
            None,
            "Bad dir run".to_string(),
            "hello".to_string(),
            "claude".to_string(),
            "plan".to_string(),
            None,
            None,
            None,
            false,
        );
        let run_id = rec.id.clone();

        let res = mgr.create_and_maybe_start(rec, true).await;
        assert!(res.is_err());

        let saved: RunRecord = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
            .bind(&run_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(saved.status, "failed");
        assert!(saved.finished_at.is_some());

        let events: Vec<RunEventRecord> =
            sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
                .bind(&run_id)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(events.iter().filter(|e| e.event_type == "error").count(), 1);
    }

    #[tokio::test]
    async fn ingest_agy_waits_for_generating_and_waiting_steps_before_advancing_cursor() {
        use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection};

        fn varint(mut n: u64, out: &mut Vec<u8>) {
            while n >= 0x80 {
                out.push((n as u8) | 0x80);
                n >>= 7;
            }
            out.push(n as u8);
        }
        fn ld(field: u64, body: &[u8]) -> Vec<u8> {
            let mut v = Vec::new();
            varint((field << 3) | 2, &mut v);
            varint(body.len() as u64, &mut v);
            v.extend_from_slice(body);
            v
        }

        let tmp = TempDir::new().unwrap();
        let pool = init_pool(&tmp.path().join("runner.db")).await.unwrap();
        let mgr = RunManager::new(pool.clone());

        let run_id = "run-agy-1";
        sqlx::query(
            "INSERT INTO runs (id, repo_path, title, prompt, engine, mode, permission_mode, status, provider_session_id, transcript_cursor, created_at)
             VALUES (?, '/tmp', 'agy test', 'hi', 'agy', 'interactive', 'auto', 'interactive', 'conv-1', -1, datetime('now'))",
        )
        .bind(run_id)
        .execute(&pool)
        .await
        .unwrap();

        let agy_db_path = tmp.path().join("conv-1.db");
        let opts = SqliteConnectOptions::new()
            .filename(&agy_db_path)
            .create_if_missing(true)
            .disable_statement_logging();
        let mut agy_conn = sqlx::SqliteConnection::connect_with(&opts).await.unwrap();
        sqlx::query(
            "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)",
        )
        .execute(&mut agy_conn)
        .await
        .unwrap();

        // Step 0: initial prompt (done), Step 1: model response still generating (status = 8, thinking only)
        let user_payload = ld(19, &ld(2, b"hi"));
        let partial_model_payload = ld(20, &ld(3, b"thinking..."));
        sqlx::query("INSERT INTO steps VALUES (0, 14, 3, ?), (1, 15, 8, ?)")
            .bind(&user_payload)
            .bind(&partial_model_payload)
            .execute(&mut agy_conn)
            .await
            .unwrap();

        let run = mgr.load(run_id).await.unwrap();
        {
            let out = crate::services::adapters::agy::poll_from_path(&run.prompt, &agy_db_path, -1)
                .await
                .unwrap()
                .unwrap();
            mgr.apply_transcript_events(&run, out.events, out.cursor).await.unwrap();
        }

        // Cursor must stop at 0 (not advance past status=8 step 1)
        let run = mgr.load(run_id).await.unwrap();
        assert_eq!(run.transcript_cursor, Some(0));

        // Step 1 finishes (status = 3) with a tool call; Step 2 is waiting for user approval (status = 9, no output yet)
        let mut call = ld(1, b"call_1");
        call.extend(ld(2, b"run_command"));
        call.extend(ld(3, br#"{"CommandLine":"echo ok"}"#));
        let full_model_payload = ld(20, &ld(7, &call));
        let waiting_tool_payload = ld(5, &ld(4, &ld(1, b"call_1")));
        sqlx::query("UPDATE steps SET status = 3, step_payload = ? WHERE idx = 1")
            .bind(&full_model_payload)
            .execute(&mut agy_conn)
            .await
            .unwrap();
        sqlx::query("INSERT INTO steps VALUES (2, 132, 9, ?)")
            .bind(&waiting_tool_payload)
            .execute(&mut agy_conn)
            .await
            .unwrap();

        {
            let out = crate::services::adapters::agy::poll_from_path(&run.prompt, &agy_db_path, 0)
                .await
                .unwrap()
                .unwrap();
            mgr.apply_transcript_events(&run, out.events, out.cursor).await.unwrap();
        }

        // Step 1 tool_use must be recorded; cursor must stop at 1 (not advance past status=9 step 2)
        let run = mgr.load(run_id).await.unwrap();
        assert_eq!(run.transcript_cursor, Some(1));
        let events: Vec<RunEventRecord> =
            sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
                .bind(run_id)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "tool_use");

        // Step 2 finishes (status = 3) with command output
        let mut done_tool_payload = ld(5, &ld(4, &ld(1, b"call_1")));
        done_tool_payload.extend(ld(140, &ld(2, &ld(1, b"ok"))));
        sqlx::query("UPDATE steps SET status = 3, step_payload = ? WHERE idx = 2")
            .bind(&done_tool_payload)
            .execute(&mut agy_conn)
            .await
            .unwrap();

        {
            let out = crate::services::adapters::agy::poll_from_path(&run.prompt, &agy_db_path, 1)
                .await
                .unwrap()
                .unwrap();
            mgr.apply_transcript_events(&run, out.events, out.cursor).await.unwrap();
        }

        let run = mgr.load(run_id).await.unwrap();
        assert_eq!(run.transcript_cursor, Some(2));
        let events: Vec<RunEventRecord> =
            sqlx::query_as("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq ASC")
                .bind(run_id)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].event_type, "tool_result");
        assert!(events[1].payload_json.contains("\"content\":\"ok\""));
    }
}
