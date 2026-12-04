import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webManifest } from '../src/routes/manifest';
import { as, JOHN, makeApp } from './helpers';

// ADR 0044: Junto installs as an app, one per room.
let app: FastifyInstance;
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => app.close());

describe('web app manifest', () => {
  it('names the app after the room and lists installable icons', async () => {
    const r = await app.inject(as(JOHN)('GET', '/api/manifest.webmanifest'));
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('application/manifest+json');
    const m = r.json<ReturnType<typeof webManifest>>();
    expect(m).toMatchObject({ display: 'standalone', start_url: '/' });
    expect(m.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect(webManifest('Pendoo')).toMatchObject({ name: 'Junto · Pendoo', short_name: 'Pendoo' });
    expect(webManifest('Junto').name).toBe('Junto');
    expect(webManifest('A very long room name').short_name).toBe('Junto');
  });

  it('needs a tailnet identity like the rest of the API', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/manifest.webmanifest' })).statusCode).toBe(
      401,
    );
  });
});
