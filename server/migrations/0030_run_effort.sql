-- Per-run reasoning effort (low .. max, engine specific); NULL = the CLI's own default.
ALTER TABLE runs ADD COLUMN effort TEXT;
ALTER TABLE pinned_actions ADD COLUMN effort TEXT;
ALTER TABLE dispatch_batches ADD COLUMN effort TEXT;
ALTER TABLE scheduled_routines ADD COLUMN effort TEXT;
