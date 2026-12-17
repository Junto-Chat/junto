# 0061 — Card templates, and cards checked before posting

**Status:** Proposed (2026-12-17, Sam chose "both": templates and a check before sending; "keep the check quick, usage minimal")

## Context
- Cards still broke after ADR 0060: AIs write the full A2UI format by hand for every question, and the first check was the
  browser drawing the card, after it was posted.
- Most cards are a question with buttons.

## Decision
- A ```card template `{"id"?, "text", "buttons"}` expands to A2UI in the app. A button is a label or
  `{"label", "name"?, "context"?, "primary"?}`. Defaults fill everything else. Full ```a2ui stays for forms and layouts.
- The card code (template expansion, repair, drawing) moves to `@junto/shared/cards` and `@junto/shared/cards/check`, so the
  chat and the helper use the same code.
- The helper checks the final reply's cards locally before posting. This is free. Only a card that still won't draw costs a model
  call: one resumed turn that names the problem and asks for only the fixed block, which is swapped in. There is no second try.
- The prompt teaches the template first and drops what the repair fills in (catalog id, version), so it stays under 2,000 characters.

## Consequences
- Templates are stored as written, so replies and later context stay short. The app renders them, so a deploy is needed. The
  prompt change and the check need `junto update`.
- Earlier text stretches of a turn (ADR 0046) are posted while the AI works, so they aren't checked. Those cards are still repaired
  and explained by the chat.
- The helper bundles the A2UI core (about 1 MB more).
