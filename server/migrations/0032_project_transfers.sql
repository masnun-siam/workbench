-- Project transfer: copy / move a project's checkout to another machine (docs/multi-host.md).
CREATE TABLE project_transfers (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_host_id TEXT,                 -- NULL = the hub
  to_host_id TEXT,                   -- NULL = the hub
  source_path TEXT NOT NULL,
  dest_path TEXT NOT NULL,
  mode TEXT NOT NULL,                -- copy | move
  status TEXT NOT NULL,              -- queued | running | done | failed
  step TEXT,
  log TEXT NOT NULL DEFAULT '',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  source_head TEXT,
  source_deletable INTEGER NOT NULL DEFAULT 0,
  delete_blocker TEXT,               -- why the original cannot be deleted (when it cannot)
  source_deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_project_transfers_project ON project_transfers(project_id, created_at);
