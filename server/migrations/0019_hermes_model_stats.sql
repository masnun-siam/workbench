-- Rolling per-model telemetry and cooldown state for Hermes front-door routing.
CREATE TABLE IF NOT EXISTS hermes_model_stats (
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    samples_json TEXT NOT NULL DEFAULT '[]',
    sample_count INTEGER NOT NULL DEFAULT 0,
    ema_ttft_ms REAL,
    ema_tps REAL,
    success_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    stall_count INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    cooldown_until TEXT,
    last_used_at TEXT,
    PRIMARY KEY (provider, model)
);
