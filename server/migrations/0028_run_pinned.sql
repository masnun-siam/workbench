-- Allow pinning runs so they stay visible in the run list and are excluded from auto-end / cleanup.
ALTER TABLE runs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
