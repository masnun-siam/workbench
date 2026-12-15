-- Time-of-day reminders on tsk tasks. tsk only stores a due *day*, so Workbench owns
-- reminders. When `remind_at` passes, the reminder shows as a `tsk_reminder` item in
-- the Needs Attention inbox and fires an active alert (web, Android). Dismiss/snooze
-- state lives in attention_state under key `reminder:<id>`.
CREATE TABLE IF NOT EXISTS task_reminders (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,       -- tsk task UUID
  task_number INTEGER,         -- snapshot for display
  task_title TEXT NOT NULL DEFAULT '',
  project TEXT,                -- tsk project path, NULL for desk
  remind_at TEXT NOT NULL,     -- RFC 3339 UTC
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_reminders_task ON task_reminders (task_id);
CREATE INDEX IF NOT EXISTS idx_task_reminders_at ON task_reminders (remind_at);
