# 0037 — `/new` starts clean, `/compress` summarises

**Status:** Accepted (2026-11-26, from Sam)

## Context
`/new` asked the AI for a handoff summary and carried it into the next session (ADR 0020), so there was no way
to give an AI a truly clean start. From the whisper panel, `/new` was sent as plain whisper text, and from the
main composer its notes were public.

## Decision
1. **`/new`** (and `/new-session`) archives the active session and immediately starts one that has "seen"
   everything so far: `last_seen_message_id` is the note announcing it and `last_seen_snapshot_id` the latest
   snapshot. Its first turn gets only messages and file changes after that point, with no handoff summary. It
   refuses while the AI is running at that table. Humans keep the full history; `/sessions` resumes an old session.
2. **`/compress`** is the old `/new`: a handoff run, then a new session with the summary plus the last 20 messages.
3. Both take `{private?: boolean}`. The whisper panel sends `private: true`, and then every note, the handoff
   run and its summary are private to the owner (ADR 0034), so a whisper leaves no trace at the table.
4. The sessions drawer has both buttons.

## Consequences
An AI after `/new` knows nothing of earlier work unless it reads the repo or someone tells it. The archived
session stays resumable if it ran.
