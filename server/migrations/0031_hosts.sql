-- Multi-host runs: other machines are hc machines (`hc machine add <ssh-target>`).
CREATE TABLE hosts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  workspace_roots_json TEXT NOT NULL DEFAULT '[]',
  max_parallel INTEGER NOT NULL DEFAULT 2,
  default_engine TEXT,
  home TEXT,
  os TEXT,
  health_json TEXT,
  last_seen_at TEXT,
  last_scanned_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE project_locations (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  last_scanned_at TEXT NOT NULL,
  PRIMARY KEY (project_id, host_id)
);
ALTER TABLE runs ADD COLUMN host_id TEXT;
ALTER TABLE projects ADD COLUMN default_host_id TEXT;
CREATE INDEX idx_runs_host ON runs(host_id);
