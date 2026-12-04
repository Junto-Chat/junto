import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MessagePage, SetupStatus, type Table, type SetupMeta } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanOutput } from '../src/setup/setup-service';
import { as, JOHN, makeApp } from './helpers';

let app: FastifyInstance;
let table: Table;
let ws: string;
const john = as(JOHN);
const req = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject(john(method, url, payload));
const runsDir = () => join(ws, '.junto-runtime', 'setup', 'runs');
const requestsDir = () => join(ws, '.junto-runtime', 'setup', 'requests');
const messages = async () =>
  MessagePage.parse((await req('GET', `/api/tables/${table.id}/messages`)).json()).messages;

/** Pretend to be the workspace runner. */
function writeRun(id: string, status: object, output?: string) {
  mkdirSync(join(runsDir(), id), { recursive: true });
  writeFileSync(
    join(runsDir(), id, 'status.json'),
    JSON.stringify({ id, table: table.slug, reason: 'manual', ...status }),
  );
  if (output !== undefined) writeFileSync(join(runsDir(), id, 'output.log'), output);
}

beforeEach(async () => {
  app = await makeApp();
  ws = app.services.config.workspaceDir;
  table = (await req('POST', '/api/tables', { name: 'Setup' })).json<Table>();
});
afterEach(async () => app.close());

describe('setup', () => {
  it('refuses when the repo has no setup script', async () => {
    const res = await req('POST', `/api/tables/${table.id}/setup`);
    expect(res.statusCode).toBe(409);
    expect(SetupStatus.parse((await req('GET', `/api/tables/${table.id}/setup`)).json())).toEqual({
      hasScript: false,
      lastRun: null,
    });
  });

  it('writes a mailbox request, then reflects the runner’s results in ONE message', async () => {
    mkdirSync(join(table.repoPath, '.junto'));
    writeFileSync(join(table.repoPath, '.junto', 'setup.sh'), 'echo hi');
    const res = await req('POST', `/api/tables/${table.id}/setup`);
    expect(res.statusCode).toBe(202);
    const run = res.json<{ id: string; state: string }>();
    expect(run.state).toBe('requested');

    const files = readdirSync(requestsDir());
    expect(files).toEqual([`${run.id}.json`]);
    expect(JSON.parse(readFileSync(join(requestsDir(), files[0]!), 'utf8'))).toMatchObject({
      id: run.id,
      table: table.slug,
      reason: 'manual',
    });
    expect((await messages()).at(-1)?.body).toBe('⏳ Setup requested by John…');

    writeRun(run.id, { state: 'running', startedAt: 1000 }, 'installing…\n');
    await app.services.setup.processRun(run.id, false);
    writeRun(
      run.id,
      { state: 'succeeded', exitCode: 0, startedAt: 1000, endedAt: 43_000 },
      '\u001b[32mok\u001b[0m\nsetup done\n',
    );
    await app.services.setup.processRun(run.id, false);

    const setupMsgs = (await messages()).filter((m) => m.meta?.setup);
    expect(setupMsgs).toHaveLength(1);
    expect(setupMsgs[0]!.body).toBe('✅ Setup succeeded in 42 s');
    expect((setupMsgs[0]!.meta!.setup as SetupMeta).output).toBe('ok\nsetup done\n');
    const status = SetupStatus.parse((await req('GET', `/api/tables/${table.id}/setup`)).json());
    expect(status.lastRun).toMatchObject({ id: run.id, state: 'succeeded', exitCode: 0 });
  });

  it('shows runs the container started itself', async () => {
    const id = '01JD0000000000000000000001';
    writeRun(
      id,
      {
        reason: 'container-start',
        state: 'failed',
        exitCode: 2,
        startedAt: Date.now() - 5000,
        endedAt: Date.now(),
      },
      'boom\n',
    );
    await app.services.setup.processRun(id, false);
    expect((await messages()).at(-1)).toMatchObject({
      kind: 'system',
      body: '❌ Setup failed (exit 2)',
    });
  });

  it('never reads a symlinked output.log (e.g. pointing at a secret)', async () => {
    const secret = join(ws, '..', 'token.key');
    writeFileSync(secret, 'ghp_SECRET');
    const id = '01JD0000000000000000000002';
    writeRun(id, { state: 'succeeded', exitCode: 0, startedAt: 1, endedAt: Date.now() });
    symlinkSync(secret, join(runsDir(), id, 'output.log'));
    await app.services.setup.processRun(id, false);
    const m = (await messages()).at(-1)!;
    expect(JSON.stringify(m)).not.toContain('ghp_SECRET');
  });

  it('ignores forged or invalid statuses', async () => {
    const other = (await req('POST', '/api/tables', { name: 'Other' })).json<Table>();
    const before = (await messages()).length;
    const id = '01JD0000000000000000000003';
    // status id doesn't match its folder
    writeRun(id, { id: '01JD0000000000000000000009', state: 'succeeded', startedAt: 1 });
    await app.services.setup.processRun(id, false);
    // invalid state
    writeRun(id, { state: 'pwned', startedAt: 1 });
    await app.services.setup.processRun(id, false);
    // unknown table
    writeRun(id, { table: 'nope', state: 'running', startedAt: 1 });
    await app.services.setup.processRun(id, false);
    expect((await messages()).length).toBe(before);
    // a run recorded for one table can't be moved to another by rewriting status.json
    writeRun(id, { state: 'running', startedAt: Date.now() });
    await app.services.setup.processRun(id, false);
    writeRun(id, {
      table: other.slug,
      state: 'succeeded',
      exitCode: 0,
      startedAt: Date.now(),
      endedAt: Date.now(),
    });
    await app.services.setup.processRun(id, false);
    expect(app.services.setupRuns.get(id)).toMatchObject({ table_id: table.id, state: 'running' });
  });

  it('requests setup on table creation only if the table runs setup automatically', async () => {
    // Simulate a clone that brought a setup script: create the table, add the script, call tableReady.
    const { tableReady } = await import('../src/tables/lifecycle');
    mkdirSync(join(table.repoPath, '.junto'));
    writeFileSync(join(table.repoPath, '.junto', 'setup.sh'), 'echo hi');
    writeFileSync(join(table.repoPath, '.junto', 'config.yaml'), 'docker: required\n');
    await tableReady(app.services, app.services.tables.get(table.id)!);
    let bodies = (await messages()).map((m) => m.body);
    expect(bodies.some((b) => b.includes('needs Docker'))).toBe(true);
    expect(bodies.some((b) => b.startsWith('⏳ Setup requested'))).toBe(false); // off by default

    app.services.tables.update(table.id, { autoSetup: true });
    await tableReady(app.services, app.services.tables.get(table.id)!);
    bodies = (await messages()).map((m) => m.body);
    expect(bodies.some((b) => b.startsWith('⏳ Setup requested by John'))).toBe(true);
  });

  it('the auto setup switch: off by default, and the runner gets the list (ADR 0038)', async () => {
    const auto = () =>
      JSON.parse(readFileSync(join(ws, '.junto-runtime', 'setup', 'auto.json'), 'utf8')) as {
        tables: string[];
      };
    expect(table.autoSetup).toBe(false);
    const on = await app.inject(john('PATCH', `/api/tables/${table.id}`, { autoSetup: true }));
    expect(on.json<Table>().autoSetup).toBe(true);
    expect(auto().tables).toEqual([table.slug]);
    await app.inject(john('PATCH', `/api/tables/${table.id}`, { archived: true }));
    expect(auto().tables).toEqual([]); // archived tables don't run
    await app.inject(
      john('PATCH', `/api/tables/${table.id}`, { archived: false, autoSetup: false }),
    );
    expect(auto().tables).toEqual([]);
  });

  it('/down drops a down request and shows it apart from setup runs', async () => {
    // Works without a setup script (it may have been removed since it started services).
    const res = await req('POST', `/api/tables/${table.id}/setup/down`);
    expect(res.statusCode).toBe(202);
    const [file] = readdirSync(requestsDir());
    const request = JSON.parse(readFileSync(join(requestsDir(), file!), 'utf8')) as {
      id: string;
      reason: string;
    };
    expect(request.reason).toBe('down');
    expect((await messages()).at(-1)?.body).toBe(
      "⏳ Stopping this table's services (asked by John)…",
    );
    writeRun(
      request.id,
      { reason: 'down', state: 'succeeded', exitCode: 0, startedAt: 1, endedAt: 2 },
      'Stopping redis-server (pid 10)\n',
    );
    await app.services.setup.processRun(request.id, false);
    expect((await messages()).at(-1)?.body).toBe("⏹ This table's services are stopped");
    // The setup status (host checklist) is about setup runs only.
    const status = SetupStatus.parse((await req('GET', `/api/tables/${table.id}/setup`)).json());
    expect(status.lastRun).toBeNull();
  });
});

describe('cleanOutput', () => {
  it('strips ANSI and control characters, keeps newlines and tabs', () => {
    expect(cleanOutput('\u001b[1;31mred\u001b[0m\tx\r\ny\rz\u0007')).toBe('red\tx\ny\nz');
  });
});
