import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceLogs, Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp } from './helpers';

// The Services tab's logs: written by the AI-controlled workspace, so read as untrusted text.
let app: FastifyInstance;
const john = as(JOHN);
beforeEach(async () => (app = await makeApp()));
afterEach(async () => app.close());

describe('service logs', () => {
  it('returns recent output without colour codes, null when there is none, and never follows a symlink', async () => {
    const t = (await app.inject(john('POST', '/api/tables', { name: 'app' }))).json<Table>();
    const logs = join(app.services.config.workspaceDir, '.junto-runtime', 'logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, '8000.log'), '\u001b[32mGET / 200\u001b[0m\n');
    const get = async (port: number) =>
      (
        await app.inject(john('GET', `/api/tables/${t.id}/services/${port}/logs`))
      ).json<ServiceLogs>();
    expect(await get(8000)).toEqual({ port: 8000, text: 'GET / 200\n' });
    expect(await get(9000)).toEqual({ port: 9000, text: null });

    writeFileSync(join(app.services.config.workspaceDir, '..', 'secret.txt'), 'token');
    symlinkSync(join(app.services.config.workspaceDir, '..', 'secret.txt'), join(logs, '5432.log'));
    expect(await get(5432)).toEqual({ port: 5432, text: null });
    expect((await app.inject(john('GET', `/api/tables/${t.id}/services/0/logs`))).statusCode).toBe(
      400,
    );
  });
});
