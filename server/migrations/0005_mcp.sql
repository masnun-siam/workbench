-- MCP server + front-door agent: audit log of every tool call and server-side confirmation tokens.
CREATE TABLE IF NOT EXISTS mcp_calls (
    id TEXT PRIMARY KEY,
    client TEXT NOT NULL,
    chat_id TEXT,
    tool TEXT NOT NULL,
    args_json TEXT NOT NULL,
    tier TEXT NOT NULL,
    confirmed INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, -- ok | error | needs_confirmation | denied
    error TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_created ON mcp_calls (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_chat ON mcp_calls (chat_id);

CREATE TABLE IF NOT EXISTS mcp_confirmations (
    token TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    args_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    client TEXT NOT NULL,
    chat_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | denied | expired | executed
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_conf_chat ON mcp_confirmations (chat_id, status);
