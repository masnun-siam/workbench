-- "Needs you" notifications raised by agents (front door `notify` MCP tool).
-- Surfaced as `notification` items in the Needs Attention inbox; dismiss/snooze
-- state lives in attention_state under key `notify:<id>`.
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'urgent',
  chat_id TEXT,
  run_id TEXT,
  project_id TEXT,
  pr_number INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_expires ON notifications (expires_at);
