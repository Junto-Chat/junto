# 0035 — Fresh AI sessions when the instructions change

**Status:** Accepted (2026-11-26, requested by Sam)

## Context
Claude Code records a session's appended system prompt (§6.1) when the session starts and keeps it on resume.
So after a junto update adds or changes AI instructions (cards, conversations, whispers), every existing
session keeps the old ones until someone runs `/new` at each table, for their own AI.

## Decision
- The helper fingerprints the instruction template (`PROMPT_HASH`, sha256 of `SYSTEM_PROMPT_TEMPLATE`) and
  reports it with `session.updated`; the server stores it per session (`ai_sessions.prompt_hash`) and returns it in
  the run context (`session.promptHash`).
- On a turn that would resume a Claude session whose fingerprint differs, or has none (started before this),
  the helper first asks that session for a handoff summary (the `/new` request), then runs the turn in a fresh
  session that starts with "[Handoff from your previous session: your instructions were updated …]" and the
  summary. Shown as one activity entry; the server posts "🔄 <AI> started a fresh session: its instructions were
  updated" in the chat.
- A server that doesn't send the field (older version) never triggers a refresh (absent ≠ null).
- `/new` handoffs and retries ("session not found") behave as before.

## Consequences
- After `junto update`, each AI refreshes on its next turn at each table, on its own: no `/new` needed.
- The refresh costs one extra summarising call per table, once per instructions change.
- The replaced Claude session isn't listed in `/sessions` (only `/new` archives sessions there).
