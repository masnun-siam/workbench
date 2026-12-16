-- One-off "send later" Slack messages. The Workbench scheduler loop posts each one when
-- post_at passes (slackcli's native scheduling needs an app token; browser auth cannot use it).
CREATE TABLE IF NOT EXISTS slack_scheduled_sends (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL,
  recipient_label TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  thread_ts TEXT,
  post_at TEXT NOT NULL,                   -- RFC 3339, UTC
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | sending | sent | failed | cancelled | missed
  send_log_id TEXT,                        -- slack_send_log row once posted
  error_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_slack_scheduled_due ON slack_scheduled_sends (status, post_at);

-- Sent messages edited or deleted from Workbench afterwards.
ALTER TABLE slack_send_log ADD COLUMN edited_at TEXT;
ALTER TABLE slack_send_log ADD COLUMN deleted_at TEXT;
