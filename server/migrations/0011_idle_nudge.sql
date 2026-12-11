-- Idle nudge: how many times Workbench typed a "keep going" prompt into this idle session since the user last wrote to it.
ALTER TABLE runs ADD COLUMN idle_nudges INTEGER NOT NULL DEFAULT 0;
