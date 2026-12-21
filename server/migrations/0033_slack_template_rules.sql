-- Optional smart visibility & follow-up rules for Slack templates (JSON).
ALTER TABLE slack_templates ADD COLUMN rules_json TEXT;

-- Manual dismissals of active follow-up suggestions (e.g. "Back to Desk").
CREATE TABLE IF NOT EXISTS slack_followup_dismissals (
    template_id TEXT PRIMARY KEY,
    dismissed_at TEXT NOT NULL
);
