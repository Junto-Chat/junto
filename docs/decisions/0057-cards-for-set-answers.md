# 0057 — Ask set-answer questions with cards

**Status:** Accepted (2026-12-16, requested by Sam)

## Context
ADR 0029 added cards, and the shortened prompt describes their format but not when to use them. AIs drifted into
asking yes/no and pick-one questions in prose, which the owner then had to answer by typing.

## Decision
- AIs ask yes/no, choice and approval questions with card buttons. Open-ended questions stay plain text.
- The rule is one line in §6.1. Other lines were tightened so the prompt stays under 2,000 characters.

## Consequences
- The prompt fingerprint changes, so each AI starts a fresh session with a handoff (ADR 0035).
