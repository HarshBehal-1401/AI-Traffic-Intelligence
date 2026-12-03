#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
echo "== Node controller =="; (cd "$ROOT/backend/node" && npm test)
echo "== Python vision ==";   (cd "$ROOT/backend/python" && python3 -m unittest discover -s tests)
