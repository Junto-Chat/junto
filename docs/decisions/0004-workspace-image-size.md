# 0004 — Workspace image size

**Status:** Pending measurement (M1, PLAN step 1.5)

## Context
SPEC §3.1 A2 targets a lean workspace image ("a few hundred MB"): Debian bookworm-slim + Node 22 (the
`node:22-bookworm-slim` base), Python 3.11 + uv, git, build-essential, tmux, ripgrep, curl, sudo, procps,
iproute2, tailscale. `build-essential` is the largest item; we keep it because many Python and Node packages
compile native code.

## Measurement
`docker image ls 'junto/*'` after `docker compose -f docker/compose.yaml build`:

| Image | Arch | Size | Date |
|---|---|---|---|
| junto/workspace:dev | | | |
| junto/app:dev | | | |

## Decision
_To fill in: accept, or trim (and what)._
