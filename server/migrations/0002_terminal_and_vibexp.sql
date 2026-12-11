-- Interactive / handed-off runs keep the terminal they live in.
ALTER TABLE runs ADD COLUMN pty_session_id TEXT;

-- Cached VibeXP scope (team + project) matched by the repo's git remote.
ALTER TABLE projects ADD COLUMN vibexp_team_id TEXT;
ALTER TABLE projects ADD COLUMN vibexp_project_id TEXT;
