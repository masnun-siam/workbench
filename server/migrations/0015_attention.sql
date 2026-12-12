CREATE TABLE IF NOT EXISTS attention_state (
  item_key TEXT PRIMARY KEY,
  dismissed_at TEXT,
  snoozed_until TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attention_state_snooze
  ON attention_state (snoozed_until);
