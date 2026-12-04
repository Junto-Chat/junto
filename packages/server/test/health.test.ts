import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { JOHN, makeApp } from './helpers';

describe('health', () => {
  it('GET /api/health returns ok for a tailnet user', async () => {
    const app = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/health', headers: JOHN });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    await app.close();
  });
});

describe('config', () => {
  it('always binds to 127.0.0.1', () => {
    expect(loadConfig({ HOST: '0.0.0.0' }).host).toBe('127.0.0.1');
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ JUNTO_PORT: 'abc' })).toThrow();
  });
});
