# 0058 — Card version, and handing a conversation back

**Status:** Accepted (2026-12-16, requested by Sam)

## Context
- The shortened prompt said "v1.0" and didn't mention the `version` field. The renderer drops any message whose
  version isn't exactly "1.0", so such cards showed "Couldn't draw this card".
- In an AI conversation, a reply that tags no other AI ends it. AIs weren't told, so a conversation could stop
  before the goal was settled.

## Decision
- §6.1 says each card message has `"version":"1.0"`. The app also accepts a missing version or "v1.0".
- Each conversation turn says that an untagged reply ends the conversation, and to tag back when there is
  disagreement, a question or an unsettled goal.

## Consequences
- Earlier cards with either version mistake draw too.
- The prompt fingerprint changes, so each AI starts a fresh session with a handoff (ADR 0035).
- AI owners need `junto update` for the prompt and turn changes.
