import { DevicePoll, DeviceStart, GitHubStatus } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp, STEF } from './helpers';

const TOKEN = 'gho_' + 'T'.repeat(36);
type Call = { url: string; body: string };

/** A scripted fake GitHub. `tokenReplies` are returned by successive access_token polls. */
function fakeGitHub(tokenReplies: object[]) {
  const calls: Call[] = [];
  const json = (o: object) =>
    Promise.resolve(
      new Response(JSON.stringify(o), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : '' });
    if (url.endsWith('/login/device/code')) {
      return json({
        device_code: 'DEV-SECRET',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    }
    if (url.endsWith('/login/oauth/access_token')) {
      return json(tokenReplies.shift() ?? { error: 'authorization_pending' });
    }
    if (url === 'https://api.github.com/user') return json({ login: 'johnhub' });
    return Promise.resolve(new Response('nope', { status: 404 }));
  }) as typeof fetch;
  return { calls, fetchImpl };
}

let app: FastifyInstance;
afterEach(async () => app.close());
const john = as(JOHN);

async function setup(tokenReplies: object[], clientId = 'Iv1.test') {
  let t = 1_000_000;
  const gh = fakeGitHub(tokenReplies);
  app = await makeApp({ fetch: gh.fetchImpl, now: () => t }, undefined, {
    githubClientId: clientId,
  });
  return { gh, tick: (ms: number) => (t += ms) };
}
const call = async (method: 'GET' | 'POST', url: string) => app.inject(john(method, url));

describe('GitHub device flow', () => {
  it('connects: start → pending → slow_down → token, never exposing the device code or token', async () => {
    const { gh, tick } = await setup([
      { error: 'authorization_pending' },
      { error: 'slow_down', interval: 5 },
      { access_token: TOKEN, scope: 'repo,read:user' },
    ]);
    const start = DeviceStart.parse((await call('POST', '/api/github/device/start')).json());
    expect(start).toEqual({
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
      interval: 5,
    });
    expect(JSON.stringify(start)).not.toContain('DEV-SECRET');
    expect(gh.calls[0]!.body).toContain('client_id=Iv1.test');
    expect(gh.calls[0]!.body).toContain('scope=repo+read%3Auser+user%3Aemail');

    tick(5000);
    expect(DevicePoll.parse((await call('POST', '/api/github/device/poll')).json())).toEqual({
      status: 'pending',
    });
    // Polling again too soon doesn't call GitHub.
    const before = gh.calls.length;
    expect((await call('POST', '/api/github/device/poll')).json()).toEqual({ status: 'pending' });
    expect(gh.calls.length).toBe(before);

    tick(5000);
    expect((await call('POST', '/api/github/device/poll')).json()).toEqual({ status: 'pending' }); // slow_down
    tick(5000); // interval is now 10 s: still too soon
    const n = gh.calls.length;
    await call('POST', '/api/github/device/poll');
    expect(gh.calls.length).toBe(n);
    tick(5000);
    const done = await call('POST', '/api/github/device/poll');
    expect(done.json()).toEqual({ status: 'connected', githubLogin: 'johnhub' });
    expect(done.body).not.toContain(TOKEN);

    const status = GitHubStatus.parse((await call('GET', '/api/github')).json());
    expect(status).toEqual({
      configured: true,
      connected: true,
      githubLogin: 'johnhub',
      needsReconnect: false,
    });
    // Stored encrypted, decryptable by the service.
    const me = app.services.users.list().find((u) => u.tailnet_login === 'john@example.com')!;
    const row = app.services.db
      .prepare('SELECT access_token_enc FROM github_connections WHERE user_id = ?')
      .get(me.id) as { access_token_enc: Buffer };
    expect(row.access_token_enc.toString('latin1')).not.toContain(TOKEN);
    expect(await app.services.github.token(me.id)).toBe(TOKEN);
    // Other users are unaffected.
    expect((await app.inject(as(STEF)('GET', '/api/github'))).json()).toMatchObject({
      connected: false,
    });
  });

  it('expires on access_denied and when the code runs out', async () => {
    const { tick } = await setup([{ error: 'access_denied' }]);
    await call('POST', '/api/github/device/start');
    tick(5000);
    expect((await call('POST', '/api/github/device/poll')).json()).toEqual({ status: 'expired' });
    await call('POST', '/api/github/device/start');
    tick(901_000);
    expect((await call('POST', '/api/github/device/poll')).json()).toEqual({ status: 'expired' });
  });

  it('disconnect deletes the token', async () => {
    const { tick } = await setup([{ access_token: TOKEN }]);
    await call('POST', '/api/github/device/start');
    tick(5000);
    await call('POST', '/api/github/device/poll');
    const del = await app.inject({ ...john('GET', '/api/github'), method: 'DELETE' });
    expect(del.statusCode).toBe(200);
    expect((await call('GET', '/api/github')).json()).toMatchObject({
      connected: false,
      githubLogin: null,
    });
  });

  it('says so when no client ID is configured', async () => {
    await setup([], '');
    expect((await call('GET', '/api/github')).json()).toMatchObject({ configured: false });
    const res = await call('POST', '/api/github/device/start');
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: string }>().error).toContain('JUNTO_GITHUB_CLIENT_ID');
  });
});
