# 0001 — Monorepo tooling

**Status:** Accepted (2026-11-20)

## Context
M0 sets up tooling once so later milestones only add code (PLAN M0). Several choices affect every package.

## Decision
- **pnpm workspaces** (pnpm 10, pinned via `packageManager`), Node ≥ 22.12.
- **`@junto/shared` is source-only**: `exports` points at `src/index.ts`, no build step. Vite, Vitest and tsx
  compile it on the fly; tsup bundles it into the server (`noExternal: [/^@junto\//]`); bun bundles it into the
  helper binary (M7). No "forgot to rebuild shared" bugs.
- **Server build: tsup**, entry `src/main.ts` only, so `src/dev/` can never reach `dist/`.
- **Vitest 5 projects**: one root `vitest.config.ts` lists `packages/*`; each package has its own project config.
- **Web: React 19 + Vite 8 + Tailwind v4** (`@tailwindcss/vite`).
- **TypeScript 6.0**, not 7.0: `typescript-eslint` 8.x supports `<6.1`. TS 6 defaults `types` to `[]`, so every
  package lists the ambient types it needs (`node`, `vite/client`).
- **ESLint 10 flat config** with `typescript-eslint` type-checked rules, `no-floating-promises`, `no-misused-promises`,
  `consistent-type-imports`, react-hooks for web, `eslint-config-prettier`. A `no-restricted-imports` rule forbids
  importing `src/dev/` from the rest of the server (PLAN step 1.2d, layer 1).
- **Zod 4** across the repo (`fastify-type-provider-zod` 7 supports `zod >= 4.1.5`).
- **Unknown fields are stripped**, not rejected, in every protocol schema (Zod's default `z.object`). Tested in
  `packages/shared/test`.
- Prettier: single quotes, print width 100. Markdown is not auto-formatted.

## Consequences
- Imports between packages need no build order; production artifacts bundle shared code.
- Bumping to TypeScript 7 waits for typescript-eslint support.
- Stripping unknown fields means older clients tolerate newer servers; it never passes unvalidated data through.
