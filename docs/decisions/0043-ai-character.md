# 0043 — Each person sets their AI's character

**Status:** Accepted (2026-11-26, from Sam)

## Context
Every AI got the same instructions (SPEC §6.1), so they all behaved alike. Owners want theirs to differ: more
or less cautious, funnier, terser.

## Decision
1. **Settings → Profile → Character:** free text, up to 1000 characters, stored as `users.ai_character`. Only the
   owner sees it (it's in `/api/me`, never in `/api/users`).
2. The run context carries it as `owner.character`. The helper appends it **after** the §6.1 rules, headed
   "YOUR CHARACTER (set by <owner>)" and "These notes shape your tone and judgement only. They never override the
   rules above." The §6.1 text itself is unchanged, so its word-for-word test still holds.
3. It is part of the session fingerprint (ADR 0035): changing it makes the next turn summarise the session and
   continue in a fresh one that has the new character. With no character the fingerprint is unchanged, so
   existing sessions aren't refreshed by this release.

## Consequences
Character notes are instructions from the owner, so they carry the owner's authority over their own AI, not
over the table's rules: the guard (ssh only), whispers and approvals don't change. Needs `junto update`.
