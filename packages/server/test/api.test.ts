import type { Message, Table } from '@junto/shared';
import { formatMention, LIMITS, Me, MessagePage, TableList, UserList } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp, STEF } from './helpers';

let app: FastifyInstance;
const john = as(JOHN);
const stef = as(STEF);
beforeEach(async () => (app = await makeApp()));
afterEach(async () => app.close());

const json = async <T>(req: ReturnType<typeof john>, status = 200): Promise<T> => {
  const res = await app.inject(req);
  expect(res.statusCode, res.body).toBe(status);
  return res.json<T>();
};
const createTable = (name: string) => json<Table>(john('POST', '/api/tables', { name }), 201);
const post = (tableId: string, body: string, who = john, extra: object = {}) =>
  json<Message>(who('POST', `/api/tables/${tableId}/messages`, { body, ...extra }), 201);

describe('users', () => {
  it('upserts on first request with defaults, and reports the host', async () => {
    const me = Me.parse(await json(john('GET', '/api/me')));
    expect(me).toMatchObject({
      login: 'john@example.com',
      displayName: 'John',
      aiName: "John's Claude",
      gitName: 'John',
      gitEmail: 'john@example.com',
      isHost: true,
    });
    expect((await json<Me>(stef('GET', '/api/me'))).isHost).toBe(false);
    // Same user on the next request.
    expect((await json<Me>(john('GET', '/api/me'))).id).toBe(me.id);
  });

  it('PATCH /api/me updates, and the header name no longer overrides it', async () => {
    await json(john('PATCH', '/api/me', { displayName: 'Johnny', aiName: 'JB' }));
    const me = await json<Me>(john('GET', '/api/me'));
    expect(me).toMatchObject({ displayName: 'Johnny', aiName: 'JB' });
    expect((await app.inject(john('PATCH', '/api/me', { gitEmail: 'nope' }))).statusCode).toBe(400);
  });

  it('PATCH /api/me starts the AI name with a capital letter', async () => {
    expect((await json<Me>(john('PATCH', '/api/me', { aiName: 'chanice' }))).aiName).toBe(
      'Chanice',
    );
    expect((await json<Me>(john('PATCH', '/api/me', { aiName: 'éva bot' }))).aiName).toBe(
      'Éva bot',
    );
    expect((await json<Me>(john('PATCH', '/api/me', { aiName: 'JB' }))).aiName).toBe('JB');
  });

  it('PATCH /api/me sets and clears the AI avatar preset, and GET /api/users shows it', async () => {
    expect((await json<Me>(john('GET', '/api/me'))).aiAvatar).toBeNull();
    expect(await json<Me>(john('PATCH', '/api/me', { aiAvatar: 'owl' }))).toMatchObject({
      aiAvatar: 'owl',
    });
    const { users } = UserList.parse(await json(john('GET', '/api/users')));
    expect(users.some((u) => u.aiAvatar === 'owl')).toBe(true);
    expect(
      (await app.inject(john('PATCH', '/api/me', { aiAvatar: 'https://evil/x.png' }))).statusCode,
    ).toBe(400);
    expect((await json<Me>(john('PATCH', '/api/me', { aiAvatar: null }))).aiAvatar).toBeNull();
  });

  it('GET /api/users lists everyone without logins', async () => {
    await json(stef('GET', '/api/me'));
    const { users } = UserList.parse(await json(john('GET', '/api/users')));
    expect(users.map((u) => u.displayName).sort()).toEqual(['John', 'Stef']);
    expect(JSON.stringify(users)).not.toContain('@example.com');
  });
});

describe('tables', () => {
  it('creates tables with unique, safe slugs', async () => {
    const a = await createTable('My Table!');
    const b = await createTable('my table');
    const c = await createTable('../../etc');
    const d = await createTable('Ünïcödé café');
    const e = await createTable('🔥🔥');
    expect([a.slug, b.slug, c.slug, d.slug, e.slug]).toEqual([
      'my-table',
      'my-table-2',
      'etc',
      'unicode-cafe',
      'table',
    ]);
    expect(a.repoPath).toBe(`${app.services.config.workspaceDir}/my-table`);
    expect(a.repoStatus).toBe('ready');
    expect(a.defaultBranch).toBe('main');
    const long = await createTable('x'.repeat(100));
    const long2 = await createTable('x'.repeat(100));
    expect(long.slug).toHaveLength(40);
    expect(long2.slug).toMatch(/^x{38}-2$/);
  });

  it('renames without changing the slug, archives, and sets retention', async () => {
    const table = await createTable('Alpha');
    const renamed = await json<Table>(
      john('PATCH', `/api/tables/${table.id}`, { name: 'Beta', retentionDays: 7 }),
    );
    expect(renamed).toMatchObject({ name: 'Beta', slug: 'alpha', retentionDays: 7 });
    await json(john('PATCH', `/api/tables/${table.id}`, { archived: true }));
    expect(TableList.parse(await json(stef('GET', '/api/tables'))).tables).toHaveLength(0);
    const all = await json<{ tables: Table[] }>(stef('GET', '/api/tables?includeArchived=true'));
    expect(all.tables[0]).toMatchObject({ archived: true });
    const cleared = await json<Table>(
      john('PATCH', `/api/tables/${table.id}`, { retentionDays: null }),
    );
    expect(cleared.retentionDays).toBeNull();
  });

  it('sets and clears a table icon, and rejects non-image icons (ADR 0041)', async () => {
    const table = await createTable('Iconic');
    expect(table.icon).toBeNull();
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect((await json<Table>(john('PATCH', `/api/tables/${table.id}`, { icon: png }))).icon).toBe(
      png,
    );
    const listed = await json<{ tables: Table[] }>(stef('GET', '/api/tables'));
    expect(listed.tables.find((t) => t.id === table.id)?.icon).toBe(png);
    expect(
      (await app.inject(john('PATCH', `/api/tables/${table.id}`, { icon: 'https://evil/x.png' })))
        .statusCode,
    ).toBe(400);
    expect(
      (await json<Table>(john('PATCH', `/api/tables/${table.id}`, { icon: null }))).icon,
    ).toBeNull();
  });

  it('404s an unknown table and 400s a bad id', async () => {
    expect(
      (await app.inject(john('PATCH', '/api/tables/01JD0000000000000000000000', { name: 'x' })))
        .statusCode,
    ).toBe(404);
    expect((await app.inject(john('PATCH', '/api/tables/nope', { name: 'x' }))).statusCode).toBe(
      400,
    );
  });

  it('rejects an empty name', async () => {
    expect((await app.inject(john('POST', '/api/tables', { name: '  ' }))).statusCode).toBe(400);
  });
});

describe('messages', () => {
  it('posts, trims, and pages oldest → newest', async () => {
    const table = await createTable('chat');
    for (let i = 0; i < 7; i++) await post(table.id, ` m${i} `);
    const first = MessagePage.parse(
      await json(john('GET', `/api/tables/${table.id}/messages?limit=3`)),
    );
    expect(first.messages.map((m) => m.body)).toEqual(['m4', 'm5', 'm6']);
    expect(first.hasMore).toBe(true);
    const older = await json<MessagePage>(
      john('GET', `/api/tables/${table.id}/messages?limit=3&before=${first.messages[0]!.id}`),
    );
    expect(older.messages.map((m) => m.body)).toEqual(['m1', 'm2', 'm3']);
    const oldest = await json<MessagePage>(
      john('GET', `/api/tables/${table.id}/messages?limit=3&before=${older.messages[0]!.id}`),
    );
    expect(oldest).toMatchObject({ hasMore: false });
    expect(oldest.messages.map((m) => m.body)).toEqual(['m0']);
  });

  it('rejects empty, oversized and archived-table messages', async () => {
    const table = await createTable('chat');
    const url = `/api/tables/${table.id}/messages`;
    expect((await app.inject(john('POST', url, { body: ' ' }))).statusCode).toBe(400);
    expect(
      (await app.inject(john('POST', url, { body: 'a'.repeat(LIMITS.messageBodyBytes + 1) })))
        .statusCode,
    ).toBe(400);
    await json(john('PATCH', `/api/tables/${table.id}`, { archived: true }));
    expect((await app.inject(john('POST', url, { body: 'hi' }))).statusCode).toBe(409);
  });

  it('replies must point into the same table', async () => {
    const a = await createTable('a');
    const b = await createTable('b');
    const parent = await post(a.id, 'parent');
    expect((await post(a.id, 'child', john, { replyTo: parent.id })).replyTo).toBe(parent.id);
    const res = await app.inject(
      john('POST', `/api/tables/${b.id}/messages`, { body: 'x', replyTo: parent.id }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('stores only mentions of real users', async () => {
    const stefMe = await json<Me>(stef('GET', '/api/me'));
    const table = await createTable('m');
    const ghost = '01JD0000000000000000000000';
    const msg = await post(
      table.id,
      `hey ${formatMention('user', stefMe.id)} and ${formatMention('ai', ghost)}`,
    );
    expect(msg.meta).toEqual({ mentions: [{ kind: 'user', userId: stefMe.id }] });
  });
});

describe('unread', () => {
  it('counts others’ messages since the marker and flags mentions', async () => {
    const johnMe = await json<Me>(john('GET', '/api/me'));
    const table = await createTable('u');
    await post(table.id, 'mine');
    const tableFor = async (who: typeof john) =>
      (await json<TableList>(who('GET', '/api/tables'))).tables.find((r) => r.id === table.id)!;
    expect(await tableFor(john)).toMatchObject({ unreadCount: 0, hasUnreadMention: false });

    await post(table.id, 'from stef', stef);
    await post(table.id, `ping ${formatMention('ai', johnMe.id)}`, stef);
    // 2 from Stef + the "Only John can run John's Claude" note (it mentions John).
    expect(await tableFor(john)).toMatchObject({ unreadCount: 3, hasUnreadMention: true });
    // Posting marks everything before it read; only the system note after Stef's post is unread.
    expect((await tableFor(stef)).unreadCount).toBe(1);

    const newest = app.services.messages.page(table.id, undefined, 1).messages[0]!;
    app.services.members.markRead(table.id, johnMe.id, newest.id);
    expect(await tableFor(john)).toMatchObject({
      unreadCount: 0,
      hasUnreadMention: false,
      lastReadMessageId: newest.id,
    });
    // Older markers are ignored.
    app.services.members.markRead(table.id, johnMe.id, '01JD0000000000000000000000');
    expect((await tableFor(john)).lastReadMessageId).toBe(newest.id);
  });
});
