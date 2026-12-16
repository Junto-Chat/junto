import type { Message, Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp } from './helpers';

// ADR 0055: an AI opens a pull request through the broker, as its owner.
let app: FastifyInstance;
afterEach(async () => app.close());
const john = as(JOHN);
const TOKEN = 'gho_secret';
const PR = { branch: 'sid/x', title: 'Add x', body: '- one\n- two' };

type Call = { url: string; method?: string; auth: string | null; body: unknown };

/** John's AI mid-turn at a table with a GitHub remote; GitHub gives one scripted answer. */
async function setup(status: number, reply: object, midTurn = true) {
  const calls: Call[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      auth: new Headers(init.headers).get('authorization'),
      body: init.body ? JSON.parse(init.body as string) : null,
      ...(init.method === 'POST' ? {} : { method: init.method }),
    });
    return Promise.resolve(new Response(JSON.stringify(reply), { status }));
  }) as unknown as typeof fetch;
  app = await makeApp({ fetch: fetchImpl }, (a) => {
    a.services.github.token = () => Promise.resolve(TOKEN);
  });
  const { tables, runs } = app.services;
  const table = (await app.inject(john('POST', '/api/tables', { name: 'app' }))).json<Table>();
  for (let i = 0; i < 200 && tables.get(table.id)?.repo_status !== 'ready'; i++)
    await new Promise((r) => setTimeout(r, 10));
  app.services.db
    .prepare('UPDATE tables SET remote_url = ? WHERE id = ?')
    .run('https://github.com/acme/app.git', table.id);
  if (midTurn) {
    const me = (await app.inject(john('GET', '/api/me'))).json<{ id: string }>();
    const m = (
      await app.inject(john('POST', `/api/tables/${table.id}/messages`, { body: 'hi' }))
    ).json<Message>();
    const run = runs.create({ tableId: table.id, ownerId: me.id, triggerMessageId: m.id });
    runs.start(run.id, 'sess', m.id);
  }
  const bodies = () =>
    app.services.messages.page(table.id, undefined, 50).messages.map((m) => m.body);
  return { calls, bodies };
}
const open = (body: object) => app.inject(john('POST', '/api/ai/pull-request', body));
const edit = (body: object) => app.inject(john('POST', '/api/ai/pull-request/edit', body));

describe('AI pull requests', () => {
  it('opens one into the default branch with the owner’s token and posts the link', async () => {
    const url = 'https://github.com/acme/app/pull/12';
    const { calls, bodies } = await setup(201, { number: 12, html_url: url });
    const r = await open(PR);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ status: 'done', message: `Opened pull request #12: ${url}` });
    expect(calls).toEqual([
      {
        url: 'https://api.github.com/repos/acme/app/pulls',
        auth: `Bearer ${TOKEN}`,
        body: { head: 'sid/x', base: 'main', title: 'Add x', body: '- one\n- two' },
      },
    ]);
    expect(bodies().some((b) => b.includes('opened pull request #12') && b.includes(url))).toBe(
      true,
    );
  });

  it('refuses without a running turn, from the default branch, and with a bad title or branch', async () => {
    const { calls } = await setup(201, {}, false);
    expect((await open(PR)).statusCode).toBe(409);
    await app.close();
    const second = await setup(201, {});
    for (const bad of [{ branch: 'main' }, { branch: 'a..b' }, { title: ' ' }, { title: 'a\nb' }])
      expect((await open({ ...PR, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    expect([...calls, ...second.calls]).toHaveLength(0);
  });

  it.each([
    [422, { errors: [{ field: 'head', code: 'invalid' }] }, 400, 'Push it first'],
    [422, { errors: [{ message: 'A pull request already exists' }] }, 400, 'already exists'],
    [403, { message: 'Resource not accessible' }, 502, 'Resource not accessible'],
    [401, { message: 'Bad credentials' }, 401, 'Reconnect GitHub'],
  ])('explains GitHub’s %i', async (status, reply, code, text) => {
    const { bodies } = await setup(status, reply);
    const r = await open(PR);
    expect(r.statusCode).toBe(code);
    expect(r.body).toContain(text);
    expect(r.body).not.toContain(TOKEN);
    expect(bodies().some((b) => b.includes('opened pull request'))).toBe(false);
  });

  it('edits the title, keeps the body unless given, and posts the link', async () => {
    const url = 'https://github.com/acme/app/pull/12';
    const { calls, bodies } = await setup(200, { number: 12, html_url: url });
    expect((await edit({ number: 12, title: 'New' })).statusCode).toBe(200);
    expect((await edit({ number: 12, title: 'New', body: '' })).statusCode).toBe(200);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['PATCH', 'https://api.github.com/repos/acme/app/pulls/12', { title: 'New' }],
      ['PATCH', 'https://api.github.com/repos/acme/app/pulls/12', { title: 'New', body: '' }],
    ]);
    expect(bodies().some((b) => b.includes('edited pull request #12'))).toBe(true);
  });

  it('shows the current text when given only a number, without posting', async () => {
    const { calls, bodies } = await setup(200, {
      number: 12,
      html_url: 'https://github.com/acme/app/pull/12',
      title: 'Old',
      body: 'old text',
    });
    const r = await edit({ number: 12 });
    expect(r.json<{ message: string }>().message).toContain(
      'Title: Old\n\nold text\n\nTo change it:',
    );
    expect(calls[0]?.method).toBe('GET');
    expect(bodies().some((b) => b.includes('pull request #12'))).toBe(false);
  });

  it('explains a missing pull request', async () => {
    await setup(404, { message: 'Not Found' });
    const r = await edit({ number: 99, title: 'x' });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('No pull request #99');
  });
});
