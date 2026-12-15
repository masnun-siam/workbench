-- Slack Sweep items: conversations a front-door sweep reported as needing the user
-- (`slack_sweep_report` MCP tool), shown in the Slack page's action pane.
-- One row per conversation (`item_key` = channel:thread, or channel:ts for a top-level
-- message), upserted on every report. Done/snooze state lives in attention_state under
-- key `sweep:<id>`, so the pane and the Needs Attention inbox share it.
CREATE TABLE IF NOT EXISTS slack_sweep_items (
  id TEXT PRIMARY KEY,
  item_key TEXT NOT NULL UNIQUE,
  severity TEXT NOT NULL DEFAULT 'action',   -- urgent | action
  channel_id TEXT NOT NULL,
  channel_label TEXT NOT NULL DEFAULT '',
  thread_ts TEXT,
  message_ts TEXT NOT NULL,                  -- latest message the sweep saw
  author_name TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  deadline TEXT NOT NULL DEFAULT '',
  suggested_action TEXT NOT NULL DEFAULT '',
  draft_reply TEXT NOT NULL DEFAULT '',
  permalink TEXT,
  chat_id TEXT,                              -- front-door chat that last reported it
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT                           -- set when a complete report no longer lists it
);

CREATE INDEX IF NOT EXISTS idx_slack_sweep_open ON slack_sweep_items (resolved_at, severity);
