-- Track lineage when a run is continued from a previous run with another engine.
ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
