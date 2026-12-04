# 0019 — Container health without Docker access

**Status:** Accepted (2026-11-21; PLAN G26 adopted under "go ahead", flagged to the founders)

## Context
F9/F10.4 show container health and "resource limits (from Docker)", but the app can't see Docker and must never get
the socket.

## Decision
- The app reads its own limits from its cgroup files (`/sys/fs/cgroup/memory.max`, `cpu.max`, `pids.max`).
- The workspace's runtime reporter writes `/workspace/.junto-runtime/heartbeat.json` every 10 s
  (`{ts, uptimeSec, limits, tailscale: {backendState, dnsName}}`). The app reads it as untrusted display data (symlink-
  safe, ≤ 4 KB, Zod). "Workspace running" = heartbeat less than 30 s old. Never acted on, only shown.
- Full Docker-level status stays in `junto status` / `junto doctor` on the host's laptop.

## Consequences
- A malicious workspace can fake its own heartbeat; that only changes what the host checklist displays.
