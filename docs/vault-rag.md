# Vault RAG for the front door

Semantic + lexical search over the Obsidian vault, exposed to the front door as one MCP tool, `notes_search`.

## Decisions (settled with the owner, 2026-12-13)

| Area | Decision |
|---|---|
| Goal | Both semantic recall and in-body keyword search |
| Integration | New read-tier MCP tool `notes_search(query, k?, folder?, tag?, since?)` in the `notes` TOOL_GROUP. `notes_find` unchanged (tree/read, used to open a full note) |
| Scope | `settings.obsidian_vault_path` only, `.md` only. New setting `vault_rag_exclude: Vec<String>` (relative folders, default empty) on top of the existing skip list in `services/notes.rs` (.git, .obsidian, .trash, node_modules, …) |
| Privacy | Available to the Claude engine. Hidden from Hermes (`frontdoor:hermes` client) unless `vault_rag_hermes: bool` (default false) is on. The Apple Mail tools have the same gate under `mail_hermes: bool` (default false) |
| Embeddings | Local Ollama `POST http://127.0.0.1:11434/api/embed`, model setting `vault_rag_model` (default `embeddinggemma`). Model change ⇒ full re-embed. Ollama down ⇒ index chunks without vectors, search falls back to FTS-only, and fills vectors later |
| Storage | `workbench.db`: chunk table + f32 BLOB embeddings, brute-force cosine in memory. FTS5 table over chunk text |
| Chunking | Split by Markdown heading section; sections > ~400 tokens (~1600 chars) split further with ~15% overlap. Embedded text is prefixed `"<note title> › <heading path>\n"`. Strip YAML frontmatter from the body; keep `tags` (frontmatter + inline `#tag`) and `date`/mtime as filter metadata |
| Freshness | Startup scan, incremental by mtime then content hash (sha256 of file). `notify` watcher on the vault, debounced (~2 s), re-index changed files, delete removed ones |
| Ranking | FTS5 BM25 top-N + cosine top-N, fused with reciprocal rank fusion (k=60). Defaults k=8, snippet ≈600 chars, min-score floor so weak matches are dropped (return empty list + `note: "no relevant notes"`) |
| Prompt | One SYSTEM_PROMPT line: for questions about the user's own decisions, ideas, people or past work, call notes_search before answering and cite the notes used as deep links. Extend the `notes` group description so jev routes "what did I… / my notes on… / remind me…" to it |
| Citations | Existing deep-link format: `/?tab=notes&path=<abs path>` (+ `&heading=<slug>` optional). Each result carries a ready-made `link` field, like other tools |
| Settings UI | Index status in Settings: notes/chunks indexed, chunks without vectors, last run, Ollama reachable, model |
| Out of scope (v1) | Notes page / command palette search, wikilink graph expansion, second vault |

## Implementation

### Server (`server/`)

1. **Migration** `migrations/0018_vault_rag.sql`:
   - `vault_files(path TEXT PRIMARY KEY, mtime INTEGER, hash TEXT, indexed_at TEXT)`
   - `vault_chunks(id INTEGER PRIMARY KEY, path TEXT REFERENCES vault_files(path) ON DELETE CASCADE, ord INTEGER, title TEXT, heading TEXT, text TEXT, tags TEXT /*json*/, note_date TEXT, model TEXT, embedding BLOB)`
   - `vault_chunks_fts` FTS5 (content=`vault_chunks`, columns title, heading, text) + triggers, mirroring `0013_quick_notes.sql`.
2. **Settings** (`models.rs` `WorkbenchSettings`, all `#[serde(default…)]`): `vault_rag_enabled: bool` (true), `vault_rag_model: String` ("embeddinggemma"), `vault_rag_ollama_url: String` ("http://127.0.0.1:11434"), `vault_rag_exclude: Vec<String>`, `vault_rag_hermes: bool` (false). Add them to android `WorkbenchApi.kt` settings model and web `types.ts` so round-trips do not drop them.
3. **Service** `services/vault_rag.rs`:
   - `chunk_markdown(title, body) -> Vec<Chunk>` (pure, unit-tested).
   - `sync_vault(state)` incremental scan; `index_file`, `remove_file`; embed in batches (e.g. 32) via reqwest; store embeddings as little-endian f32 BLOB.
   - In-memory vector cache (`RwLock<Vec<(chunk_id, Vec<f32>)>>` on AppState or a OnceLock) rebuilt on startup and updated per file.
   - `search(state, query, k, folder, tag, since) -> Vec<Hit>`: FTS (escape the query into safe FTS5 tokens) + embed query + cosine, `rrf_merge` (pure, unit-tested), filters, min-score, snippet, `link`.
   - `status(state)` for the Settings line.
   - `spawn_vault_rag_loop(state)`: initial sync + `notify` watcher (add `notify` / `notify-debouncer-mini` to Cargo.toml). Re-reads settings so vault path / model changes trigger a resync. Registered in `main.rs` with the other loops.
4. **Routes** `routes/vault_rag.rs`: `GET /api/vault-rag/search`, `GET /api/vault-rag/status`, `POST /api/vault-rag/reindex`. Register in `routes/mod.rs` and add to `ROUTE_COVERAGE` (search → notes_search) or `ROUTE_EXCLUSIONS` (status/reindex, UI-only) in `mcp/coverage.rs`.
5. **MCP**: `catalog.rs` add `notes_search` (Read). `exec.rs` dispatch to the service. `services/frontdoor.rs`: add to the `notes` group, extend its description, add the SYSTEM_PROMPT line. `mcp/server.rs`: when the client is `frontdoor:hermes` and `vault_rag_hermes` is false, omit `notes_search` from list_tools and refuse calls to it.
6. **Tests**: chunker (headings, frontmatter, long sections, tags), change detection (mtime/hash), `rrf_merge`, hermes gating, existing catalog/coverage/tool-group tests pass.

### Web (`web/`)
- `api.ts`: status + reindex calls. Settings page: status line + "Reindex" button + the new settings fields.
- Confirm `FrontdoorChat` deep-link handler opens `/?tab=notes&path=…`; add `heading` scroll if cheap, else ignore it.

### Android (`android/`)
- Settings model fields (above). Make links in Ask screen `MarkdownText` with `/?tab=notes&path=` open the existing Obsidian note viewer (`MoreScreens.kt`). If Ask links are not clickable today, add that.

## Verification
- `make test` (cargo test, web build, Vitest, Playwright smoke). Android: `make android-build`.
- Never restart the daemon on :4173. Run an isolated instance from `server/`:
  `HOME=<tmp> ./target/debug/workbench-server --host 127.0.0.1 --port 4199 --static-dir ../web/dist` with settings pointing at the real vault, and check `/api/vault-rag/status` and `/api/vault-rag/search?q=…`.
- Owner's 10-question check set: right note in top 3 for ≥ 8.

## Notes tree content search

`GET /api/notes/tree?source=obsidian&scope=content&q=…` answers `q` from this index (one entry per note, best first, at most 50, notes inside dot-folders left out) through `vault_rag::search_capped`. It returns `409 {"error":"vault index unavailable"}` when `vault_rag_enabled` is off, the vault path is not a folder, or the index holds no notes. With `envelope=true` the response is `{entries, folders, mode}`, where `mode` is `semantic` (hybrid search) or `keyword` (Ollama unavailable, FTS only). `notes_search` keeps its cap of 25.
