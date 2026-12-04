# 0020 — Session handoff as a run mode; resuming saved sessions

**Status:** Accepted (2026-11-21; PLAN G28 adopted under "go ahead", flagged to the founders)

## Context
SPEC §6.3 has `/new-session` (with a handoff summary) and saved sessions that can be resumed, but no protocol.

## Decision
- `POST /api/rooms/:id/sessions/new` (owner only) queues a run with `mode: 'handoff'` in the **same per-owner queue**,
  so it never overlaps a normal turn. No active session with a Claude session yet → "No session to hand off."
- The helper resumes the current session with the fixed prompt in `packages/helper/src/prompts/handoff.ts` (same
  flags, same guard) and returns the summary as `ai.run.completed.text`.
- On completion the server archives the old session (`handoff_summary`, `ended_at`), creates a new active one (no
  Claude session yet) and posts "Sam started a new session for Sam's Claude" with the summary (collapsible).
  The next tag starts a fresh Claude session whose first turn gets the handoff and the last 20 messages.
- `GET /api/rooms/:id/sessions` lists the owner's own sessions; `POST /api/rooms/:id/sessions/:sid/resume` archives the
  current active one (no handoff) and re-activates the chosen one. Resuming works on the laptop where the session
  lives; elsewhere the helper's "session not found → start fresh" fallback applies.

## Consequences
- A handoff costs one short turn. The summary is the only thing carried into the new session.
