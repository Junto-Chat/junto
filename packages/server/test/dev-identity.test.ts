import { describe, expect, it } from 'vitest';
import { fakeIdentitySource, registerDevRoutes } from '../src/dev/fake-identity';
import { makeApp } from './helpers';

const devApp = () =>
  makeApp(
    {
      identitySource: fakeIdentitySource('john@example.com'),
      originPolicy: { scheme: 'http', requireTsNet: false },
    },
    registerDevRoutes,
  );

describe('dev fake identity', () => {
  it('uses the default login', async () => {
    const app = await devApp();
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.body).toContain('Hello, John');
    await app.close();
  });

  it('switches identity with /api/dev/as/:login', async () => {
    const app = await devApp();
    const res = await app.inject({ method: 'GET', url: '/api/dev/as/stef@example.com' });
    expect(res.statusCode).toBe(302);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const hello = await app.inject({ method: 'GET', url: '/', headers: { cookie } });
    expect(hello.body).toContain('Hello, Stef');
    await app.close();
  });

  it('rejects a malformed login', async () => {
    const app = await devApp();
    expect((await app.inject({ method: 'GET', url: '/api/dev/as/not-an-email' })).statusCode).toBe(
      400,
    );
    const res = await app.inject({
      method: 'GET',
      url: '/',
      headers: { cookie: 'junto_dev_as=<x>' },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});
