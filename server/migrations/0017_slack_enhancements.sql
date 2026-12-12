-- Thread replies / reactions: keep the delivered message's coordinates.
ALTER TABLE slack_send_log ADD COLUMN channel_id TEXT;
ALTER TABLE slack_send_log ADD COLUMN ts TEXT;
ALTER TABLE slack_send_log ADD COLUMN thread_ts TEXT;

-- Scheduled Slack sends (scheduled_routines.kind = 'slack').
-- `prompt` holds an optional body override / extra context for the template's AI skill.
ALTER TABLE scheduled_routines ADD COLUMN slack_template_id TEXT;
ALTER TABLE scheduled_routines ADD COLUMN slack_recipient_id TEXT;
ALTER TABLE scheduled_routines ADD COLUMN slack_recipient_label TEXT;

INSERT OR IGNORE INTO slack_templates (id, name, category, recipient_id, recipient_label, body_template, ai_skill_id, sort_order, updated_at) VALUES
('tpl-standup', 'Daily Standup', 'daily', '', '',
 '*📋 Standup — {{date}}*' || char(10) || char(10) ||
 '*Yesterday*' || char(10) || ':white_check_mark: {{yesterday}}' || char(10) || char(10) ||
 '*Today*' || char(10) || ':white_large_square: {{today}}' || char(10) || char(10) ||
 '*Blockers*' || char(10) || ':no_entry: {{blockers}}',
 NULL, 0, datetime('now'));
