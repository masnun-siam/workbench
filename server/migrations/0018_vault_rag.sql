-- Vault RAG: chunked Obsidian notes with optional embeddings and an FTS5 index.
CREATE TABLE IF NOT EXISTS vault_files (
    path TEXT PRIMARY KEY,
    mtime INTEGER NOT NULL DEFAULT 0,
    hash TEXT NOT NULL DEFAULT '',
    indexed_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS vault_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL REFERENCES vault_files(path) ON DELETE CASCADE,
    ord INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    heading TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    note_date TEXT NOT NULL DEFAULT '',
    model TEXT,
    embedding BLOB
);

CREATE INDEX IF NOT EXISTS idx_vault_chunks_path ON vault_chunks(path);
CREATE INDEX IF NOT EXISTS idx_vault_chunks_pending ON vault_chunks(id) WHERE embedding IS NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS vault_chunks_fts USING fts5(
    title,
    heading,
    text,
    content = 'vault_chunks',
    content_rowid = 'id',
    tokenize = 'porter unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS vault_chunks_ai AFTER INSERT ON vault_chunks BEGIN
    INSERT INTO vault_chunks_fts(rowid, title, heading, text) VALUES (new.id, new.title, new.heading, new.text);
END;

CREATE TRIGGER IF NOT EXISTS vault_chunks_ad AFTER DELETE ON vault_chunks BEGIN
    INSERT INTO vault_chunks_fts(vault_chunks_fts, rowid, title, heading, text) VALUES ('delete', old.id, old.title, old.heading, old.text);
END;

CREATE TRIGGER IF NOT EXISTS vault_chunks_au AFTER UPDATE OF title, heading, text ON vault_chunks BEGIN
    INSERT INTO vault_chunks_fts(vault_chunks_fts, rowid, title, heading, text) VALUES ('delete', old.id, old.title, old.heading, old.text);
    INSERT INTO vault_chunks_fts(rowid, title, heading, text) VALUES (new.id, new.title, new.heading, new.text);
END;
