import { describe, expect, it } from 'vitest';
import { HOST, JOHN, makeApp, ORIGIN } from './helpers';

const withPost = () =>
  makeApp({}, (a) => {
    a.post('/api/echo', (req) => ({ got: req.body }));
  });

const post = (headers: Record<string, string>, payload: string = '{"a":1}') => ({
  method: 'POST' as const,
  url: '/api/echo',
  payload,
  headers: { ...JOHN, host: HOST, 'content-type': 'application/json', ...headers },
});

describe('origin check', () => {
  it('allows same-origin POSTs', async () => {
    const app = await withPost();
    const res = await app.inject(post({ origin: ORIGIN }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ got: { a: 1 } });
    await app.close();
  });

  it('allows POSTs with no Origin and no Sec-Fetch-Site (helper, curl)', async () => {
    const app = await withPost();
    expect((await app.inject(post({}))).statusCode).toBe(200);
    await app.close();
  });

  it('allows Sec-Fetch-Site: same-origin without Origin', async () => {
    const app = await withPost();
    expect((await app.inject(post({ 'sec-fetch-site': 'same-origin' }))).statusCode).toBe(200);
    await app.close();
  });

  it('refuses cross-origin POSTs', async () => {
    const app = await withPost();
    const cases: Record<string, string>[] = [
      { origin: 'https://evil.example' },
      { origin: 'http://junto-john.tail1234.ts.net' }, // wrong scheme
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ];
    for (const h of cases) {
      expect((await app.inject(post(h))).statusCode, JSON.stringify(h)).toBe(403);
    }
    await app.close();
  });

  it('refuses when Host is not a MagicDNS name (DNS rebinding)', async () => {
    const app = await withPost();
    const res = await app.inject(post({ host: 'evil.example', origin: 'https://evil.example' }));
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it('uses X-Forwarded-Host when the proxy rewrote Host', async () => {
    const app = await withPost();
    const ok = await app.inject(
      post({ host: '127.0.0.1:3000', 'x-forwarded-host': HOST, origin: ORIGIN }),
    );
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject(
      post({ host: HOST, 'x-forwarded-host': 'evil.example', origin: 'https://evil.example' }),
    );
    expect(bad.statusCode).toBe(403);
    await app.close();
  });

  it('requires application/json bodies', async () => {
    const app = await withPost();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const res = await app.inject(post({ origin: ORIGIN, 'content-type': type }, 'a=1'));
      expect(res.statusCode, type).toBe(415);
    }
    expect(
      (
        await app.inject(
          post({ origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' }),
        )
      ).statusCode,
    ).toBe(200);
    await app.close();
  });

  it('still requires identity before anything else', async () => {
    const app = await withPost();
    const res = await app.inject({
      method: 'POST',
      url: '/api/echo',
      headers: { origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('allows GETs from anywhere (no state changes on GET)', async () => {
    const app = await withPost();
    const res = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { ...JOHN, origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('refuses cross-origin WebSocket upgrades and allows same-origin and no-Origin ones', async () => {
    const app = await withPost();
    await expect(
      app.injectWS('/ws', { headers: { ...JOHN, host: HOST, origin: 'https://evil.example' } }),
    ).rejects.toThrow(/403/);
    (await app.injectWS('/ws', { headers: { ...JOHN, host: HOST, origin: ORIGIN } })).terminate();
    (await app.injectWS('/ws', { headers: { ...JOHN, host: HOST } })).terminate();
    await app.close();
  });

  it('dev policy accepts http://<host>', async () => {
    const app = await makeApp({ originPolicy: { scheme: 'http', requireTsNet: false } }, (a) =>
      a.post('/api/echo', () => ({ ok: true })),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/echo',
      payload: '{}',
      headers: {
        ...JOHN,
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'application/json',
      },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
