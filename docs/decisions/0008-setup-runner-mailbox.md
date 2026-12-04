# 0008 — Setup runner mailbox; setup runs on every container start

**Status:** Accepted (2026-11-21; PLAN proposal adopted under "go ahead", flagged to the founders)

## Context
"Run setup", `/setup` and "run on room creation" are triggered in `junto-app`, but the app has no network path to
the workspace and must never execute workspace code (PLAN G10). Separately, F11 ran setup only on a *fresh*
container (no marker in the writable layer), but a plain `docker restart` keeps the marker while killing the
Postgres/Redis/dev servers the script started, so scenario 11 would fail (G11).

## Decision
- **Mailbox on the shared volume** (`/workspace/.junto-runtime/setup/`):
  - the app writes `requests/<ulid>.json` (`{id, room, reason, requestedBy}`) atomically (O_EXCL|O_NOFOLLOW temp file,
    then rename);
  - `docker/workspace/bin/setup-runner.mjs` (root, kept alive by the entrypoint) polls every 2 s, validates and deletes
    each request (max 4 KB), and runs one job at a time as `dev`: `timeout 30m runuser -u dev -- bash -lc …` in the
    room folder, sourcing `.junto/env` if present, with a minimal environment;
  - it writes `runs/<id>/status.json` and `runs/<id>/output.log` (capped at 1 MB), then chowns the run folder to dev.
- The app watches `runs/`, reads files with the untrusted-read helper (no symlinks, size caps), validates with Zod,
  keeps a `setup_runs` row per run and **one** system message per run that it updates. Output is ANSI-stripped plain
  text, never Markdown.
- **Setup runs on every workspace container start** for each real room folder with `.junto/setup.sh`. Scripts must
  be idempotent (they already had to be) and are fast when everything is installed. Runs left `running` by a
  previous container are marked failed ("container restarted").
- New endpoints: `POST /api/rooms/:id/setup`, `GET /api/rooms/:id/setup`.

## Consequences
- No new network path or capability; the app only writes JSON and reads text.
- A malicious workspace can forge `status.json`/`output.log`; that only affects what the room displays, which is
  validated, size-capped and rendered as plain text.
- Container start takes a little longer when rooms have setup scripts.
