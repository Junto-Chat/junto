import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Message, Table } from '@junto/shared';
import { ApprovalMeta, type DeployStatus } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp, STEF } from './helpers';

// ADR 0028: the AI git broker, approval cards and deploy hooks.
let app: FastifyInstance;
const john = as(JOHN);
const stef = as(STEF);
const posts: { url: string; insecure: boolean }[] = [];
let hookStatus = 204;
beforeEach(async () => {
  posts.length = 0;
  hookStatus = 204;
  app = await makeApp({}, (a) => {
    a.services.deployPost = (url, insecure) => {
      posts.push({ url, insecure });
      return Promise.resolve(hookStatus);
    };
  });
});
afterEach(async () => app.close());

const res = (req: ReturnType<typeof john>) => app.inject(req);
const json = async <T>(req: ReturnType<typeof john>, status = 200): Promise<T> => {
  const r = await app.inject(req);
  expect(r.statusCode, r.body).toBe(status);
  return r.json<T>();
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

/** A ready table with John's AI mid-turn (the broker's only source of "which table"). */
async function johnMidTurn(): Promise<{ table: Table; johnId: string }> {
  const table = await json<Table>(john('POST', '/api/tables', { name: 'app' }), 201);
  await until(() => app.services.tables.get(table.id)?.repo_status === 'ready');
  const johnId = (await json<{ id: string }>(john('GET', '/api/me'))).id;
  const m = await json<Message>(
    john('POST', `/api/tables/${table.id}/messages`, { body: 'hi' }),
    201,
  );
  const run = app.services.runs.create({
    tableId: table.id,
    ownerId: johnId,
    triggerMessageId: m.id,
  });
  app.services.runs.start(run.id, 'sess', m.id);
  return { table, johnId };
}
const approvals = (tableId: string) =>
  app.services.messages
    .page(tableId, undefined, 100)
    .messages.map((m: Message) => m.meta?.approval)
    .filter(Boolean)
    .map((a: unknown) => ApprovalMeta.parse(a));

describe('AI git broker', () => {
  it('refuses requests without a running AI turn', async () => {
    const r = await res(john('POST', '/api/ai/git', { op: 'fetch' }));
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain('No running AI turn');
  });

  it('rejects branch names that could be options or ref tricks', async () => {
    await johnMidTurn();
    for (const branch of ['-f', 'a..b', 'x y', 'x;rm', 'a/', 'refs/heads/x.lock', '']) {
      expect(
        (await res(john('POST', '/api/ai/git', { op: 'push', branch }))).statusCode,
        branch,
      ).toBe(400);
    }
  });

  it('pushing the default branch asks the owner; only the owner decides, once', async () => {
    const { table } = await johnMidTurn();
    const out = await json<{ status: string }>(
      john('POST', '/api/ai/git', { op: 'push', branch: 'main' }),
    );
    expect(out.status).toBe('pending');
    const [card] = approvals(table.id);
    expect(card).toMatchObject({ kind: 'push', branch: 'main', state: 'pending' });

    expect(
      (await res(stef('POST', `/api/approvals/${card!.id}`, { approve: true }))).statusCode,
    ).toBe(403);
    await json(john('POST', `/api/approvals/${card!.id}`, { approve: false }));
    expect(approvals(table.id)[0]!.state).toBe('declined');
    expect(
      (await res(john('POST', `/api/approvals/${card!.id}`, { approve: true }))).statusCode,
    ).toBe(409);
  });

  it('an approved push that fails shows the failure on the card', async () => {
    const { table } = await johnMidTurn();
    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    const [card] = approvals(table.id);
    await json(john('POST', `/api/approvals/${card!.id}`, { approve: true }));
    const after = approvals(table.id)[0]!;
    expect(after.state).toBe('failed');
    expect(after.result).toContain('GitHub remote');
  });

  it('non-default branches push right away (here: stops at the missing remote)', async () => {
    await johnMidTurn();
    const r = await res(john('POST', '/api/ai/git', { op: 'push', branch: 'sid/feature' }));
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('GitHub remote');
  });
});

describe('several turns at once (ADR 0032)', () => {
  it('the CLI says which turn is asking; without it the server refuses to guess', async () => {
    const { table: t1, johnId } = await johnMidTurn();
    const t2 = await json<Table>(john('POST', '/api/tables', { name: 'second' }), 201);
    await until(() => app.services.tables.get(t2.id)?.repo_status === 'ready');
    const m = await json<Message>(
      john('POST', `/api/tables/${t2.id}/messages`, { body: 'hi' }),
      201,
    );
    const run2 = app.services.runs.create({
      tableId: t2.id,
      ownerId: johnId,
      triggerMessageId: m.id,
    });
    app.services.runs.start(run2.id, 'sess2', m.id);

    const guess = await res(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    expect(guess.statusCode).toBe(409);
    expect(guess.body).toContain('Several of your AI turns');

    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main', runId: run2.id }));
    expect(approvals(t2.id)).toHaveLength(1); // the card went to the asking turn's table
    expect(approvals(t1.id)).toHaveLength(0);
  });
});

describe('deploy hooks', () => {
  const URL = 'https://100.99.41.72:9443/api/stacks/webhooks/secret-token';

  it('only the host configures and sees the URL; members never get it', async () => {
    const { table } = await johnMidTurn();
    const path = `/api/tables/${table.id}/deploy`;
    expect(await json<DeployStatus>(john('GET', path))).toEqual({
      configured: false,
      mode: 'hook',
      script: '.junto/deploy.sh',
      hookSet: false,
      insecure: false,
      url: null,
    });
    expect((await res(stef('PUT', path, { url: URL, insecure: true }))).statusCode).toBe(403);
    expect((await res(john('PUT', path, { url: 'javascript:x', insecure: true }))).statusCode).toBe(
      400,
    );
    const set = await json<DeployStatus>(john('PUT', path, { url: URL, insecure: true }));
    expect(set).toMatchObject({ configured: true, hookSet: true, insecure: true, url: URL });
    expect(await json<DeployStatus>(john('GET', path))).toMatchObject({ url: URL });
    expect(JSON.stringify(await json(stef('GET', path)))).not.toContain('secret-token');
    const row = app.services.brokerDb.deployHook(table.id)!;
    expect(row.url_enc.toString('latin1')).not.toContain('secret-token'); // encrypted at rest
  });

  it('an AI deploy needs the owner’s approval, then POSTs the hook', async () => {
    const { table } = await johnMidTurn();
    expect((await res(john('POST', '/api/ai/deploy'))).statusCode).toBe(400); // no hook yet
    await json(john('PUT', `/api/tables/${table.id}/deploy`, { url: URL, insecure: true }));
    expect((await json<{ status: string }>(john('POST', '/api/ai/deploy'))).status).toBe('pending');
    expect(posts).toHaveLength(0);
    const [card] = approvals(table.id);
    await json(john('POST', `/api/approvals/${card!.id}`, { approve: true }));
    expect(posts).toEqual([{ url: URL, insecure: true }]);
    expect(approvals(table.id)[0]).toMatchObject({
      state: 'done',
      result: 'Deploy triggered (HTTP 204).',
    });
  });

  it('a human /deploy runs now and reports a bad status without leaking the URL', async () => {
    const { table } = await johnMidTurn();
    await json(john('PUT', `/api/tables/${table.id}/deploy`, { url: URL, insecure: false }));
    await json(stef('POST', `/api/tables/${table.id}/deploy/run`));
    expect(posts).toEqual([{ url: URL, insecure: false }]);
    hookStatus = 500;
    const r = await res(stef('POST', `/api/tables/${table.id}/deploy/run`));
    expect(r.statusCode).toBe(502);
    expect(r.body).toContain('HTTP 500');
    expect(r.body).not.toContain('secret-token');
  });
});

describe('deploy by script (ADR 0040)', () => {
  const requests = () =>
    join(app.services.config.workspaceDir, '.junto-runtime', 'setup', 'requests');
  const commit = (table: Table, file: string, text: string) => {
    mkdirSync(dirname(join(table.repoPath, file)), { recursive: true });
    writeFileSync(join(table.repoPath, file), text);
    const git = (...a: string[]) =>
      execFileSync('git', [
        '-C',
        table.repoPath,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        ...a,
      ]);
    git('add', '-A');
    git('commit', '-qm', 'deploy script');
    return git('rev-parse', 'HEAD').toString().trim();
  };

  it('the host switches to a script; /deploy runs the committed script on the default branch', async () => {
    const { table } = await johnMidTurn();
    const mode = `/api/tables/${table.id}/deploy/mode`;
    expect((await res(stef('PUT', mode, { mode: 'script' }))).statusCode).toBe(403);
    expect((await res(john('PUT', mode, { mode: 'script', script: '../etc/x' }))).statusCode).toBe(
      400,
    );
    const st = await json<DeployStatus>(john('PUT', mode, { mode: 'script' }));
    expect(st).toMatchObject({ configured: true, mode: 'script', script: '.junto/deploy.sh' });
    expect(await json<DeployStatus>(stef('GET', `/api/tables/${table.id}/deploy`))).toMatchObject({
      configured: true,
      mode: 'script',
    });

    // Nothing committed, then a main without the script: clear errors, no run.
    const run = `/api/tables/${table.id}/deploy/run`;
    expect((await res(stef('POST', run))).body).toContain("There's no main branch");
    commit(table, 'README.md', 'hi\n');
    const r = await res(stef('POST', run));
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("isn't in main");

    const sha = commit(table, '.junto/deploy.sh', 'echo deploying\n');
    await json(stef('POST', run));
    const [file] = readdirSync(requests());
    expect(JSON.parse(readFileSync(join(requests(), file!), 'utf8'))).toMatchObject({
      table: table.slug,
      reason: 'deploy',
      commit: sha,
      branch: 'main',
      script: '.junto/deploy.sh',
    });
    const msgs = app.services.messages.page(table.id, undefined, 20).messages.map((m) => m.body);
    expect(msgs).toContain(`🚀 Deploy main @ ${sha.slice(0, 7)} requested by Stef…`);
    expect(posts).toHaveLength(0); // no webhook involved
  });

  it('an AI asks, its owner approves, and the script runs', async () => {
    const { table } = await johnMidTurn();
    await json(
      john('PUT', `/api/tables/${table.id}/deploy/mode`, { mode: 'script', script: 'ops/ship.sh' }),
    );
    commit(table, 'ops/ship.sh', 'echo ship\n');
    expect((await json<{ status: string }>(john('POST', '/api/ai/deploy'))).status).toBe('pending');
    const [card] = approvals(table.id);
    await json(john('POST', `/api/approvals/${card!.id}`, { approve: true }));
    expect(approvals(table.id)[0]).toMatchObject({ state: 'done' });
    expect(approvals(table.id)[0]?.result).toContain('Deploy script started on main @');
    expect(readdirSync(requests())).toHaveLength(1);

    // ADR 0059: the runner reports a failure later, and the AI that asked gets a turn.
    app.services.hub.hasHelper = () => true;
    const id = readdirSync(requests())[0]!.replace('.json', '');
    const dir = join(requests(), '..', 'runs', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'status.json'),
      JSON.stringify({
        id,
        table: table.slug,
        reason: 'deploy',
        state: 'failed',
        exitCode: 2,
        startedAt: 1,
        endedAt: 2,
      }),
    );
    await app.services.setup.processRun(id, false);
    const notes = app.services.messages
      .page(table.id, undefined, 100)
      .messages.filter((m) => m.meta?.approvalResult);
    expect(notes.map((m) => m.body)).toEqual([expect.stringContaining('failed (exit 2)')]);
  });
});
