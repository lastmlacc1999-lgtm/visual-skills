#!/usr/bin/env bash
# Installs the one dev dependency (jsdom) and runs every suite.
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules ] || npm install --silent --no-audit --no-fund
node harness.mjs
node geometry.mjs
node inspector.mjs
