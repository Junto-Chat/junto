# 0021 — One contract for the room env

**Status:** Accepted (2026-11-23).

## Context
The values the host laptop passes to the room containers took four hops, and each one spelled the names on its own:
`junto up` wrote `~/.junto/.env` (`hostEnv()`), `docker/compose.yaml` interpolated some of them, the app container's
env carried them and `packages/server/src/config.ts` read them. Each hop passed its own tests, but no test ran the
whole chain, and the hops had drifted apart:
- `JUNTO_HOST_LOGIN` stopped at `.env` (compose never passed it), so nobody was host, despite ADR 0018.
- `JUNTO_GITHUB_CLIENT_ID` had no path at all, and `JUNTO_WATCH_POLL` (ADR 0003's fallback) had none either.
- `JUNTO_VERSION` was written but never read.
- `junto up` → update rewrote `.env` (without mode 0600), dropping hand-set `JUNTO_WS_MEM`/`JUNTO_WS_CPUS`.
- Optional server settings defaulted silently, so none of this showed up anywhere.

## Decision
- `packages/shared/src/room-env.ts` declares every **room env** key once: its name, whether `junto up` owns it or
  the operator sets it by hand, whether it's required, and which container variables and compose settings use it.
  Image-internal paths (`JUNTO_DATA_DIR`, `JUNTO_ASKPASS`, …) are not room env and keep their defaults in `config.ts`.
- `docker/compose.yaml` stays hand-written (it's the reviewed file). `docker/test/room-env.test.ts` checks it
  against the contract both ways (every key used where declared, no undeclared `${VAR}`), and runs the chain
  in-process: `renderRoomEnv` → compose interpolation → `loadConfig`.
- `junto up` has one `.env` writer (`renderRoomEnv`): it rewrites the keys it owns and keeps every other line, mode 0600.
- The production server refuses to start when a required key is missing or empty (`missingRoomEnv`); this amends
  ADR 0018. A missing GitHub client ID only logs a warning (GitHub is optional). Compose passes unset optional keys
  as empty strings, so `config.ts` treats empty as unset.

## Consequences
- Adding a room env key means one entry in `room-env.ts` plus the compose line; the test names whatever is missing.
- A hand-run `docker compose up` must set `JUNTO_HOST_LOGIN` too (CLAUDE.md, docs/setup.md).
