# Workbench

Local-first developer command center built with **Rust (Axum + Tokio + SQLite + portable-pty)** and **React (Vite + TypeScript + Tailwind CSS)**.

## Setup

```bash
make setup
```

One interactive command on macOS, Linux or WSL (native Windows: it points you to WSL).
It installs or checks Python 3.11+, Rust and Node 20+, installs the web dependencies,
builds the web bundle and the release server, creates `~/.workbench` and its auth token,
then walks through the GitHub CLI and its sign-in, the Claude Code CLI, and the optional
pieces: Tailscale (HTTPS/PWA), Ollama with `embeddinggemma` (notes search), dictation and
front-door API keys (saved to `~/.workbench/config.toml`), the other optional CLIs, and the
Android SDK. It finishes by starting the daemon, setting the Obsidian vault, and printing
the URLs. You can run it again at any time: it skips what's already set up.

## Commands (`make`)

```bash
make setup     # One-time interactive setup (see above)
make up        # Start daemon in background (binds 0.0.0.0:4173, prints Local / Wi-Fi / Tailscale URLs)
make down      # Stop daemon cleanly
make restart   # Restart daemon
make status    # Check running status, PID, and URLs
make url       # Print access URLs (with auth token)
make logs      # Tail ~/.workbench/server.log
make build     # Build web/dist and optimized Rust release binary
make dev       # Run hot-reload dev servers (./scripts/dev.sh)
make test      # Run Rust unit tests and frontend build check
```

Local-only bind without bearer auth:

```bash
make up HOST=127.0.0.1
```

## Make from the UI

The **Make** tab lists the targets of Workbench's own Makefile and of every registered
project that has one, and runs them (`make restart`, `make build`, `make test`, …).
Jobs run detached and write to `~/.workbench/make-jobs/<id>/`, so they survive the
daemon: `make restart` from the UI drops the connection for a moment, then the page
reconnects and shows the result. Only targets the Makefile declares can be run.

## Install as an app (PWA)

Workbench ships a web app manifest, icons and a service worker. Chrome/Edge show
**Install Workbench app** in the sidebar; on iPhone use Share → Add to Home Screen.
Service workers (offline shell, Chrome's install prompt) need a secure context:
`http://127.0.0.1` works, a plain-http LAN or Tailscale IP does not. For an
installable app on other devices, serve it over HTTPS, e.g. `tailscale serve --bg 4173`.

## Runtime Files

- SQLite database: `~/.workbench/workbench.db`
- Remote auth token: `~/.workbench/config.toml`
- Daemon PID & logs: `~/.workbench/server.pid`, `~/.workbench/server.log`
- Make job logs: `~/.workbench/make-jobs/` (last 50 kept)
