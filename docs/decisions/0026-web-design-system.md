# 0026 — Web UI design system: brand tokens, light/dark, mobile sheets

**Status:** Accepted (2026-11-23).

## Context
The first UI was dark-only, with raw Tailwind palette classes (`bg-neutral-900`, `text-sky-400`, …) in every
component. We wanted the brand (the junto wordmark; the "o" is a table with twelve seats), light and dark modes, the
look of shadcn's dashboard apps (inset main card next to a sidebar), and a usable phone layout.

## Decision
- **Tokens, not palettes.** `packages/web/src/index.css` defines shadcn-style CSS variables for light (`:root`) and dark
  (`.dark`), derived from the logo: navy `#1B2A3A`, orange `#E8743B` (`brand`), cream `#F7F3EC` (`sidebar`). Status
  colours are tokens too (`success`, `warning`, `info`, `ai`, `destructive`). Components use only these names.
- **shadcn look, no Radix.** A few primitives in `components/ui/` (Button, Sheet) in plain Tailwind; lucide icons;
  DM Sans bundled via `@fontsource-variable/dm-sans` (no external font requests) for body text.
- **Headings in the logo's typeface.** The logo is set in URW Bookman Demi, but URW Bookman is AGPL-3.0 with an
  exception for PDF/PostScript embedding only, so serving it as a web font would ship an AGPL file. We bundle
  **TeX Gyre Bonum Bold** instead (built from URW Bookman; GUST Font License, LPPL 1.3c), unmodified, in
  `src/assets/fonts/` with its licence. `font-heading`: the room title, dialog titles, sidebar section labels and
  the empty state. Body text, chat and controls stay in DM Sans for readability.
- **Theme:** Light / Dark / System in Settings → Appearance, plus a header toggle. Stored per browser in
  `localStorage["junto.theme"]` (a viewing preference, not account data). `public/theme-init.js` applies it before first
  paint (an external file, so a future CSP can stay `script-src 'self'`). Monaco follows it (`vs` / `vs-dark`);
  code highlighting uses the tokens.
- **Brand:** `components/brand/Logo.tsx` (wordmark and the seats mark, generated from the brand SVG; letters use
  `currentColor`, the table is always `brand`). Favicon `public/favicon.svg` is the seats mark; its seats turn cream
  when the browser chrome is dark.
- **Mobile (< 768 px):** the sidebar and the workspace are sheets opened from the header; picking a room closes the
  menu; inputs are 16 px (no iOS zoom); Reply is always visible on touch screens.

## Consequences
- New UI code must use the tokens (see CLAUDE.md). `e2e/ui.spec.ts` covers the theme setting and the phone layout.
- The file tree's create/rename actions are still right-click menus, which phones can't open; a touch-friendly
  menu is a follow-up.
