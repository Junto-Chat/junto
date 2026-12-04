import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { openDb } from '../src/db';
import { JOHN, testConfig } from './helpers';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import compress from '@fastify/compress';
import Fastify from 'fastify';
import { cacheControlFor, registerStatic } from '../src/routes/static';

describe('static UI', () => {
  it('serves index.html, assets, deep-link fallback, but not for /api', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'junto-public-'));
    writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const app = await buildApp(
      { ...testConfig, publicDir: dir },
      { db: openDb(':memory:'), jobs: false },
    );

    const get = (url: string, headers: Record<string, string> = JOHN) =>
      app.inject({ method: 'GET', url, headers });
    expect((await get('/')).body).toContain('id="root"');
    expect((await get('/assets/app.js')).body).toContain('console.log');
    expect((await get('/tables/abc')).body).toContain('id="root"');
    const api = await get('/api/nope');
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'not found' });
    // Static files need identity too.
    expect((await get('/', {})).statusCode).toBe(401);
    // No path traversal out of the public dir.
    expect((await get('/../package.json')).body).not.toContain('@junto/server');
    await app.close();
  });
});

const JS = `console.log(${JSON.stringify('x'.repeat(4000))});`;

async function app() {
  const dir = mkdtempSync(join(tmpdir(), 'junto-static-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  const js = join(dir, 'assets', 'index-DkWjp0yW.js');
  writeFileSync(js, JS);
  writeFileSync(`${js}.br`, brotliCompressSync(JS));
  writeFileSync(`${js}.gz`, gzipSync(JS));
  const a = Fastify();
  await a.register(compress, { threshold: 1024, encodings: ['br', 'gzip'] });
  a.get('/api/big', () => ({ text: 'y'.repeat(5000) }));
  await registerStatic(a, dir);
  return a;
}

describe('static files (build output)', () => {
  it('hashed build files are kept for good; everything else is revalidated', () => {
    expect(cacheControlFor('/app/public/assets/index-DkWjp0yW.js')).toContain('immutable');
    expect(cacheControlFor('/app/public/assets/index-DkWjp0yW.js.br')).toContain('immutable');
    expect(cacheControlFor('/app/public/assets/editor.worker-B_x-12ab.js')).toContain('immutable');
    expect(cacheControlFor('/app/public/index.html')).toBe('no-cache');
    expect(cacheControlFor('/app/public/sw.js')).toBe('no-cache');
    expect(cacheControlFor('/app/public/icons/icon-192.png')).toBe('no-cache');
  });

  it('sends the pre-compressed file the browser accepts, with the right cache headers', async () => {
    const a = await app();
    const br = await a.inject({
      url: '/assets/index-DkWjp0yW.js',
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(brotliDecompressSync(br.rawPayload).toString()).toBe(JS);
    const gz = await a.inject({
      url: '/assets/index-DkWjp0yW.js',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).toString()).toBe(JS);
    const plain = await a.inject({ url: '/assets/index-DkWjp0yW.js' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body).toBe(JS);

    for (const url of ['/', '/tables/abc']) {
      const page = await a.inject({ url });
      expect(page.statusCode).toBe(200);
      expect(page.headers['cache-control']).toBe('no-cache');
      expect(page.body).toContain('id="root"');
    }
    await a.close();
  });

  it('compresses larger API responses', async () => {
    const a = await app();
    const r = await a.inject({ url: '/api/big', headers: { 'accept-encoding': 'br' } });
    expect(r.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(r.rawPayload).toString())).toEqual({
      text: 'y'.repeat(5000),
    });
    await a.close();
  });
});
