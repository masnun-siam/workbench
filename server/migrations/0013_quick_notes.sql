CREATE TABLE IF NOT EXISTS quick_notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    manual_tags_json TEXT NOT NULL DEFAULT '[]',
    color TEXT NOT NULL DEFAULT 'none',
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    context_json TEXT,
    promotions_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quick_notes_status
    ON quick_notes(trashed_at, archived, pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS quick_note_assets (
    id TEXT PRIMARY KEY,
    note_id TEXT,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    disk_name TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quick_note_assets_note
    ON quick_note_assets(note_id);

CREATE VIRTUAL TABLE IF NOT EXISTS quick_notes_fts USING fts5(
    note_id UNINDEXED,
    title,
    body,
    tags,
    tokenize = 'unicode61'
);
