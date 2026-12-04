import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildId } from '../src/routes/build';
import { as, JOHN, makeApp } from './helpers';

// ADR 0044: open tabs compare the server's build id after reconnecting, and offer a reload.
let app: FastifyInstance;
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => app.close());

describe('build id', () => {
  it('is "dev" without a web build, and changes with index.html', async () => {
    const r = await app.inject(as(JOHN)('GET', '/api/build'));
    expect(r.json()).toEqual({ id: 'dev' });
    expect(r.headers['cache-control']).toBe('no-store');
    const dir = mkdtempSync(join(tmpdir(), 'junto-build-'));
    writeFileSync(join(dir, 'index.html'), '<script src="/assets/index-a1.js"></script>');
    const a = buildId(dir);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(join(dir, 'index.html'), '<script src="/assets/index-b2.js"></script>');
    expect(buildId(dir)).not.toBe(a);
  });
});
