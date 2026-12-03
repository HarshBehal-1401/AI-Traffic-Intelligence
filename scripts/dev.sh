#!/usr/bin/env bash
# Start controller, vision service and dashboard together. Ctrl+C stops all three.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/.env" ] || { cp "$ROOT/.env.example" "$ROOT/.env"; echo "Created .env from .env.example (demo mode, no passwords)."; }
pids=()
cleanup() { echo; echo "Stopping…"; for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

(cd "$ROOT/backend/node" && { [ -d node_modules ] || npm install; } && npm start) & pids+=($!)
(cd "$ROOT/backend/python" && { [ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; }; } && .venv/bin/python main.py) & pids+=($!)
(cd "$ROOT/traffic-system" && { [ -d node_modules ] || npm install; } && npm run dev) & pids+=($!)
wait
