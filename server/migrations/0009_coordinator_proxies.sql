-- Proxy-owner attachments to coordinator runs (one active per run).
CREATE TABLE IF NOT EXISTS coordinator_proxies (
    id TEXT PRIMARY KEY,
    repo_dir TEXT NOT NULL,
    coord_run_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    pty_id TEXT,
    status TEXT NOT NULL DEFAULT 'attached',
    attached_at TEXT NOT NULL,
    detached_at TEXT,
    detach_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_coordinator_proxies_run ON coordinator_proxies(repo_dir, coord_run_id);
