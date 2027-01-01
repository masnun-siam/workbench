<div align="center">

<img src="web/public/icons/icon.svg" alt="Workbench logo" width="84" height="84" />

# Workbench

**Your local-first developer command center.**  
Orchestrate AI coding agents, live terminals, GitHub PRs, Obsidian Vault RAG, Quick Notes, Slack, and Make targets — from one fast Rust daemon, web PWA, and native Android companion.

<p>
  <img src="https://img.shields.io/badge/Rust-Axum%20%2B%20Tokio%20%2B%20SQLite-orange?style=flat-square&logo=rust" alt="Rust" />
  <img src="https://img.shields.io/badge/Web-React%2019%20%2B%20Vite%20%2B%20Tailwind%20v4-38bdf8?style=flat-square&logo=react" alt="React 19" />
  <img src="https://img.shields.io/badge/Android-Kotlin%20%2B%20Jetpack%20Compose-3ddc84?style=flat-square&logo=android" alt="Android" />
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP%20(%2Fmcp)-6366f1?style=flat-square" alt="MCP" />
  <img src="https://img.shields.io/badge/PWA-Installable%20%2B%20Tailscale%20HTTPS-10b981?style=flat-square" alt="PWA" />
</p>

<p>
  <a href="#-tour">Tour</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-capabilities">Capabilities</a> •
  <a href="#-mobile-pwa--native-android">Mobile &amp; Android</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-mcp-server">MCP Server</a>
</p>

<br />

<img src="docs/screenshots/command-center.png" alt="Workbench Home" width="100%" />

</div>

---

## Why Workbench?

Modern agentic engineering scatters your attention across terminal panes, PR queues, Slack threads, Obsidian ADRs, task boards, and sticky notes. **Workbench** pulls the entire loop into a single, local-first daemon you own:

- **Single fast binary** — Rust (`axum`, `tokio`, `sqlx` + SQLite, `portable-pty`, `rmcp`) serving a React 19 + Tailwind CSS v4 frontend with zero cloud dependency.
- **Human-in-the-loop by design** — AI agents read freely and run local tasks, while outward actions (merges, Slack sends, deploys, coordinator mutations) require a **server-enforced confirmation card** that agents can never self-approve.
- **Reachable everywhere** — Works on `localhost`, Wi-Fi LAN, and over automatic `tailscale serve` HTTPS as an installable PWA or paired with the native Android app via QR code.

---

## 📸 Tour

### Front-Door AI (floating `⌘K` chat bubble & Ask Page)

Ask anything about your repos, PRs, notes, or tasks from anywhere in the app. **Hermes Agent** runs by default across a zero-spend pool of free tool-calling models (OpenRouter `:free`, Google AI Studio, NVIDIA NIM, Groq, Cerebras) with automatic cross-provider failover, while **Claude** (`Auto | Haiku | Sonnet | Opus`) is one toggle away. Both engines get every Workbench MCP tool on every turn, and outward mutations surface interactive **Approve / Deny** cards with risk scoring.

<img src="docs/screenshots/frontdoor-ask.png" alt="Front-Door AI with Hermes, Vault RAG citation, and server-enforced Approve/Deny confirmation card" width="100%" />

---

### Agent Runs & Live Terminals

Launch and monitor headless or interactive PTY sessions (`Claude Code`, `Antigravity`, `opencode`, `Qwen Code`, and custom skills) with real-time SSE transcripts, clickable file references, health/idle detection, and a collapsible bottom **MiniDock** powered by `portable-pty` + `xterm.js`. Drop straight into a terminal or resume any session with one click.

<img src="docs/screenshots/runs.png" alt="Runs and live transcript view" width="100%" />

---

### Quick Notes & Obsidian Vault RAG

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Quick Notes</strong><br />
      Instant Markdown &amp; voice capture with FTS5 search, color tags, offline queue, PWA Share Target, and one-click promotion to a <strong>Task</strong>, <strong>Obsidian note</strong>, or <strong>Ask AI</strong> prompt.
      <br /><br />
      <img src="docs/screenshots/quick-notes.png" alt="Quick Notes split Markdown editor" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>Obsidian Vault + Hybrid RAG</strong><br />
      Browse vault &amp; meeting notes, attach inline review comments to dispatch straight to an agent, and search semantically with local <strong>Ollama (<code>embeddinggemma</code>) + SQLite FTS5 BM25</strong> fused via Reciprocal Rank Fusion.
      <br /><br />
      <img src="docs/screenshots/notes-vault.png" alt="Obsidian Vault viewer with inline review comments" width="100%" />
    </td>
  </tr>
</table>

---

### Detached Make Runner

Lists every declared target in Workbench's own `Makefile` and every registered project's `Makefile`. Jobs run detached and stream logs to `~/.workbench/make-jobs/`, so even `make restart` or `make rebuild` from the UI survives the daemon restarting and reconnects automatically. When the daemon runs with an auth token, job output never shows it: every occurrence (raw or URL-encoded) is replaced by `••••••` plus its last 4 characters, and finished job logs are rewritten without it.

<img src="docs/screenshots/make-runner.png" alt="Detached Make runner" width="100%" />

---

## 🏗 Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Web["Web / PWA<br/>(React 19 · Tailwind v4 · xterm.js)"]
        Android["Android Companion<br/>(Kotlin · Jetpack Compose)"]
        ExtMCP["External MCP Clients<br/>(Claude Code, etc.)"]
    end

    subgraph Daemon["Workbench Daemon (Rust · Axum · :4173)"]
        API["REST + SSE + WebSocket<br/>(Bearer Auth)"]
        MCP["Streamable HTTP /mcp<br/>(rmcp · 32+ tools · Confirmation Gate)"]
        PTY["portable-pty Manager<br/>(Interactive Terminals & Runs)"]
        Hub["Background Loops<br/>(Attention Hub · Schedules · Vault Watcher)"]
        DB[("SQLite + FTS5 +<br/>In-Memory Vector Cache")]
    end

    subgraph Engines["Local & Cloud Integrations"]
        Hermes["Hermes api_server<br/>(Free-Model Failover Pool)"]
        Claude["Claude Code / Codex CLIs"]
        Ollama["Ollama (embeddinggemma)"]
        Tools["GitHub · Slack · Obsidian · tsk · VibeXP"]
    end

    Web -->|LAN / Tailscale HTTPS| API
    Android -->|QR Pair + RouteProber| API
    ExtMCP -->|HTTP + Bearer| MCP

    API --> DB
    API --> PTY
    MCP --> DB
    Hub --> DB

    API --> Hermes
    Hermes -->|X-Workbench-Client: frontdoor:hermes| MCP
    PTY --> Claude
    Hub --> Ollama
    API --> Tools
```

---

## ✨ Capabilities

| Area | What's Built In |
| :--- | :--- |
| **Home** (Command Center) | Live **Today · Pulse** strip (waiting runs, PRs, dirty local repos, blocked tasks), quick agent prompt bar with voice dictation, waiting-run callouts, pinned actions, and **Scheduled Routines** (cron-driven skills & morning briefs). |
| **Front-Door AI** | Floating `⌘K` chat bubble + full-width **Ask** page (`History` + `Activity` audit log). Dual-engine (**Hermes** free-model router + **Claude** escape hatch), automatic page context, and clickable in-app deep links. |
| **MCP Server (`/mcp`)** | 32+ task-level tools across `read`, `local`, and `outward` tiers, complete SQLite audit log (`mcp_calls`), and single-use confirmation tokens enforced server-side. |
| **Runs & Coordinator** | Multi-engine runs, live transcripts, `Coordinator-Plus` multi-pane monitor with proxy-owner Q&A, run-health detection (`jev`), idle nudges, and auto-end cleanup. |
| **Projects & PR Review** | Auto-scanned local git repos (branch + dirty delta), GitHub issues & readiness scoring, PR review queue with Shiki syntax-highlighted diffs, CI status, inline review popovers, and merge dialog. |
| **Vault RAG & Notes** | Incremental `notify`-watched Markdown chunking, local Ollama vector embeddings + FTS5 BM25 hybrid search (RRF), privacy-gated per engine, plus inline note review comments. |
| **Voice Dictation** | Real-time streaming (**Deepgram**) and batch (**OpenAI-compatible / local Whisper**) 16 kHz PCM dictation across web and Android, plus an on-device **Local** provider (pick TinyASR for live English text from a 35 MB download, or NVIDIA Parakeet TDT 0.6B v3, int8 ONNX via `transcribe-rs`, for batch; download the model once in Settings → Voice dictation, loaded when you start recording and unloaded per your idle timeout; cargo feature `local-stt`, on by default). |
| **Needs Attention Hub** | Unified SSE alert stream: 5s fast tick for waiting/failed/stalled runs + 90s slow tick for failing CI PRs, review requests, and blocked `tsk` tasks, with snooze/dismiss and OS notifications. |
| **Team & Workflow Ops** | **Flows** launcher, **Skills Catalog**, **Slack** channel browser/search/Block Kit preview/scheduled sends, **`tsk`** task board, and **VibeXP** shared knowledge integration. |

---

## 📱 Mobile PWA & Native Android

### Installable PWA (iOS, Android, Desktop)
Workbench ships a Web App Manifest, Service Worker, app shortcuts (`Quick Note`, `Make`, `Runs`), and a **Share Target** so you can share links or text straight into Quick Notes.

- Click **Install Workbench app** in the sidebar on Chrome/Edge, or **Share → Add to Home Screen** on iOS.
- When Tailscale is installed, `make up` automatically configures `tailscale serve --bg --https=443` so mobile browsers get a trusted HTTPS origin for PWA installation and push alerts.

### Terminal UI (`tui/`)
`wb` is a terminal UI for slow or unreliable networks: run it on the Workbench machine over `mosh`. It covers the inbox and approvals, runs and live terminals, PR review, quick notes, tasks and Ask, on a phone-sized screen too.

```bash
make tui-install                          # on the Workbench machine
mosh <tailscale-name> -- .local/bin/wb    # from anywhere
```

Keys and setup: [`docs/tui.md`](docs/tui.md).

### Mac App (`mac/`)
A small native window (Swift + WKWebView) around the local daemon. Needs the Xcode command line tools.

```bash
make mac-install   # Build, install to /Applications and open
```

- **Microphone:** macOS asks once, then dictation starts without a prompt.
- **No setup:** it reads the auth token from `~/.workbench/config.toml` and runs `make up` if the daemon is down when you open it.
- **Native behaviour:** alerts go to Notification Center, outside links open in your browser, and **Workbench → Open at Login** starts it with your Mac.
- **Mac shortcuts:** `⌘,` Settings, `⌘1`–`⌘9` sections, `⌘N` quick note, `⌘F` find in page, `⌘[` / `⌘]` back and forward, `⌘?` all shortcuts. Every one is in the menu bar.

The app shows the UI the daemon serves, so `make rebuild` updates it. Run `make mac-install` again only after changing `mac/`, moving this repo or changing `PORT`.

### Native Android Companion (`android/`)
A full **Kotlin + Jetpack Compose (Material 3)** companion app lives in [`android/`](android/):

- **One-scan QR pairing** — Pure-Android `zxing` scanner (no Play Services required) pairs with the **Connect Android** modal in the web sidebar.
- **Smart route probing** — `RouteProber` automatically picks the fastest reachable route (Wi-Fi LAN vs. Tailscale HTTPS).
- **Native mobile ergonomics** — Built-in terminal emulator, foreground `AttentionNotificationService` for urgent agent prompts, home-screen status widget (`WorkbenchWidgetProvider`), and a Quick Settings **Voice Note Tile** (`VoiceNoteTileService`) for instant dictation from anywhere on your phone.

```bash
make android-build            # Build debug APK
make android-install          # Build and install via adb
make android-install-release  # Build minified release APK and install via adb
```

---

## 🚀 Quick Start

### One-Command Interactive Setup

```bash
make setup
```

Works on **macOS, Linux, and WSL** (idempotent — re-run any time and it skips what's already configured). It checks/installs Python 3.11+, Rust, and Node 20+, builds the web bundle and optimized Rust release binary, initializes `~/.workbench` and its auth token, and walks through optional integrations: GitHub CLI, Claude Code CLI, Qwen Code CLI, Tailscale HTTPS, Ollama (`embeddinggemma` for Vault RAG), dictation & Hermes free-tier API keys, and the Android SDK.

### Common Commands

| Command | Description |
| :--- | :--- |
| `make setup` | One-time interactive setup (toolchains, build, CLIs, keys, start daemon) |
| `make up` | Start daemon in background (`0.0.0.0:4173`), enable Tailscale HTTPS, print URLs |
| `make down` | Stop daemon cleanly and remove Workbench's Tailscale Serve mapping |
| `make restart` | Restart the background daemon |
| `make status` | Show running status, PID, log path, and access URLs |
| `make url` | Print Local, Wi-Fi LAN, Tailscale, and HTTPS/PWA URLs (with auth token) |
| `make logs` | Tail `~/.workbench/server.log` |
| `make build` | Build `web/dist` and optimized Rust release binary |
| `make rebuild` | Build release artifacts and restart the daemon |
| `make mac-install` | Build the Mac app, install it to `/Applications` and open it |
| `make tui-install` | Build `wb`, the terminal UI, and install it to `~/.local/bin/wb` |
| `make dev` | Run hot-reload dev servers (`./scripts/dev.sh`) |
| `make test` | Run Rust tests (server and tui), the web build, Vitest, the Playwright smoke suite (dark theme, every tab, 390/768/1440) and the style lint (`web/scripts/check-styles.mjs`) |
| `make test-full` | Same as `make test`, with the full Playwright matrix (dark and light) |

Web tests live next to the code (`web/src/**/*.test.ts(x)`, Vitest + Testing Library) and in `web/e2e/` (Playwright + axe against `vite preview` of the build on port 4174, every `/api/**` request mocked). See [`web/e2e/README.md`](web/e2e/README.md) for how to add a spec.

For a local-only bind without bearer authentication:

```bash
make up HOST=127.0.0.1
```

---

## 🔌 MCP Server

Workbench exposes a **Streamable HTTP MCP server** at `/mcp` (same port & bearer token) so external Claude Code sessions or MCP clients can query projects, PRs, runs, notes, and tasks through the same audited pipeline:

```bash
claude mcp add --scope user --transport http workbench \
  http://127.0.0.1:4173/mcp \
  --header "Authorization: Bearer <your-token-from-config.toml>"
```

All tool calls are recorded in `mcp_calls` and inspectable under **Ask → Activity**.

---

## 📁 Project Structure & Runtime Files

```text
workbench/
├── server/          # Rust daemon (Axum, Tokio, SQLx/SQLite, portable-pty, rmcp)
│   ├── migrations/  # 18 SQLite migrations (runs, MCP, FTS5 notes, schedules, Vault RAG)
│   └── src/         # Routes, services, MCP catalog/pipeline/coverage tests
├── web/             # React 19 + Vite + TypeScript + Tailwind CSS v4 + PWA
│   └── src/         # 14 pages, components, xterm.js dock, dictation & offline queue
├── android/         # Native Kotlin + Jetpack Compose companion app
├── mac/             # Native Mac app (Swift + WKWebView)
├── tui/             # `wb`, the terminal UI for use over mosh (Rust + ratatui)
├── scripts/         # Interactive setup.sh & hot-reload dev.sh
├── docs/            # Design specs & screenshots
│   ├── hermes-frontdoor.md
│   ├── mcp-frontdoor.md
│   ├── tui.md
│   └── vault-rag.md
└── Makefile         # Daemon lifecycle, build, test, Tailscale HTTPS, Android APK
```

### Runtime State (`~/.workbench/`)
- **Database:** `~/.workbench/workbench.db` (SQLite + FTS5 + Vault RAG embeddings)
- **Config & Secrets (`0600`):** `~/.workbench/config.toml` (auth token, dictation & front-door API keys)
- **Isolated Hermes Home:** `~/.workbench/hermes/` (config, `.env`, persistent memory)
- **Daemon & Logs:** `~/.workbench/server.pid`, `~/.workbench/server.log`
- **Make Job Logs:** `~/.workbench/make-jobs/` (last 50 kept)
