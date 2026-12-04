# 0018 — Host identity via `JUNTO_HOST_LOGIN`

**Status:** Accepted (2026-11-20). Implemented in the server in M2; `junto up` sets it in M7. Amended by ADR 0021.

## Context
Several features are "host only" (server settings, container health, the tailnet invite link), but nothing said
how the server knows who the host is (PLAN G7). The app can't see Docker or the host laptop.

## Decision
- `junto up` reads the host's tailnet login from the host laptop's `tailscale status --json` and passes it to the app
  container as `JUNTO_HOST_LOGIN` (compose environment).
- The server compares it with each request's `Tailscale-User-Login`. `GET /api/me` returns `isHost`.
- In dev it's set in `packages/server/.env.dev` (default `john@example.com`).
- ~~If it's unset, nobody is host; host-only features are unavailable rather than open to everyone.~~
  Amended (ADR 0021): the production server refuses to start without it. `isHost` still compares strictly, so a
  wrong value never opens host-only features to everyone.

## Consequences
- Changing the host means changing one env var and recreating the app container.
