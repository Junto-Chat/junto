import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs build script without types
import { renderAssets } from '../scripts/embed-assets.mjs';

describe('embedded assets', () => {
  it('src/generated/assets.ts is up to date (run `pnpm --filter @junto/helper embed`)', () => {
    const committed = readFileSync(join(import.meta.dirname, '../src/generated/assets.ts'), 'utf8');
    expect(committed).toBe((renderAssets as () => string)());
  });
});
