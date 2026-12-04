# 0015 — Long gaps between turns: truncate in v1

**Status:** Accepted (2026-11-21; PLAN G23 / SPEC §14.7)

## Decision
The §6.2 room update keeps at most the last 40 messages and about 24,000 characters (~6k tokens). When anything is
dropped the section starts with `[N earlier messages not shown]`. A single message over 2,000 characters is cut with
`…(truncated)`. No summariser call in v1.

## Consequences
Cheap and predictable. The AI can always ask, and the chat history is in the UI. Revisit if real use shows long gaps
losing important context.
