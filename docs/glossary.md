# Glossary

Domain terms used in code, docs and reviews. SPEC.md is the source of truth for behaviour; this file pins names.

**Room**: one junto instance: the room server (the `junto-app` and `junto-workspace` containers), its people, their
AIs and the one shared workspace. Like a Slack workspace. Named by the host (Settings → Server; defaults from the
hostname, `junto-pendoo` → "Pendoo"). Code: `packages/server/src/room.ts`. ADR 0027.

**Table**: a conversation inside the Room with its own repo (`/workspace/<slug>`), like a Slack channel. Has
messages, a change feed, a git panel, setup script and per-person AI sessions. URL `/t/<slug>`. Code: `table`,
`tableId`, DB `tables`. _Avoid_: "room" for a table (that was the pre-0027 name). In AI prompts it's defined once,
since "table" also means a database table.

**Seat**: someone at a table: a person, and next to them their AI. Docs-only for now (the UI says "People").

**Room server**: the two containers that make up a Room.

**Room env**: the values that travel from the host laptop into the room containers (`~/.junto/.env` → compose →
container env → server config): `JUNTO_HOSTNAME`, `JUNTO_HOST_LOGIN`, and optional operator keys. Declared once in
`packages/shared/src/room-env.ts` (ADR 0021). Paths inside the images are not room env.

**group:junto**: the tailnet group whose people can reach the Room (chat and workspace SSH). The host is in it from
`junto up`; each invited teammate is added by hand (ADR 0022). Being on the tailnet alone isn't enough.

**Project docs**: a table repo's own agent instructions (`CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`). Claude Code
can't load them itself (it runs in an empty folder on the laptop), so the helper sends them on the first turn of each
fresh Claude session (ADR 0023).
