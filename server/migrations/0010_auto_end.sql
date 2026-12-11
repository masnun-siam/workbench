-- Auto-end of idle interactive sessions: when the terminal went idle/done, and the last jev "not done" verdict.
ALTER TABLE runs ADD COLUMN idle_since TEXT;
ALTER TABLE runs ADD COLUMN auto_end_checked_at TEXT;
