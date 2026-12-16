# 0060 — Small card mistakes don't blank the card

**Status:** Proposed (2026-12-16, after Sam reported another broken card)

## Context
- The renderer is all-or-nothing: one unknown property or style value (`variant: "h3"`) drops every component.
- The shortened prompt listed `variant`, `justify` and `align` without their allowed values, so AIs guessed.
- The card showed "[object Object]" as the reason, because the renderer nests its message under `error`.

## Decision
- Before drawing, the app drops properties the catalog rejects, if the component is then valid. It also fills in
  the catalog id and splits a message that creates and fills a surface at once.
- Missing or wrong required properties aren't guessed at. The card says what is wrong.
- The prompt names only the options worth using, with their exact values, and stays under 2,000 characters.

## Consequences
- A card may lose a style the AI asked for, but its text and buttons stay.
- The app fix needs only a deploy and also repairs earlier cards. The prompt change needs `junto update`.
