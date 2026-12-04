# 0014 — Run context endpoint, replyMessageId, and last_seen rules

**Status:** Accepted (2026-11-21; PLAN G20 adopted under "go ahead", flagged to the founders)

## Context
To build the §6.2 prompt the helper needs messages *after* an ID (REST only had `before`), the room, owner and
session details, and the changes since the session's last snapshot. Streaming needs the reply message's ID, and the
owner's Stop button needs an endpoint. The spec also didn't say what a brand-new session's first turn sees.

## Decision
- `GET /api/runs/:runId/context` (owner only): run (id, mode, trigger, reply), room (name, slug, repoPath), owner
  (display name, AI name, git email, slug for tmux), sshAlias, session (id, claudeSessionId, lastSeenMessageId),
  previousHandoff (M8), trigger (body, reply-to), messages, changes (`/changes` since `last_seen_snapshot_id`),
  projectDocs (the repo's CLAUDE.md / AGENTS.md, ADR 0023).
- `messages`: room messages with `id > lastSeenMessageId`, oldest first, excluding `ai_activity`, `change_feed`, the
  trigger and this run's reply. A new session (no `lastSeenMessageId`) gets the **last 20** messages.
- `ai.run.requested` carries `replyMessageId` and `mode: 'turn'` (`'handoff'` in M8); `ai.run.activity` carries
  `activityId`. `POST /api/runs/:runId/cancel` (owner only).
- After a completed run: snapshot now, then `last_seen_message_id = replyMessageId` (messages posted during the run
  have larger IDs and are seen next turn) and `last_seen_snapshot_id = newest snapshot`.
- `GET /api/server-info` for `junto join`: app URL, workspace host, SSH alias, tailnet, version.

## Consequences
- The helper never reads the DB or the snapshot repo; everything comes through one owner-only endpoint.
