# 0041: Table icons

**Status:** accepted (2026-11-26)

## Context
Every table showed the same seats mark in the sidebar and header, so tables for different
projects (e.g. Pendoo) were hard to tell apart at a glance.

## Decision
- Anyone at a table can set its icon in Table settings → General → Icon, or remove it.
- The browser decodes the chosen image (PNG, JPEG, SVG, ICO, …), fits it in a 64 × 64 square
  and sends it as a PNG data URL. It's stored in `tables.icon` (migration 016); null = the
  default seats mark.
- The server only accepts `data:image/(png|jpeg|webp);base64,…` up to 60 000 characters. No SVG
  and no remote URLs, so the stored value is inert and never makes the browser fetch anything.
- It's shown only via `<img>` (`packages/web/src/components/tables/TableIcon.tsx`).

## Consequences
- No new upload endpoint or files on disk; the icon travels with the table list (a few KB per
  table).
- Others see a changed icon the next time their table list reloads, like a rename.
