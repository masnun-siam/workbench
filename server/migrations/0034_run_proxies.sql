-- Proxy owners of ordinary runs (one attached per run). Coordinator runs keep `coordinator_proxies`.
CREATE TABLE IF NOT EXISTS run_proxies (
    id TEXT PRIMARY KEY,
    target_run_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    pty_id TEXT,
    status TEXT NOT NULL DEFAULT 'attached',
    attached_at TEXT NOT NULL,
    detached_at TEXT,
    detach_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_run_proxies_attached ON run_proxies(target_run_id) WHERE status = 'attached';
CREATE INDEX IF NOT EXISTS idx_run_proxies_target ON run_proxies(target_run_id);

-- Every question relayed to a proxy. state: asking | answered | held | timed_out | failed | owner | detached.
-- gone = 1 once the run no longer shows that question.
CREATE TABLE IF NOT EXISTS run_proxy_questions (
    id TEXT PRIMARY KEY,
    proxy_id TEXT NOT NULL,
    target_run_id TEXT NOT NULL,
    question_key TEXT NOT NULL,
    question TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'asking',
    reason TEXT,
    asked_at TEXT NOT NULL,
    sent_at TEXT,
    closed_at TEXT,
    gone INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_run_proxy_questions_target ON run_proxy_questions(target_run_id, gone);
