-- jev (calibrated yes/no, choice and score decisions): answer cache and call log.
CREATE TABLE IF NOT EXISTS jev_cache (
    key TEXT PRIMARY KEY,          -- hash of purpose + questions + state
    purpose TEXT NOT NULL,
    answers_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jev_cache_created ON jev_cache (created_at);

CREATE TABLE IF NOT EXISTS jev_calls (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    cached INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,          -- ok | error
    error TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jev_calls_created ON jev_calls (created_at DESC);
