//! Vault RAG: semantic + lexical search over the Obsidian vault.
//!
//! Notes are split into heading-section chunks, stored in `workbench.db` (`vault_chunks`, an FTS5
//! table over the text, and f32 embeddings from a local Ollama model as BLOBs). Search fuses an
//! FTS5 BM25 ranking with a brute-force cosine ranking (reciprocal rank fusion). When Ollama is
//! down chunks are indexed without vectors, search falls back to FTS only, and the vectors are
//! filled in later.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock,
    },
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use walkdir::WalkDir;

use crate::{
    db,
    error::{AppError, AppResult},
    services::notes,
    state::AppState,
};

const MAX_SECTION_CHARS: usize = 1600;
const OVERLAP_CHARS: usize = 240;
const EMBED_BATCH: usize = 32;
const RRF_K: f64 = 60.0;
const LIST_N: usize = 50;
const SNIPPET_CHARS: usize = 600;
const DEFAULT_K: usize = 8;
const MAX_K: usize = 25;
/// A semantic-only hit needs at least this cosine similarity to count as relevant.
const COSINE_MIN: f32 = 0.32;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const DEBOUNCE: Duration = Duration::from_secs(2);
const TICK: Duration = Duration::from_secs(60);

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

struct CacheEntry {
    id: i64,
    path: String,
    tags: Vec<String>,
    date: String,
    vec: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct LastRun {
    pub finished_at: String,
    pub duration_ms: u64,
    pub files_indexed: usize,
    pub files_removed: usize,
    pub chunks_embedded: usize,
    pub error: Option<String>,
}

/// Runtime state held on `AppState`.
pub struct VaultRag {
    cache: RwLock<Vec<CacheEntry>>,
    last_run: Mutex<Option<LastRun>>,
    last_error: Mutex<Option<String>>,
    syncing: AtomicBool,
    force_full: AtomicBool,
    wake: tokio::sync::Notify,
    sync_lock: tokio::sync::Mutex<()>,
    http: reqwest::Client,
}

impl VaultRag {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            cache: RwLock::new(Vec::new()),
            last_run: Mutex::new(None),
            last_error: Mutex::new(None),
            syncing: AtomicBool::new(false),
            force_full: AtomicBool::new(false),
            wake: tokio::sync::Notify::new(),
            sync_lock: tokio::sync::Mutex::new(()),
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(120))
                .build()
                .unwrap_or_default(),
        })
    }

    fn cache_remove_path(&self, path: &str) {
        if let Ok(mut c) = self.cache.write() {
            c.retain(|e| e.path != path);
        }
    }

    /// Wakes the background loop (e.g. after settings changed) so it rescans without waiting.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    fn cache_clear(&self) {
        if let Ok(mut c) = self.cache.write() {
            c.clear();
        }
    }

    fn set_error(&self, e: Option<String>) {
        if let Ok(mut g) = self.last_error.lock() {
            *g = e;
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Chunking (pure)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct Chunk {
    /// Heading path, e.g. `Plan › Risks` (empty before the first heading).
    pub heading: String,
    pub text: String,
}

/// The text that gets embedded: `"<note title> › <heading path>\n<text>"`.
fn embed_text(title: &str, heading: &str, text: &str) -> String {
    if heading.is_empty() {
        format!("{title}\n{text}")
    } else {
        format!("{title} \u{203a} {heading}\n{text}")
    }
}

fn parse_heading(line: &str) -> Option<(usize, String)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let t = &line[indent..];
    let hashes = t.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = &t[hashes..];
    if !rest.is_empty() && !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    let text = rest.trim().trim_end_matches('#').trim().to_string();
    Some((hashes, text))
}

fn is_fence(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```") || t.starts_with("~~~")
}

/// Splits a Markdown body (frontmatter already stripped) into heading-section chunks. Sections
/// longer than `MAX_SECTION_CHARS` are split further with ~15% overlap.
pub fn chunk_markdown(body: &str) -> Vec<Chunk> {
    let mut stack: Vec<(usize, String)> = Vec::new();
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut cur = String::new();
    let mut cur_path = String::new();
    let mut in_fence = false;

    for line in body.lines() {
        if is_fence(line) {
            in_fence = !in_fence;
        } else if !in_fence {
            if let Some((level, text)) = parse_heading(line) {
                sections.push((std::mem::take(&mut cur_path), std::mem::take(&mut cur)));
                while stack.last().map(|(l, _)| *l >= level).unwrap_or(false) {
                    stack.pop();
                }
                stack.push((level, text));
                cur_path = stack
                    .iter()
                    .filter(|(_, t)| !t.is_empty())
                    .map(|(_, t)| t.as_str())
                    .collect::<Vec<_>>()
                    .join(" \u{203a} ");
                continue;
            }
        }
        cur.push_str(line);
        cur.push('\n');
    }
    sections.push((cur_path, cur));

    let mut out = Vec::new();
    for (heading, text) in sections {
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        for piece in split_section(text) {
            out.push(Chunk { heading: heading.clone(), text: piece });
        }
    }
    out
}

fn char_len(s: &str) -> usize {
    s.chars().count()
}

/// Cuts `s` into pieces of at most `max` chars, preferring newline/space boundaries.
fn hard_split(s: &str, max: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest: &str = s;
    while char_len(rest) > max {
        let cut_byte = rest.char_indices().nth(max).map(|(i, _)| i).unwrap_or(rest.len());
        let window = &rest[..cut_byte];
        let half = rest.char_indices().nth(max / 2).map(|(i, _)| i).unwrap_or(0);
        let cut = window
            .rfind('\n')
            .filter(|i| *i > half)
            .or_else(|| window.rfind(' ').filter(|i| *i > half))
            .unwrap_or(cut_byte);
        let (head, tail) = rest.split_at(cut);
        if !head.trim().is_empty() {
            out.push(head.trim().to_string());
        }
        rest = tail.trim_start();
    }
    if !rest.trim().is_empty() {
        out.push(rest.trim().to_string());
    }
    out
}

fn tail_overlap(s: &str, overlap: usize) -> String {
    let n = char_len(s);
    if n <= overlap {
        return String::new();
    }
    let start = s.char_indices().nth(n - overlap).map(|(i, _)| i).unwrap_or(0);
    let tail = &s[start..];
    // Begin at a word boundary so the overlap does not open mid-word.
    match tail.find(char::is_whitespace) {
        Some(i) => tail[i..].trim_start().to_string(),
        None => tail.to_string(),
    }
}

fn split_section(text: &str) -> Vec<String> {
    if char_len(text) <= MAX_SECTION_CHARS {
        return vec![text.to_string()];
    }
    let mut units: Vec<String> = Vec::new();
    for para in text.split("\n\n") {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        if char_len(p) > MAX_SECTION_CHARS {
            units.extend(hard_split(p, MAX_SECTION_CHARS));
        } else {
            units.push(p.to_string());
        }
    }
    let mut out = Vec::new();
    let mut buf = String::new();
    for u in units {
        if buf.is_empty() {
            buf = u;
        } else if char_len(&buf) + 2 + char_len(&u) <= MAX_SECTION_CHARS {
            buf.push_str("\n\n");
            buf.push_str(&u);
        } else {
            let tail = tail_overlap(&buf, OVERLAP_CHARS);
            out.push(std::mem::take(&mut buf));
            buf = if tail.is_empty() { u } else { format!("{tail}\n\n{u}") };
        }
    }
    if !buf.trim().is_empty() {
        out.push(buf);
    }
    out
}

/// Tags from frontmatter (`tags`/`tag`) and inline `#tag` tokens (outside code fences),
/// lowercase, without the leading `#`.
pub fn extract_tags(frontmatter: &str, body: &str) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    if let Ok(serde_yaml::Value::Mapping(m)) = serde_yaml::from_str::<serde_yaml::Value>(frontmatter) {
        for key in ["tags", "tag"] {
            match m.get(key) {
                Some(serde_yaml::Value::Sequence(seq)) => {
                    for v in seq {
                        if let Some(s) = v.as_str() {
                            tags.push(s.to_string());
                        }
                    }
                }
                Some(serde_yaml::Value::String(s)) => {
                    tags.extend(s.split(|c: char| c == ',' || c.is_whitespace()).map(str::to_string));
                }
                _ => {}
            }
        }
    }
    let mut in_fence = false;
    for line in body.lines() {
        if is_fence(line) {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        for tok in line.split_whitespace() {
            let Some(rest) = tok.strip_prefix('#') else { continue };
            let tag: String = rest.chars().take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '/')).collect();
            if tag.chars().next().map(|c| c.is_alphabetic()).unwrap_or(false) {
                tags.push(tag);
            }
        }
    }
    let mut out: Vec<String> = tags
        .into_iter()
        .map(|t| t.trim().trim_start_matches('#').to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}

fn is_ymd(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[7] == b'-'
        && b[8..10].iter().all(u8::is_ascii_digit)
}

/// Frontmatter `date` (YYYY-MM-DD) or, failing that, the file's mtime date.
fn note_date(frontmatter: &str, mtime_ms: i64) -> String {
    if let Ok(serde_yaml::Value::Mapping(m)) = serde_yaml::from_str::<serde_yaml::Value>(frontmatter) {
        if let Some(s) = m.get("date").and_then(|v| v.as_str()) {
            if is_ymd(s) {
                return s[..10].to_string();
            }
        }
    }
    DateTime::<Utc>::from_timestamp_millis(mtime_ms)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------------------------
// Ranking helpers (pure)
// ---------------------------------------------------------------------------------------------

/// Reciprocal rank fusion of best-first id lists: `sum(1 / (k + rank))`, best first.
pub fn rrf_merge(lists: &[Vec<i64>], k: f64) -> Vec<(i64, f64)> {
    let mut score: HashMap<i64, f64> = HashMap::new();
    for l in lists {
        for (rank, id) in l.iter().enumerate() {
            *score.entry(*id).or_default() += 1.0 / (k + rank as f64 + 1.0);
        }
    }
    let mut v: Vec<(i64, f64)> = score.into_iter().collect();
    v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    v
}

const STOPWORDS: &[&str] = &[
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "was", "were", "what", "which", "who", "how",
    "why", "when", "where", "did", "do", "does", "i", "my", "me", "we", "our", "about", "with", "that", "this", "it", "be",
    "have", "has", "had", "from", "by", "at", "as", "remember", "remind",
];

/// Lowercase alphanumeric search terms, stopwords dropped (kept if that would leave nothing).
pub fn fts_terms(raw: &str) -> Vec<String> {
    let all: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    let mut kept: Vec<String> = all.iter().filter(|w| !STOPWORDS.contains(&w.as_str())).cloned().collect();
    if kept.is_empty() {
        kept = all;
    }
    let mut seen = HashSet::new();
    kept.retain(|w| seen.insert(w.clone()));
    kept
}

/// A safe FTS5 query: every term quoted, joined with `op` (`AND` / `OR`).
pub fn fts_query(terms: &[String], op: &str) -> Option<String> {
    if terms.is_empty() {
        return None;
    }
    Some(terms.iter().map(|t| format!("\"{}\"", t.replace('"', ""))).collect::<Vec<_>>().join(&format!(" {op} ")))
}

fn encode_vec(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|f| f.to_le_bytes()).collect()
}

fn decode_vec(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn snippet(text: &str, terms: &[String]) -> String {
    let chars: Vec<char> = text.trim().chars().collect();
    if chars.len() <= SNIPPET_CHARS {
        return chars.into_iter().collect();
    }
    let lower = text.trim().to_lowercase();
    let hit = terms
        .iter()
        .filter_map(|t| lower.find(t.as_str()))
        .min()
        .map(|byte| lower[..byte].chars().count())
        .unwrap_or(0);
    let mut start = hit.saturating_sub(150);
    if start + SNIPPET_CHARS > chars.len() {
        start = chars.len() - SNIPPET_CHARS;
    }
    let end = start + SNIPPET_CHARS;
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 {
        s.insert(0, '\u{2026}');
    }
    if end < chars.len() {
        s.push('\u{2026}');
    }
    s
}

// ---------------------------------------------------------------------------------------------
// Ollama
// ---------------------------------------------------------------------------------------------

#[derive(Debug)]
struct EmbedError {
    unreachable: bool,
    message: String,
}

async fn embed(rag: &VaultRag, base: &str, model: &str, inputs: &[String]) -> Result<Vec<Vec<f32>>, EmbedError> {
    #[derive(Deserialize)]
    struct Resp {
        embeddings: Vec<Vec<f32>>,
    }
    let url = format!("{}/api/embed", base.trim_end_matches('/'));
    let resp = rag
        .http
        .post(&url)
        .json(&serde_json::json!({ "model": model, "input": inputs, "truncate": true }))
        .send()
        .await
        .map_err(|e| EmbedError { unreachable: true, message: format!("Ollama not reachable at {base}: {e}") })?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(EmbedError {
            unreachable: status.is_server_error() && body.is_empty(),
            message: format!("Ollama embed failed ({status}): {}", body.chars().take(200).collect::<String>()),
        });
    }
    let parsed: Resp = resp
        .json()
        .await
        .map_err(|e| EmbedError { unreachable: false, message: format!("bad Ollama response: {e}") })?;
    if parsed.embeddings.len() != inputs.len() {
        return Err(EmbedError {
            unreachable: false,
            message: format!("Ollama returned {} embeddings for {} inputs", parsed.embeddings.len(), inputs.len()),
        });
    }
    let mut vecs = parsed.embeddings;
    vecs.iter_mut().for_each(|v| normalize(v));
    Ok(vecs)
}

fn query_prompt(model: &str, q: &str) -> String {
    if model.starts_with("embeddinggemma") {
        format!("task: search result | query: {q}")
    } else {
        q.to_string()
    }
}

// ---------------------------------------------------------------------------------------------
// Indexing
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Default)]
struct SyncReport {
    files_indexed: usize,
    files_removed: usize,
    chunks_embedded: usize,
}

struct ScanFile {
    path: String,
    mtime_ms: i64,
}

fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn scan_vault(root: &Path, exclude: &[String]) -> Vec<ScanFile> {
    let excluded: Vec<PathBuf> = exclude
        .iter()
        .map(|e| e.trim().trim_matches('/'))
        .filter(|e| !e.is_empty())
        .map(|e| root.join(e))
        .collect();
    let mut out = Vec::new();
    let walker = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !notes::should_skip(e) && !(e.file_type().is_dir() && excluded.iter().any(|x| e.path() == x.as_path())));
    for entry in walker.flatten() {
        let path = entry.path();
        if !entry.file_type().is_file() {
            continue;
        }
        if !path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("md")).unwrap_or(false) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_FILE_BYTES {
            continue;
        }
        out.push(ScanFile { path: path.to_string_lossy().to_string(), mtime_ms: mtime_ms(&meta) });
    }
    out
}

fn hash_hex(raw: &str) -> String {
    Sha256::digest(raw.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

async fn delete_file_rows(pool: &SqlitePool, path: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM vault_chunks WHERE path = ?").bind(path).execute(pool).await?;
    sqlx::query("DELETE FROM vault_files WHERE path = ?").bind(path).execute(pool).await?;
    Ok(())
}

/// Re-chunks one file and stores its chunks (without embeddings; `backfill` adds those).
async fn index_file(pool: &SqlitePool, path: &str, mtime_ms: i64, hash: &str, raw: &str) -> AppResult<usize> {
    let title = Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let (frontmatter, body) = notes::split_frontmatter(raw);
    let chunks = chunk_markdown(&body);
    let tags = serde_json::to_string(&extract_tags(&frontmatter, &body)).unwrap_or_else(|_| "[]".into());
    let date = note_date(&frontmatter, mtime_ms);

    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO vault_files (path, mtime, hash, indexed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, hash = excluded.hash, indexed_at = excluded.indexed_at",
    )
    .bind(path)
    .bind(mtime_ms)
    .bind(hash)
    .bind(Utc::now().to_rfc3339())
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM vault_chunks WHERE path = ?").bind(path).execute(&mut *tx).await?;
    for (ord, c) in chunks.iter().enumerate() {
        sqlx::query("INSERT INTO vault_chunks (path, ord, title, heading, text, tags, note_date) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(path)
            .bind(ord as i64)
            .bind(&title)
            .bind(&c.heading)
            .bind(&c.text)
            .bind(&tags)
            .bind(&date)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(chunks.len())
}

/// Embeds every chunk that has no vector yet, in batches. Stops quietly when Ollama is down.
async fn backfill(state: &AppState) -> AppResult<usize> {
    let rag = &state.vault_rag;
    let settings = db::get_settings(&state.pool).await?;
    let model = settings.vault_rag_model.trim().to_string();
    let mut embedded = 0usize;
    let mut cursor = 0i64;
    loop {
        let rows: Vec<(i64, String, String, String, String, String, String)> = sqlx::query_as(
            "SELECT id, path, title, heading, text, tags, note_date FROM vault_chunks
             WHERE embedding IS NULL AND id > ? ORDER BY id LIMIT ?",
        )
        .bind(cursor)
        .bind(EMBED_BATCH as i64)
        .fetch_all(&state.pool)
        .await?;
        let Some(last) = rows.last() else { break };
        cursor = last.0;
        let inputs: Vec<String> = rows.iter().map(|r| embed_text(&r.2, &r.3, &r.4)).collect();
        let vecs = match embed(rag, &settings.vault_rag_ollama_url, &model, &inputs).await {
            Ok(v) => v,
            Err(e) => {
                rag.set_error(Some(e.message.clone()));
                if e.unreachable {
                    break;
                }
                // One bad batch must not block the rest: skip it, it is retried on the next pass.
                tracing::warn!(error = %e.message, "vault rag: embed batch failed");
                continue;
            }
        };
        let mut tx = state.pool.begin().await?;
        for (row, v) in rows.iter().zip(&vecs) {
            sqlx::query("UPDATE vault_chunks SET embedding = ?, model = ? WHERE id = ?")
                .bind(encode_vec(v))
                .bind(&model)
                .bind(row.0)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        if let Ok(mut c) = rag.cache.write() {
            for (row, v) in rows.iter().zip(vecs) {
                let tags: Vec<String> = serde_json::from_str(&row.5).unwrap_or_default();
                c.push(CacheEntry { id: row.0, path: row.1.clone(), tags, date: row.6.clone(), vec: v });
            }
        }
        embedded += rows.len();
        rag.set_error(None);
    }
    Ok(embedded)
}

async fn load_cache(state: &AppState) -> AppResult<()> {
    let settings = db::get_settings(&state.pool).await?;
    let rows: Vec<(i64, String, String, String, Vec<u8>)> = sqlx::query_as(
        "SELECT id, path, tags, note_date, embedding FROM vault_chunks WHERE embedding IS NOT NULL AND model = ?",
    )
    .bind(settings.vault_rag_model.trim())
    .fetch_all(&state.pool)
    .await?;
    let entries: Vec<CacheEntry> = rows
        .into_iter()
        .map(|(id, path, tags, date, blob)| CacheEntry {
            id,
            path,
            tags: serde_json::from_str(&tags).unwrap_or_default(),
            date,
            vec: decode_vec(&blob),
        })
        .collect();
    if let Ok(mut c) = state.vault_rag.cache.write() {
        *c = entries;
    }
    Ok(())
}

async fn sync_inner(state: &AppState, force: bool) -> AppResult<SyncReport> {
    let rag = &state.vault_rag;
    let settings = db::get_settings(&state.pool).await?;
    let mut report = SyncReport::default();
    let root = PathBuf::from(settings.obsidian_vault_path.trim());
    if !settings.vault_rag_enabled || settings.obsidian_vault_path.trim().is_empty() || !root.is_dir() {
        return Ok(report);
    }
    let model = settings.vault_rag_model.trim().to_string();

    // A model change invalidates every stored vector: re-embed everything.
    let stale = sqlx::query("UPDATE vault_chunks SET embedding = NULL, model = NULL WHERE model IS NOT NULL AND model != ?")
        .bind(&model)
        .execute(&state.pool)
        .await?;
    if stale.rows_affected() > 0 || force {
        rag.cache_clear();
    }
    if force {
        sqlx::query("UPDATE vault_files SET mtime = 0, hash = ''").execute(&state.pool).await?;
    }

    let exclude = settings.vault_rag_exclude.clone();
    let scan_root = root.clone();
    let scanned = tokio::task::spawn_blocking(move || scan_vault(&scan_root, &exclude))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("scan failed: {e}")))?;

    let existing: Vec<(String, i64, String)> =
        sqlx::query_as("SELECT path, mtime, hash FROM vault_files").fetch_all(&state.pool).await?;
    let existing: HashMap<String, (i64, String)> = existing.into_iter().map(|(p, m, h)| (p, (m, h))).collect();

    let mut seen: HashSet<&str> = HashSet::new();
    for f in &scanned {
        seen.insert(f.path.as_str());
        let prev = existing.get(&f.path);
        if prev.map(|(m, _)| *m == f.mtime_ms).unwrap_or(false) {
            continue;
        }
        let Ok(raw) = tokio::fs::read_to_string(&f.path).await else { continue };
        let hash = hash_hex(&raw);
        if prev.map(|(_, h)| *h == hash).unwrap_or(false) {
            sqlx::query("UPDATE vault_files SET mtime = ? WHERE path = ?").bind(f.mtime_ms).bind(&f.path).execute(&state.pool).await?;
            continue;
        }
        rag.cache_remove_path(&f.path);
        index_file(&state.pool, &f.path, f.mtime_ms, &hash, &raw).await?;
        report.files_indexed += 1;
    }
    for path in existing.keys() {
        if !seen.contains(path.as_str()) {
            rag.cache_remove_path(path);
            delete_file_rows(&state.pool, path).await?;
            report.files_removed += 1;
        }
    }

    report.chunks_embedded = backfill(state).await?;
    Ok(report)
}

/// Incremental scan of the vault (mtime, then content hash), then embeds whatever lacks a vector.
pub(crate) async fn sync_vault(state: &AppState, force: bool) {
    let rag = &state.vault_rag;
    let _guard = rag.sync_lock.lock().await;
    rag.syncing.store(true, Ordering::SeqCst);
    let started = Instant::now();
    let result = sync_inner(state, force).await;
    rag.syncing.store(false, Ordering::SeqCst);
    let mut run = LastRun {
        finished_at: Utc::now().to_rfc3339(),
        duration_ms: started.elapsed().as_millis() as u64,
        ..Default::default()
    };
    match result {
        Ok(r) => {
            run.files_indexed = r.files_indexed;
            run.files_removed = r.files_removed;
            run.chunks_embedded = r.chunks_embedded;
            tracing::info!(
                files = r.files_indexed,
                removed = r.files_removed,
                embedded = r.chunks_embedded,
                ms = run.duration_ms,
                "vault rag sync finished"
            );
        }
        Err(e) => {
            run.error = Some(e.to_string());
            tracing::warn!(error = %e, "vault rag sync failed");
        }
    }
    if let Ok(mut g) = rag.last_run.lock() {
        *g = Some(run);
    }
}

/// Embeds pending chunks without a vault scan (cheap retry when Ollama comes back).
async fn backfill_only(state: &AppState) {
    let rag = &state.vault_rag;
    let _guard = rag.sync_lock.lock().await;
    if let Err(e) = backfill(state).await {
        rag.set_error(Some(e.to_string()));
    }
}

/// Asks the background loop for a full re-chunk and re-embed of the vault.
pub fn request_reindex(state: &AppState) {
    state.vault_rag.force_full.store(true, Ordering::SeqCst);
    state.vault_rag.wake.notify_one();
}

fn settings_key(s: &crate::models::WorkbenchSettings) -> String {
    format!(
        "{}|{}|{}|{}|{:?}",
        s.vault_rag_enabled,
        s.obsidian_vault_path.trim(),
        s.vault_rag_model.trim(),
        s.vault_rag_ollama_url.trim(),
        s.vault_rag_exclude
    )
}

fn event_relevant(ev: &notify::Event) -> bool {
    if matches!(ev.kind, notify::EventKind::Access(_)) {
        return false;
    }
    ev.paths.iter().any(|p| {
        let skipped = p.components().any(|c| notes::is_skipped_dir_name(&c.as_os_str().to_string_lossy()));
        let ok_ext = match p.extension().and_then(|e| e.to_str()) {
            Some(e) => e.eq_ignore_ascii_case("md"),
            None => true, // folder created/renamed/removed
        };
        !skipped && ok_ext
    })
}

/// Startup scan plus a debounced `notify` watcher on the vault. Re-reads settings so a changed
/// vault path, model or exclude list triggers a resync.
pub fn spawn_vault_rag_loop(state: AppState) {
    tokio::spawn(async move {
        use notify::Watcher;
        if let Err(e) = load_cache(&state).await {
            tracing::warn!(error = %e, "vault rag: loading vector cache failed");
        }
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let mut watcher: Option<(String, notify::RecommendedWatcher)> = None;
        let mut last_key: Option<String> = None;
        let mut dirty = false;
        loop {
            let Ok(settings) = db::get_settings(&state.pool).await else {
                tokio::time::sleep(TICK).await;
                continue;
            };
            let key = settings_key(&settings);
            let vault = settings.obsidian_vault_path.trim().to_string();
            let active = settings.vault_rag_enabled && !vault.is_empty() && Path::new(&vault).is_dir();

            if active && watcher.as_ref().map(|(p, _)| p != &vault).unwrap_or(true) {
                let tx2 = tx.clone();
                let made = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                    if let Ok(ev) = res {
                        if event_relevant(&ev) {
                            let _ = tx2.send(());
                        }
                    }
                });
                watcher = match made {
                    Ok(mut w) => match w.watch(Path::new(&vault), notify::RecursiveMode::Recursive) {
                        Ok(()) => Some((vault.clone(), w)),
                        Err(e) => {
                            tracing::warn!(error = %e, "vault rag: cannot watch vault");
                            None
                        }
                    },
                    Err(e) => {
                        tracing::warn!(error = %e, "vault rag: cannot create watcher");
                        None
                    }
                };
            } else if !active {
                watcher = None;
            }

            let force = state.vault_rag.force_full.swap(false, Ordering::SeqCst);
            if force || dirty || last_key.as_deref() != Some(key.as_str()) {
                sync_vault(&state, force).await;
                last_key = Some(key);
                dirty = false;
            } else if active {
                let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vault_chunks WHERE embedding IS NULL")
                    .fetch_one(&state.pool)
                    .await
                    .unwrap_or(0);
                if pending > 0 {
                    backfill_only(&state).await;
                }
            }

            tokio::select! {
                _ = rx.recv() => {
                    // Debounce: keep draining until the vault is quiet for DEBOUNCE.
                    while let Ok(Some(())) = tokio::time::timeout(DEBOUNCE, rx.recv()).await {}
                    dirty = true;
                }
                _ = state.vault_rag.wake.notified() => {}
                _ = tokio::time::sleep(TICK) => {}
            }
        }
    });
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SearchParams {
    #[serde(alias = "q")]
    pub query: String,
    pub k: Option<usize>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub since: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub path: String,
    pub rel_path: String,
    pub title: String,
    pub heading: String,
    pub snippet: String,
    pub score: f64,
    pub similarity: Option<f32>,
    pub tags: Vec<String>,
    pub date: String,
    pub link: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResponse {
    pub query: String,
    /// `hybrid` (BM25 + vectors) or `fts` (keyword only: Ollama or the model is unavailable).
    pub mode: &'static str,
    pub results: Vec<Hit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

struct Filter {
    folder: Option<PathBuf>,
    tag: Option<String>,
    since: Option<String>,
    /// Vault root: drop notes inside a dot-folder below it (epic #1 D6).
    skip_dot_under: Option<PathBuf>,
}

/// True when `path`, taken relative to `root`, sits inside a dot-folder.
pub fn in_dot_folder(root: &Path, path: &Path) -> bool {
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.parent()
        .map(|p| p.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')))
        .unwrap_or(false)
}

impl Filter {
    fn any(&self) -> bool {
        self.folder.is_some() || self.tag.is_some() || self.since.is_some() || self.skip_dot_under.is_some()
    }

    fn matches(&self, path: &str, tags: &[String], date: &str) -> bool {
        if let Some(root) = &self.skip_dot_under {
            if in_dot_folder(root, Path::new(path)) {
                return false;
            }
        }
        if let Some(f) = &self.folder {
            if !Path::new(path).starts_with(f) {
                return false;
            }
        }
        if let Some(t) = &self.tag {
            let nested = format!("{t}/");
            if !tags.iter().any(|x| x == t || x.starts_with(&nested)) {
                return false;
            }
        }
        if let Some(s) = &self.since {
            if date.is_empty() || date < s.as_str() {
                return false;
            }
        }
        true
    }
}

fn build_filter(root: &Path, p: &SearchParams) -> AppResult<Filter> {
    let folder = p
        .folder
        .as_deref()
        .map(|f| f.trim().trim_matches('/'))
        .filter(|f| !f.is_empty())
        .map(|f| if Path::new(f).is_absolute() { PathBuf::from(f) } else { root.join(f) });
    let tag = p
        .tag
        .as_deref()
        .map(|t| t.trim().trim_start_matches('#').to_lowercase())
        .filter(|t| !t.is_empty());
    let since = match p.since.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) if is_ymd(s) => Some(s[..10].to_string()),
        Some(s) => return Err(AppError::BadRequest(format!("'since' must be YYYY-MM-DD, got '{s}'"))),
        None => None,
    };
    Ok(Filter { folder, tag, since, skip_dot_under: None })
}

#[derive(sqlx::FromRow)]
struct FtsRow {
    id: i64,
    path: String,
    tags: String,
    note_date: String,
}

async fn fts_ids(pool: &SqlitePool, query: &str, filter: &Filter, limit: i64) -> Vec<i64> {
    let rows: Result<Vec<FtsRow>, _> = sqlx::query_as(
        "SELECT c.id AS id, c.path AS path, c.tags AS tags, c.note_date AS note_date
         FROM vault_chunks_fts f JOIN vault_chunks c ON c.id = f.rowid
         WHERE vault_chunks_fts MATCH ?
         ORDER BY bm25(vault_chunks_fts, 5.0, 3.0, 1.0) LIMIT ?",
    )
    .bind(query)
    .bind(limit)
    .fetch_all(pool)
    .await;
    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "vault rag: fts query failed");
            return Vec::new();
        }
    };
    rows.into_iter()
        .filter(|r| {
            !filter.any() || {
                let tags: Vec<String> = serde_json::from_str(&r.tags).unwrap_or_default();
                filter.matches(&r.path, &tags, &r.note_date)
            }
        })
        .map(|r| r.id)
        .collect()
}

#[derive(sqlx::FromRow)]
struct ChunkRow {
    id: i64,
    path: String,
    title: String,
    heading: String,
    text: String,
    tags: String,
    note_date: String,
}

pub async fn search(state: &AppState, p: SearchParams) -> AppResult<SearchResponse> {
    search_capped(state, p, MAX_K, false).await
}

/// Number of notes in the index (cheap: no Ollama call, unlike [`status`]).
pub async fn indexed_note_count(state: &AppState) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM vault_files").fetch_one(&state.pool).await?)
}

/// [`search`] with its own cap on `k` and, with `skip_dot_dirs`, notes inside
/// dot-folders of the vault dropped before ranking.
pub async fn search_capped(
    state: &AppState,
    p: SearchParams,
    max_k: usize,
    skip_dot_dirs: bool,
) -> AppResult<SearchResponse> {
    let settings = db::get_settings(&state.pool).await?;
    if !settings.vault_rag_enabled {
        return Err(AppError::BadRequest("vault search is disabled (vault_rag_enabled is off)".into()));
    }
    let root = PathBuf::from(settings.obsidian_vault_path.trim());
    if settings.obsidian_vault_path.trim().is_empty() || !root.is_dir() {
        return Err(AppError::BadRequest("obsidian_vault_path is not set to an existing folder".into()));
    }
    let query = p.query.trim().to_string();
    if query.is_empty() {
        return Err(AppError::BadRequest("'query' is required".into()));
    }
    let k = p.k.unwrap_or(DEFAULT_K).clamp(1, max_k.max(1));
    let mut filter = build_filter(&root, &p)?;
    if skip_dot_dirs {
        filter.skip_dot_under = Some(root.clone());
    }
    let terms = fts_terms(&query);
    let fts_limit = if filter.any() { 1000 } else { 100 };

    // Lexical: chunks holding every term first (exact-term lookups), then any-term matches.
    let and_ids = match fts_query(&terms, "AND") {
        Some(q) => fts_ids(&state.pool, &q, &filter, fts_limit).await,
        None => Vec::new(),
    };
    let and_set: HashSet<i64> = and_ids.iter().copied().collect();
    let mut fts_list = and_ids;
    if terms.len() > 1 {
        if let Some(q) = fts_query(&terms, "OR") {
            for id in fts_ids(&state.pool, &q, &filter, fts_limit).await {
                if !and_set.contains(&id) {
                    fts_list.push(id);
                }
            }
        }
    }

    // Semantic: embed the query, brute-force cosine over the in-memory vectors.
    let model = settings.vault_rag_model.trim().to_string();
    let mut note: Option<String> = None;
    let qvec = match embed(&state.vault_rag, &settings.vault_rag_ollama_url, &model, &[query_prompt(&model, &query)]).await {
        Ok(mut v) => v.pop(),
        Err(e) => {
            note = Some(format!("semantic search unavailable, keyword results only ({})", e.message));
            None
        }
    };
    let mut cos: HashMap<i64, f32> = HashMap::new();
    let mut vec_list: Vec<i64> = Vec::new();
    let mut paths: HashMap<i64, String> = HashMap::new();
    if let Some(q) = &qvec {
        if let Ok(cache) = state.vault_rag.cache.read() {
            let mut scored: Vec<(i64, f32)> = Vec::new();
            for e in cache.iter() {
                if e.vec.len() != q.len() || !filter.matches(&e.path, &e.tags, &e.date) {
                    continue;
                }
                let s = dot(q, &e.vec);
                cos.insert(e.id, s);
                paths.insert(e.id, e.path.clone());
                scored.push((e.id, s));
            }
            scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            vec_list = scored.into_iter().filter(|(_, s)| *s >= COSINE_MIN).take(LIST_N).map(|(id, _)| id).collect();
        }
    }
    let hybrid = qvec.is_some() && !cos.is_empty();
    if qvec.is_some() && !hybrid {
        note = Some("no vectors indexed yet, keyword results only".into());
    }

    let fused = rrf_merge(&[fts_list.clone(), vec_list], RRF_K);
    let max_score = if hybrid { 2.0 / (RRF_K + 1.0) } else { 1.0 / (RRF_K + 1.0) };

    // Path lookup for FTS-only candidates, then one best chunk per note.
    let fts_only: Vec<i64> = fused.iter().map(|(id, _)| *id).filter(|id| !paths.contains_key(id)).collect();
    if !fts_only.is_empty() {
        let ph = fts_only.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("SELECT id, path FROM vault_chunks WHERE id IN ({ph})");
        let mut q = sqlx::query_as::<_, (i64, String)>(&sql);
        for id in &fts_only {
            q = q.bind(id);
        }
        for (id, path) in q.fetch_all(&state.pool).await? {
            paths.insert(id, path);
        }
    }
    let mut picked: Vec<(i64, f64)> = Vec::new();
    let mut seen_paths: HashSet<&str> = HashSet::new();
    for (id, score) in &fused {
        let relevant = !hybrid || and_set.contains(id) || cos.get(id).map(|c| *c >= COSINE_MIN).unwrap_or(false);
        if !relevant {
            continue;
        }
        let Some(path) = paths.get(id) else { continue };
        if seen_paths.insert(path.as_str()) {
            picked.push((*id, *score));
            if picked.len() >= k {
                break;
            }
        }
    }

    let mut results = Vec::new();
    if !picked.is_empty() {
        let ph = picked.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("SELECT id, path, title, heading, text, tags, note_date FROM vault_chunks WHERE id IN ({ph})");
        let mut q = sqlx::query_as::<_, ChunkRow>(&sql);
        for (id, _) in &picked {
            q = q.bind(id);
        }
        let rows: HashMap<i64, ChunkRow> = q.fetch_all(&state.pool).await?.into_iter().map(|r| (r.id, r)).collect();
        for (id, score) in &picked {
            let Some(r) = rows.get(id) else { continue };
            let rel = Path::new(&r.path).strip_prefix(&root).unwrap_or(Path::new(&r.path)).to_string_lossy().to_string();
            results.push(Hit {
                path: r.path.clone(),
                rel_path: rel,
                title: r.title.clone(),
                heading: r.heading.clone(),
                snippet: snippet(&r.text, &terms),
                score: ((score / max_score).min(1.0) * 1000.0).round() / 1000.0,
                similarity: cos.get(id).map(|c| (c * 1000.0).round() / 1000.0),
                tags: serde_json::from_str(&r.tags).unwrap_or_default(),
                date: r.note_date.clone(),
                link: crate::mcp::exec::link_note(&r.path),
            });
        }
    }
    if results.is_empty() && note.is_none() {
        note = Some("no relevant notes".into());
    }
    Ok(SearchResponse { query, mode: if hybrid { "hybrid" } else { "fts" }, results, note })
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct Status {
    pub enabled: bool,
    pub vault_path: String,
    pub model: String,
    pub ollama_url: String,
    pub notes: i64,
    pub chunks: i64,
    pub chunks_with_vectors: i64,
    pub chunks_without_vectors: i64,
    pub syncing: bool,
    pub last_run: Option<LastRun>,
    pub last_error: Option<String>,
    pub ollama_reachable: bool,
    pub model_available: bool,
}

pub async fn status(state: &AppState) -> AppResult<Status> {
    let settings = db::get_settings(&state.pool).await?;
    let rag = &state.vault_rag;
    let notes_n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vault_files").fetch_one(&state.pool).await?;
    let chunks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vault_chunks").fetch_one(&state.pool).await?;
    let pending: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM vault_chunks WHERE embedding IS NULL").fetch_one(&state.pool).await?;

    #[derive(Deserialize)]
    struct Tags {
        models: Vec<TagModel>,
    }
    #[derive(Deserialize)]
    struct TagModel {
        name: String,
    }
    let model = settings.vault_rag_model.trim().to_string();
    let url = format!("{}/api/tags", settings.vault_rag_ollama_url.trim_end_matches('/'));
    let (reachable, available) = match rag.http.get(&url).timeout(Duration::from_millis(1500)).send().await {
        Ok(r) if r.status().is_success() => match r.json::<Tags>().await {
            Ok(t) => {
                let ok = t.models.iter().any(|m| m.name == model || m.name == format!("{model}:latest"));
                (true, ok)
            }
            Err(_) => (true, false),
        },
        _ => (false, false),
    };
    Ok(Status {
        enabled: settings.vault_rag_enabled,
        vault_path: settings.obsidian_vault_path,
        model,
        ollama_url: settings.vault_rag_ollama_url,
        notes: notes_n,
        chunks,
        chunks_with_vectors: chunks - pending,
        chunks_without_vectors: pending,
        syncing: rag.syncing.load(Ordering::SeqCst),
        last_run: rag.last_run.lock().ok().and_then(|g| g.clone()),
        last_error: rag.last_error.lock().ok().and_then(|g| g.clone()),
        ollama_reachable: reachable,
        model_available: available,
    })
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::AppConfig, models::WorkbenchSettings};
    use tempfile::TempDir;

    #[test]
    fn chunks_by_heading_with_paths() {
        let md = "intro line\n\n# Plan\nstep one\n\n## Risks\nrisk a\n\n## Next\nnext b\n\n# Other\nlast\n";
        let c = chunk_markdown(md);
        let got: Vec<(&str, &str)> = c.iter().map(|c| (c.heading.as_str(), c.text.as_str())).collect();
        assert_eq!(
            got,
            vec![
                ("", "intro line"),
                ("Plan", "step one"),
                ("Plan \u{203a} Risks", "risk a"),
                ("Plan \u{203a} Next", "next b"),
                ("Other", "last"),
            ]
        );
        assert_eq!(embed_text("Note", &c[2].heading, &c[2].text), "Note \u{203a} Plan \u{203a} Risks\nrisk a");
        assert_eq!(embed_text("Note", &c[0].heading, &c[0].text), "Note\nintro line");
    }

    #[test]
    fn fenced_hashes_are_not_headings_and_empty_sections_dropped() {
        let md = "# A\n```\n# not a heading\n```\n# Empty\n# B\ntext\n";
        let c = chunk_markdown(md);
        assert_eq!(c.len(), 2);
        assert!(c[0].text.contains("# not a heading"));
        assert_eq!(c[1].heading, "B");
    }

    #[test]
    fn long_sections_split_with_overlap() {
        let para = |n: usize| format!("para{n} {}", "word ".repeat(120)); // ~600 chars
        let body = (0..8).map(para).collect::<Vec<_>>().join("\n\n");
        let c = chunk_markdown(&format!("# Big\n{body}"));
        assert!(c.len() >= 3, "got {}", c.len());
        for ch in &c {
            assert!(char_len(&ch.text) <= MAX_SECTION_CHARS + OVERLAP_CHARS + 2, "{}", char_len(&ch.text));
            assert_eq!(ch.heading, "Big");
        }
        // Consecutive chunks share overlapping text.
        let tail: String = c[0].text.chars().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect();
        assert!(c[1].text.contains(tail.trim()), "no overlap between chunk 0 and 1");
    }

    #[test]
    fn one_huge_paragraph_is_hard_split() {
        let c = chunk_markdown(&"x ".repeat(3000));
        assert!(c.len() >= 3);
        assert!(c.iter().all(|c| char_len(&c.text) <= MAX_SECTION_CHARS + OVERLAP_CHARS + 2));
    }

    #[test]
    fn tags_from_frontmatter_and_inline() {
        let fm = "title: x\ntags: [Project, ideas/ml]\n";
        let body = "# Heading\nsome #Todo and #ideas/ml text, not a #1 or C# nor\n```\n#codetag\n```\n";
        assert_eq!(extract_tags(fm, body), vec!["ideas/ml", "project", "todo"]);
        assert_eq!(extract_tags("tags: a, b", ""), vec!["a", "b"]);
    }

    #[test]
    fn date_from_frontmatter_or_mtime() {
        assert_eq!(note_date("date: 2026-03-04\n", 0), "2026-03-04");
        assert_eq!(note_date("", 86_400_000), "1970-01-02");
    }

    #[test]
    fn rrf_merge_orders_by_fused_rank() {
        let m = rrf_merge(&[vec![1, 2, 3], vec![3, 2, 9]], 60.0);
        let ids: Vec<i64> = m.iter().map(|x| x.0).collect();
        assert_eq!(ids[..2], [3, 2]); // 3: ranks 3+1, 2: ranks 2+2
        assert_eq!(ids.len(), 4);
        let single = rrf_merge(&[vec![5, 6]], 60.0);
        assert_eq!(single[0].0, 5);
        assert!((single[0].1 - 1.0 / 61.0).abs() < 1e-12);
        // Present in both lists beats top of only one.
        let both = rrf_merge(&[vec![1, 7], vec![9, 7]], 60.0);
        assert_eq!(both[0].0, 7);
    }

    #[test]
    fn fts_query_is_escaped() {
        assert_eq!(fts_terms("What did I decide about the \"Wire-Guard\" VPN?"), vec!["decide", "wire", "guard", "vpn"]);
        assert_eq!(fts_query(&fts_terms("foo bar"), "AND").unwrap(), "\"foo\" AND \"bar\"");
        assert_eq!(fts_terms("the a of"), vec!["the", "a", "of"]);
        assert!(fts_query(&fts_terms("???"), "OR").is_none());
        assert_eq!(fts_terms("NEAR( \"x\" ) OR *"), vec!["near", "x"]);
    }

    #[test]
    fn vector_blob_roundtrip() {
        let v = vec![0.5f32, -1.25, 3.0];
        assert_eq!(decode_vec(&encode_vec(&v)), v);
        let mut n = vec![3.0f32, 4.0];
        normalize(&mut n);
        assert!((dot(&n, &n) - 1.0).abs() < 1e-6);
    }

    async fn app(vault: &Path) -> (TempDir, AppState) {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("t.db");
        let pool = db::init_pool(&db_path).await.unwrap();
        db::save_settings(
            &pool,
            &WorkbenchSettings {
                obsidian_vault_path: vault.to_string_lossy().to_string(),
                // Nothing listens here, so embedding fails fast and search degrades to FTS.
                vault_rag_ollama_url: "http://127.0.0.1:1".into(),
                vault_rag_exclude: vec!["private".into()],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let cfg = AppConfig {
            host: "127.0.0.1".into(),
            port: 14998,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: None,
        };
        (tmp, AppState::new(cfg, pool))
    }

    async fn counts(state: &AppState) -> (i64, i64) {
        let f: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vault_files").fetch_one(&state.pool).await.unwrap();
        let c: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vault_chunks").fetch_one(&state.pool).await.unwrap();
        (f, c)
    }

    #[tokio::test]
    async fn sync_detects_changes_and_search_falls_back_to_fts() {
        let vault = TempDir::new().unwrap();
        let v = vault.path();
        std::fs::create_dir_all(v.join("work")).unwrap();
        std::fs::create_dir_all(v.join("private")).unwrap();
        std::fs::create_dir_all(v.join(".obsidian")).unwrap();
        std::fs::write(v.join("work/alpha.md"), "---\ntags: [infra]\ndate: 2026-02-01\n---\n# Alpha\nWe chose zebracorn for the queue.\n").unwrap();
        std::fs::write(v.join("work/beta.md"), "# Beta\nUnrelated gardening notes.\n").unwrap();
        std::fs::write(v.join("private/secret.md"), "# Secret\nzebracorn hidden\n").unwrap();
        std::fs::write(v.join(".obsidian/cfg.md"), "# Cfg\nzebracorn\n").unwrap();
        std::fs::write(v.join("work/skip.txt"), "zebracorn").unwrap();
        let (_tmp, state) = app(v).await;

        sync_vault(&state, false).await;
        assert_eq!(counts(&state).await, (2, 2));
        let run = state.vault_rag.last_run.lock().unwrap().clone().unwrap();
        assert_eq!((run.files_indexed, run.files_removed), (2, 0));

        // Nothing changed: nothing re-indexed.
        sync_vault(&state, false).await;
        assert_eq!(state.vault_rag.last_run.lock().unwrap().clone().unwrap().files_indexed, 0);

        // Search degrades to keyword-only, honours excludes and filters.
        let r = search(&state, SearchParams { query: "zebracorn".into(), ..Default::default() }).await.unwrap();
        assert_eq!(r.mode, "fts");
        assert_eq!(r.results.len(), 1);
        assert!(r.results[0].path.ends_with("work/alpha.md"));
        assert_eq!(r.results[0].link, crate::mcp::exec::link_note(&r.results[0].path));
        let r = search(&state, SearchParams { query: "zebracorn".into(), tag: Some("#Infra".into()), since: Some("2026-01-01".into()), ..Default::default() }).await.unwrap();
        assert_eq!(r.results.len(), 1);
        let r = search(&state, SearchParams { query: "zebracorn".into(), since: Some("2026-03-01".into()), ..Default::default() }).await.unwrap();
        assert!(r.results.is_empty());
        assert_eq!(r.note.as_deref().map(|n| n.contains("keyword")), Some(true));
        let r = search(&state, SearchParams { query: "zebracorn".into(), folder: Some("elsewhere".into()), ..Default::default() }).await.unwrap();
        assert!(r.results.is_empty());

        // Touch without changing content: mtime moves, hash same, no re-index.
        std::thread::sleep(Duration::from_millis(20));
        let raw = std::fs::read_to_string(v.join("work/beta.md")).unwrap();
        std::fs::write(v.join("work/beta.md"), raw).unwrap();
        sync_vault(&state, false).await;
        assert_eq!(state.vault_rag.last_run.lock().unwrap().clone().unwrap().files_indexed, 0);

        // Real edit and a deletion.
        std::fs::write(v.join("work/beta.md"), "# Beta\nNow about quokkas.\n").unwrap();
        std::fs::remove_file(v.join("work/alpha.md")).unwrap();
        sync_vault(&state, false).await;
        let run = state.vault_rag.last_run.lock().unwrap().clone().unwrap();
        assert_eq!((run.files_indexed, run.files_removed), (1, 1));
        assert_eq!(counts(&state).await, (1, 1));
        let r = search(&state, SearchParams { query: "quokkas".into(), ..Default::default() }).await.unwrap();
        assert_eq!(r.results.len(), 1);
        let r = search(&state, SearchParams { query: "zebracorn".into(), ..Default::default() }).await.unwrap();
        assert!(r.results.is_empty());

        // Forced reindex rebuilds everything.
        sync_vault(&state, true).await;
        assert_eq!(state.vault_rag.last_run.lock().unwrap().clone().unwrap().files_indexed, 1);
    }

    #[tokio::test]
    async fn model_change_clears_vectors() {
        let vault = TempDir::new().unwrap();
        std::fs::write(vault.path().join("a.md"), "# A\nhello world\n").unwrap();
        let (_tmp, state) = app(vault.path()).await;
        sync_vault(&state, false).await;
        sqlx::query("UPDATE vault_chunks SET embedding = x'00000000', model = 'old-model'").execute(&state.pool).await.unwrap();
        sync_vault(&state, false).await;
        let (n, m): (i64, Option<String>) =
            sqlx::query_as("SELECT COUNT(*), MAX(model) FROM vault_chunks WHERE embedding IS NOT NULL").fetch_one(&state.pool).await.unwrap();
        assert_eq!((n, m), (0, None));
    }
}
