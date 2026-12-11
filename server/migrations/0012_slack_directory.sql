-- Cached Slack directory (channels + people) so recipient pickers don't shell out to slackcli on every keystroke.
CREATE TABLE IF NOT EXISTS slack_directory (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,          -- "channel" | "person"
    label TEXT NOT NULL,         -- "#general" | "Jane Doe (@jane)"
    extra TEXT,                  -- "public · member" | job title
    sort_key INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_slack_directory_kind ON slack_directory(kind, sort_key, label);
