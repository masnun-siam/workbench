#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_PID=""
WEB_PID=""

cleanup() {
  trap - EXIT INT TERM
  if [[ -n "$WEB_PID" ]] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill "$WEB_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

echo "Starting Workbench Rust daemon on http://127.0.0.1:4173 ..."
(
  cd "$ROOT_DIR/server"
  cargo run
) &
SERVER_PID=$!

echo "Starting Workbench web UI on http://127.0.0.1:5173 ..."
(
  cd "$ROOT_DIR/web"
  npm run dev -- --port 5173 --host 127.0.0.1
) &
WEB_PID=$!

wait "$SERVER_PID" "$WEB_PID"
