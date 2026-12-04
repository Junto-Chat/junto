# 0027 — A Room has Tables (was: a room server has rooms)

**Status:** Accepted (2026-11-23). Renames SPEC's "room" (a conversation with a repo) to "table" throughout.

## Context
"A room server hosts rooms" made "room" mean two things. The brand is a table with twelve seats (the "o" of the logo),
and the empty state already says "Pull up a chair". Slack's model (a workspace with channels) is familiar.

## Decision
- **Room** = the whole junto instance: the room server, its people, their AIs and the shared workspace. It has a name
  (host setting `room_name`; default from the hostname: `junto-pendoo` → "Pendoo"), shown under the wordmark and
  passed to the AI.
- **Table** = a conversation with its own repo inside the Room (what "room" meant before). Everything is renamed:
  UI ("New table", "Table settings", "Tables"), URLs (`/t/<slug>`; `/r/<slug>` still opens), REST (`/api/tables…`),
  WS events (`table.*`), the run context (`table`, plus `roomName`), the setup mailbox and ports files, code
  identifiers and files, and the DB (migration 007 renames `rooms` → `tables`, `room_members` → `table_members`, every
  `room_id` → `table_id`; data unchanged).
- Server-level names keep "room": room server, room env (ADR 0021), room containers.
- §6.1: "You are …, at the table "{TABLE_NAME}" in the room "{ROOM_NAME}". A table is one conversation with its own
  repo." (defines the word once, since "table" also means a database table.)
- Historical records keep their wording: PLAN.md, ADRs 0001–0026, docs/progress.md, migrations 001–006.

## Consequences
- Done before anyone else had data: the only migration is 007, applied on the next deploy.
- A helper from before this change can't read the new run context. Every member runs `junto update` after the
  deploy (the sidebar banner says so, ADR 0025).
