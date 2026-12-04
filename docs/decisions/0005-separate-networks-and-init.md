# 0005 — Separate Docker networks and `init` for the two containers

**Status:** Accepted (2026-11-20)

## Context
SPEC F1 says the containers share no Docker network, but its compose snippet had no `networks:` key. Compose then
attaches every service of a project to one shared default network, where they reach each other by service name.
That breaks the core rule of the split (PLAN G1). Separately, AIs start many processes in the workspace, and a shell
entrypoint as PID 1 doesn't reap orphaned zombies.

## Decision
- Each service gets its own bridge network: `app` → `app_net`, `workspace` → `ws_net`.
- Both services set `init: true` (Docker's tiny init as PID 1, which reaps zombies and forwards signals).
- Volumes get fixed names (`junto-data`, `junto-workspace`, `junto-devhome`) so `junto up` can find them later.
- A CI test (`docker/test/compose-rules.test.ts`) parses `docker/compose.yaml` and fails on: a shared network,
  `network_mode`/`pid`/`ipc` sharing, `privileged`, devices, the Docker socket, bind mounts, `junto-data` on the
  workspace, forbidden capabilities, or missing app hardening.
- Also folded in (small edits, PLAN G2–G5): `tailscale serve --bg 3000` syntax; the app's tailscaled socket at
  `/tmp/tailscaled.sock` with `HOME=/tmp` (read-only root FS); uid 1000 renamed from `node` to `junto` (app) or
  replaced by `dev` (workspace); `/data`, `/workspace` and `/home/dev` pre-created in the images and owned by 1000 so
  empty volumes start with the right owner; MagicDNS and HTTPS Certificates join the one-time admin-console step.

## Consequences
- The containers can't reach each other over Docker networking; the tailnet policy blocks the tailnet path.
- The compose rules are enforced by a test, so a later edit (or a dev override) can't quietly break them.
