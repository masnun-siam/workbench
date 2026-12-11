-- Every run is a live terminal session; its Pretty view is built by tailing the agent's own
-- transcript (Claude JSONL byte offset, or the last agy step index read).
ALTER TABLE runs ADD COLUMN transcript_cursor INTEGER;
-- Terminal activity reported by hc: working | blocked | done | idle.
ALTER TABLE runs ADD COLUMN activity TEXT;
