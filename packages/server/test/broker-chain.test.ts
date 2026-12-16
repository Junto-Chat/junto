import type { Message, Table } from '@junto/shared';
import { ApprovalMeta } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runContext } from '../src/ai/context';
import type * as Panel from '../src/git/panel';
import { as, JOHN, makeApp } from './helpers';

// ADR 0028: a deploy asked for while a push to the default branch is pending waits for that push, and
// the AI hears how its requests ended. The git push itself is stubbed (no GitHub in tests).
const push: { result: string | Error } = vi.hoisted(() => ({ result: 'Pushed main.' }));
vi.mock('../src/git/panel', async (orig) => {
  const real = await orig<typeof Panel>();
  return {
    ...real,
    gitPanel: (root: string) => ({
      ...real.gitPanel(root),
      pushBranch: () =>
        push.result instanceof Error ? Promise.reject(push.result) : Promise.resolve(push.result),
    }),
  };
});

let app: FastifyInstance;
const john = as(JOHN);
const deploys: string[] = [];
beforeEach(async () => {
  deploys.length = 0;
  push.result = 'Pushed main.';
  app = await makeApp({}, (a) => {
    a.services.deployPost = (url) => {
      deploys.push(url);
      return Promise.resolve(204);
    };
    a.services.github.token = () => Promise.resolve('tok');
  });
});
afterEach(async () => app.close());

const json = async <T>(req: ReturnType<typeof john>, status = 200): Promise<T> => {
  const r = await app.inject(req);
  expect(r.statusCode, r.body).toBe(status);
  return r.json<T>();
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};
const all = (tableId: string) => app.services.messages.page(tableId, undefined, 100).messages;
const cards = (tableId: string) =>
  all(tableId)
    .map((m: Message) => m.meta?.approval)
    .filter(Boolean)
    .map((a: unknown) => ApprovalMeta.parse(a));

async function setup() {
  const table = await json<Table>(john('POST', '/api/tables', { name: 'app' }), 201);
  await until(() => app.services.tables.get(table.id)?.repo_status === 'ready');
  app.services.repos.adoptRemote = async () => {}; // ADR 0048 clone: no network in tests
  await json(
    john('PATCH', `/api/tables/${table.id}`, { remoteUrl: 'https://github.com/acme/app' }),
  );
  await json(
    john('PUT', `/api/tables/${table.id}/deploy`, { url: 'https://hook/x', insecure: false }),
  );
  const johnId = (await json<{ id: string }>(john('GET', '/api/me'))).id;
  const m = await json<Message>(
    john('POST', `/api/tables/${table.id}/messages`, { body: 'go' }),
    201,
  );
  const session = app.services.sessions.activeOrCreate(table.id, johnId);
  const run = app.services.runs.create({
    tableId: table.id,
    ownerId: johnId,
    triggerMessageId: m.id,
  });
  app.services.runs.start(run.id, session.id, m.id);
  return { table, johnId, session, triggerId: m.id };
}

describe('deploy waits for the push', () => {
  it('no deploy card until the push succeeds; then it appears and works', async () => {
    const { table } = await setup();
    expect(
      (await json<{ status: string }>(john('POST', '/api/ai/git', { op: 'push', branch: 'main' })))
        .status,
    ).toBe('pending');
    const asked = await json<{ message: string }>(john('POST', '/api/ai/deploy'));
    expect(asked.message).toContain('Queued');
    expect(cards(table.id).map((c) => c.kind)).toEqual(['push']); // no deploy card yet

    const [pushCard] = cards(table.id);
    await json(john('POST', `/api/approvals/${pushCard!.id}`, { approve: true }));
    expect(cards(table.id).map((c) => [c.kind, c.state])).toEqual([
      ['push', 'done'],
      ['deploy', 'pending'],
    ]);
    const deployCard = cards(table.id)[1]!;
    await json(john('POST', `/api/approvals/${deployCard.id}`, { approve: true }));
    expect(deploys).toEqual(['https://hook/x']);
  });

  it('a failed or declined push drops the queued deploy, and says so', async () => {
    const { table } = await setup();
    push.result = new Error('Remote main has new commits');
    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    await json(john('POST', '/api/ai/deploy'));
    await json(john('POST', `/api/approvals/${cards(table.id)[0]!.id}`, { approve: true }));
    expect(cards(table.id).map((c) => [c.kind, c.state])).toEqual([['push', 'failed']]);
    expect(all(table.id).at(-1)?.body).toContain("deploy request: the push didn't go through");
    expect(deploys).toEqual([]);
  });

  it('with no push pending, a deploy card appears right away', async () => {
    const { table } = await setup();
    await json(john('POST', '/api/ai/deploy'));
    expect(cards(table.id).map((c) => [c.kind, c.state])).toEqual([['deploy', 'pending']]);
  });
});

describe('the AI hears how its requests ended', () => {
  it('including a card decided while that turn was still running', async () => {
    const { table, johnId, session } = await setup();
    const run1 = app.services.runs.runningFor(johnId)!;
    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    await json(john('POST', `/api/approvals/${cards(table.id)[0]!.id}`, { approve: true }));
    // The turn's final reply comes after the decision, and is what the session marks as seen.
    const reply = app.services.messages.create({
      tableId: table.id,
      kind: 'ai',
      aiOwnerId: johnId,
      runId: run1.id,
      body: 'done',
      meta: null,
    });
    app.services.sessions.markSeen(session.id, 'claude-1', reply.id, null);
    app.services.runs.finish(run1.id, 'completed', null, null);
    const m2 = await json<Message>(
      john('POST', `/api/tables/${table.id}/messages`, { body: 'next' }),
      201,
    );
    const run2 = app.services.runs.create({
      tableId: table.id,
      ownerId: johnId,
      triggerMessageId: m2.id,
    });
    app.services.runs.start(run2.id, session.id, m2.id);
    const ctx = await runContext(app.services, app.services.runs.get(run2.id)!, johnId);
    expect(ctx.messages.map((m) => m.body).join('\n')).toContain('approved. Pushed main.');
  });

  it('cards decided since its last turn are in its next context', async () => {
    const { table, johnId, session, triggerId } = await setup();
    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    const [card] = cards(table.id);
    // The turn ends; it has seen everything up to now, including the pending card.
    app.services.sessions.markSeen(session.id, 'claude-1', all(table.id).at(-1)!.id, null);
    await new Promise((r) => setTimeout(r, 5));
    await json(john('POST', `/api/approvals/${card!.id}`, { approve: true }));

    const m2 = await json<Message>(
      john('POST', `/api/tables/${table.id}/messages`, { body: 'next' }),
      201,
    );
    const run2 = app.services.runs.create({
      tableId: table.id,
      ownerId: johnId,
      triggerMessageId: m2.id,
    });
    app.services.runs.start(run2.id, session.id, triggerId);
    const ctx = await runContext(app.services, app.services.runs.get(run2.id)!, johnId);
    expect(ctx.messages.map((m) => m.body).join('\n')).toContain('approved. Pushed main.');
  });
});

describe('a declined or failed request gives the AI a turn (ADR 0059)', () => {
  type Run = { id: string; trigger_message_id: string; private_to: string | null };
  const queued = (agentId: string) =>
    app.services.db
      .prepare<[string], Run>("SELECT * FROM ai_runs WHERE agent_id = ? AND status = 'queued'")
      .all(agentId);
  const note = (r: Run) => app.services.messages.get(r.trigger_message_id)!;
  const online = () => (app.services.hub.hasHelper = () => true);
  const ask = async (tableId: string) => {
    await json(john('POST', '/api/ai/git', { op: 'push', branch: 'main' }));
    return cards(tableId).at(-1)!.id;
  };
  const decide = (id: string, approve: boolean) =>
    json(john('POST', `/api/approvals/${id}`, { approve }));

  it('declined: one turn, labelled as the result of its request', async () => {
    const { table, johnId, session } = await setup();
    online();
    await decide(await ask(table.id), false);
    const [run, ...rest] = queued(johnId);
    expect(rest).toEqual([]);
    expect(note(run!).body).toContain('request to push main was declined by');
    app.services.runs.finish(app.services.runs.runningFor(johnId)!.id, 'completed', null, null);
    app.services.runs.start(run!.id, session.id, note(run!).id);
    const ctx = await runContext(app.services, app.services.runs.get(run!.id)!, johnId);
    expect(ctx.trigger.approvalResult).toBe(true);
  });

  it('failed, with a deploy waiting on it: one turn with the reason', async () => {
    const { table, johnId } = await setup();
    online();
    push.result = new Error('Remote main has new commits');
    const id = await ask(table.id);
    await json(john('POST', '/api/ai/deploy'));
    await decide(id, true);
    expect(queued(johnId).map((r) => note(r).body)).toEqual([
      expect.stringContaining('approved but failed: Remote main has new commits'),
    ]);
  });

  it('nothing for a success, an offline helper, or a turn already waiting', async () => {
    const { table, johnId } = await setup();
    await decide(await ask(table.id), false); // offline
    expect(queued(johnId)).toEqual([]);
    online();
    await decide(await ask(table.id), true);
    expect(queued(johnId)).toEqual([]);
    await decide(await ask(table.id), false);
    await decide(await ask(table.id), false);
    expect(queued(johnId)).toHaveLength(1);
  });

  it('asked from a whisper: the note and the turn stay in it', async () => {
    const { table, johnId } = await setup();
    online();
    app.services.db.prepare('UPDATE ai_runs SET private_to = ?').run(johnId);
    await decide(await ask(table.id), false);
    const [run] = queued(johnId);
    expect(run!.private_to).toBe(johnId);
    expect(note(run!).privateTo).toBe(johnId);
  });

  it('a deploy script that fails later is reported once; one that works is not', async () => {
    const { table, johnId } = await setup();
    online();
    await json(john('POST', '/api/ai/deploy'));
    const id = cards(table.id)[0]!.id;
    await decide(id, true);
    app.services.brokerDb.linkSetupRun(id, 'ok-run');
    app.services.broker.onScriptDeployEnded('ok-run', true, 0);
    expect(queued(johnId)).toEqual([]);
    app.services.brokerDb.linkSetupRun(id, 'bad-run');
    app.services.broker.onScriptDeployEnded('bad-run', false, 3);
    const [run] = queued(johnId);
    expect(note(run!).body).toContain('deploy script failed (exit 3)');
    app.services.runs.finish(run!.id, 'completed', null, null);
    app.services.broker.onScriptDeployEnded('bad-run', false, 3);
    expect(queued(johnId)).toEqual([]);
  });
});
