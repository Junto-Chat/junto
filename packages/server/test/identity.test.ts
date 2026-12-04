import { describe, expect, it } from 'vitest';
import { HOST, JOHN, makeApp } from './helpers';

describe('identity hook', () => {
  it('rejects a request with no identity header', async () => {
    const app = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'tailnet identity required' });
    await app.close();
  });

  it('greets the tailnet user, HTML-escaped and MIME-decoded', async () => {
    const app = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/', headers: JOHN });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Hello, John');

    const evil = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'tailscale-user-login': 'x@example.com', 'tailscale-user-name': '<script>' },
    });
    expect(evil.body).toContain('Hello, &lt;script&gt;');
    expect(evil.body).not.toContain('<script>');

    const stef = await app.inject({
      method: 'GET',
      url: '/',
      headers: {
        'tailscale-user-login': 's@example.com',
        'tailscale-user-name': '=?utf-8?q?St=C3=A9f?=',
      },
    });
    expect(stef.body).toContain('Hello, Stéf');
    await app.close();
  });

  it('falls back to the login when there is no name header', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'tailscale-user-login': 'a@b.c' },
    });
    expect(res.body).toContain('Hello, a@b.c');
    await app.close();
  });

  it('refuses joined duplicate login headers and empty logins', async () => {
    const app = await makeApp();
    for (const login of ['a@b.c, evil@x.y', '', 'has space@x.y']) {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'tailscale-user-login': login },
      });
      expect(res.statusCode).toBe(401);
    }
    await app.close();
  });

  it('lets a public route through and still guards similar paths', async () => {
    // The real public route: no identity needed (404 here only because nothing is built).
    const app = await makeApp();
    const pub = await app.inject({ method: 'GET', url: '/download/junto-linux-x64' });
    expect(pub.statusCode).not.toBe(401);
    // Path tricks resolve to the matched route, never to the public one.
    for (const url of ['/download/../api/me', '/download/%2e%2e/api/me', '/api/me?/download/x']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).not.toBe(200);
    }
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: JOHN });
    expect(me.json()).toMatchObject({ login: 'john@example.com', displayName: 'John' });
    await app.close();
  });

  it('guards the WebSocket upgrade too', async () => {
    const app = await makeApp();
    await expect(app.injectWS('/ws')).rejects.toThrow(/401/);
    const ws = await app.injectWS('/ws', { headers: { ...JOHN, host: HOST } });
    ws.terminate();
    await app.close();
  });
});
