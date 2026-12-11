PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    github_repo TEXT,
    parent_product_id TEXT,
    repos_json TEXT,
    discovered_auto INTEGER NOT NULL DEFAULT 1,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pinned_actions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    skill_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    project_id TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'accept-edits',
    prompt_template TEXT,
    default_args TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_batches (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    skill_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    permission_mode TEXT NOT NULL,
    max_parallel INTEGER NOT NULL DEFAULT 2,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    repo_path TEXT NOT NULL,
    skill_id TEXT,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    engine TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'headless',
    permission_mode TEXT NOT NULL DEFAULT 'accept-edits',
    status TEXT NOT NULL,
    provider_session_id TEXT,
    issue_number INTEGER,
    github_repo TEXT,
    batch_id TEXT,
    pending_question_json TEXT,
    exit_code INTEGER,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_status_batch ON runs(status, batch_id);
CREATE INDEX IF NOT EXISTS idx_runs_created_at ON runs(created_at DESC);

CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    raw_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq);

CREATE TABLE IF NOT EXISTS slack_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    recipient_id TEXT NOT NULL DEFAULT '',
    recipient_label TEXT NOT NULL DEFAULT '',
    body_template TEXT NOT NULL,
    ai_skill_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS slack_send_log (
    id TEXT PRIMARY KEY,
    request_id TEXT UNIQUE,
    template_id TEXT,
    recipient_id TEXT NOT NULL,
    recipient_label TEXT NOT NULL,
    body TEXT NOT NULL,
    permalink TEXT,
    status TEXT NOT NULL,
    error_text TEXT,
    sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_comments (
    id TEXT PRIMARY KEY,
    file_path TEXT NOT NULL,
    anchor_quote TEXT NOT NULL,
    anchor_prefix TEXT,
    anchor_suffix TEXT,
    start_line INTEGER,
    end_line INTEGER,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    dispatched_run_id TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doc_comments_file_status ON doc_comments(file_path, status);

INSERT OR IGNORE INTO slack_templates (id, name, category, recipient_id, recipient_label, body_template, ai_skill_id, sort_order, updated_at) VALUES
('tpl-good-morning', 'Good Morning', 'daily', '', '', 'Good morning everyone!', NULL, 1, datetime('now')),
('tpl-leaving', 'Leaving for today', 'daily', '', '', 'Leaving for today. See you tomorrow!', NULL, 2, datetime('now')),
('tpl-release-note', 'Release Note', 'release', 'C06RSFFRUFM', '#dc-supports', '<!here>' || char(10) || '*🚀 Release Note — {{date}}*' || char(10) || char(10) || '{{summary}}' || char(10) || char(10) || 'CC: <@UAY0MVDHT> vai, <@U01012AA4FL> vai, <@U067P3ADDDM> vai', '/release-note', 3, datetime('now')),
('tpl-pr-review', 'PR Review Ping', 'review', '', '', 'Could someone please review this PR?' || char(10) || '{{pr_url}}', NULL, 4, datetime('now'));
