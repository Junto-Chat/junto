#!/usr/bin/env bash
# Junto workspace setup for this repo (SPEC F11). Idempotent: safe to rerun on every container start.
# The workspace image already ships Node 22 (with corepack), python3, build-essential, git, tmux and uv,
# which is everything the pnpm install needs (better-sqlite3 falls back to a native build).
set -euo pipefail
cd "$(dirname "$0")/.."

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export CI=true # non-interactive pnpm

# pnpm at the version pinned in package.json ("packageManager"); corepack caches it under /home/dev.
corepack enable >/dev/null 2>&1 || sudo corepack enable
pnpm --version

# Project dependencies. The pnpm store lives under /home/dev, so reruns are fast.
pnpm install --frozen-lockfile

# Headless Chromium for Playwright (layout checks and e2e). System libraries are lost on a container rebuild,
# so reinstall them every run (apt skips what's there); the browser itself is cached under /home/dev.
sudo -E env "PATH=$PATH" pnpm exec playwright install-deps chromium >/dev/null
pnpm exec playwright install chromium

# No backing services: the server uses SQLite (files under .dev/ in dev), so nothing to start here.
# `pnpm dev` is not started: packages/server/src/dev/main.dev.ts refuses to run inside a container.
echo "junto setup: done"
