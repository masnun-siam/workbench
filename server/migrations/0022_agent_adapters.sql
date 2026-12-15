-- Agent adapters: a per-run model choice (opencode endpoints), inline skill delivery audit,
-- and the OpenAI-compatible endpoints opencode runs against (API keys live in config.toml).
ALTER TABLE runs ADD COLUMN model TEXT;
ALTER TABLE runs ADD COLUMN skill_path TEXT;
ALTER TABLE runs ADD COLUMN sent_prompt TEXT;
ALTER TABLE pinned_actions ADD COLUMN model TEXT;
ALTER TABLE dispatch_batches ADD COLUMN model TEXT;
ALTER TABLE scheduled_routines ADD COLUMN model TEXT;

CREATE TABLE IF NOT EXISTS agent_endpoints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  models_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
