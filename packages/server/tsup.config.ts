import { defineConfig } from 'tsup';

// Only the production entry is built. src/dev/ is never imported from it, so the dev
// fake identity can't end up in dist/ (CLAUDE.md, PLAN step 1.2d).
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: true,
  noExternal: [/^@junto\//],
});
