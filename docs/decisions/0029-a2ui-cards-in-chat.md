# 0029 — A2UI cards in AI replies

**Status:** Accepted (2026-11-24, requested by Sam; beyond the v1 scope on purpose)

## Context
AIs answer in Markdown. For choices, short forms and compact summaries, an interactive card is clearer, and
pressing a button is quicker than typing a reply. A2UI (a2ui.org, Apache-2.0) is an open protocol for exactly
this: the AI describes UI as declarative JSON, and a renderer draws it from a fixed catalog of components.

## Decision
- An AI reply may contain a fenced block with the language `a2ui` (``` or ~~~) holding a JSON array of A2UI v1.0
  messages. The web app renders it with `@a2ui/react` and the **basic catalog** from `@a2ui/web_core`
  (both pinned, 0.16.1), lazy-loaded so chats without cards don't download it. Only `ai` messages render
  cards; anywhere else the block stays code. A half-written block while streaming shows "Drawing card…"; an
  invalid one shows a short error instead of breaking the message.
- **Safety:** A2UI is data, not code. Only catalog components have implementations, so anything else draws
  nothing (checked in the browser: an unknown `Script` component renders no element and runs nothing).
- **Presses** are posted as a reply to the card, tagging the **presser's own AI**, which takes the thread from
  there (pressing is choosing to continue; everyone may run their own AI, F4). The card's AI sees the press as
  context on its next turn.
- **Replacing a card:** a newer card from the same AI with the same `surfaceId` replaces the older one, which
  collapses to "Replaced by a newer card" (no buttons). The AIs are told to reuse the id when revising a card.
- **Buttons** all share one size; A2UI's link-like `borderless` variant is drawn as a quiet filled button.
- The AIs learn the format from a short CARDS section in §6.1; a test checks its example draws without errors.
- Cards use junto's design tokens (A2UI's `--a2ui-*` tokens and tonal palettes mapped in `index.css`).

## Consequences
- A2UI is pre-1.0 and moves fast: upgrades need the example test and a browser check.
- `@a2ui/react` declares zod 3 as a peer while the web app uses zod 4 (pnpm warns; it works). The basic catalog is
  typed for web components and `A2uiSurface` for React ones; it renders correctly, bridged with a cast.
- Images/video/audio in cards load from URLs the AI chose, like Markdown images already do.
