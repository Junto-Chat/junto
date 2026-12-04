import { formatMention, ServerToWeb, type Me } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { as, HOST, JOHN, makeApp, ORIGIN, STEF } from './helpers';

let app: FastifyInstance;
let base: string;
beforeEach(async () => {
  app = await makeApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  base = typeof addr === 'object' && addr ? `127.0.0.1:${addr.port}` : '';
});
afterEach(async () => app.close());

/** A connected client that records every validated event it receives. */
async function connect(user: Record<string, string>, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://${base}/ws?client=web`, {
    headers: { ...user, host: HOST, origin: ORIGIN, ...headers },
  });
  const events: ServerToWeb[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (data) => {
    events.push(ServerToWeb.parse(JSON.parse((data as Buffer).toString('utf8')))); // outgoing events are valid
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('unexpected-response', (req, res) => {
      req.destroy();
      reject(new Error(`HTTP ${res.statusCode}`));
    });
    ws.once('error', reject);
  });
  const next = async (
    type: ServerToWeb['type'],
    pred: (e: ServerToWeb) => boolean = () => true,
  ) => {
    for (let i = 0; i < 50; i++) {
      const found = events.find((e) => e.type === type && pred(e));
      if (found) {
        events.splice(events.indexOf(found), 1);
        return found;
      }
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 20);
      });
    }
    throw new Error(`no ${type} event`);
  };
  return { ws, events, next, send: (e: object) => ws.send(JSON.stringify(e)) };
}

const api =
  (user: Record<string, string>) =>
  async (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    (await app.inject(as(user)(method, url, payload))).json<Record<string, unknown>>();

describe('websocket hub', () => {
  it('delivers message.created to every connected user', async () => {
    const table = await api(JOHN)('POST', '/api/tables', { name: 'live' });
    const j = await connect(JOHN);
    const s = await connect(STEF);
    await api(STEF)('POST', `/api/tables/${String(table.id)}/messages`, { body: 'hello' });
    for (const c of [j, s]) {
      const ev = await c.next('message.created');
      expect(ev.type === 'message.created' && ev.payload.message.body).toBe('hello');
      expect(ev.tableId).toBe(table.id);
    }
    j.ws.close();
    s.ws.close();
  });

  it('broadcasts presence when users come and go', async () => {
    const stefMe = (await api(STEF)('GET', '/api/me')) as unknown as Me;
    const j = await connect(JOHN);
    await j.next('presence.updated');
    const s = await connect(STEF);
    const online = await j.next(
      'presence.updated',
      (e) =>
        e.type === 'presence.updated' &&
        e.payload.users.some((u) => u.userId === stefMe.id && u.online),
    );
    expect(online).toBeTruthy();
    s.ws.close();
    await j.next(
      'presence.updated',
      (e) =>
        e.type === 'presence.updated' &&
        e.payload.users.some((u) => u.userId === stefMe.id && !u.online),
    );
    j.ws.close();
  });

  it('relays typing to others only, and ignores junk frames', async () => {
    const table = await api(JOHN)('POST', '/api/tables', { name: 'typing' });
    const johnMe = (await api(JOHN)('GET', '/api/me')) as unknown as Me;
    const j = await connect(JOHN);
    const s = await connect(STEF);
    j.ws.send('not json');
    j.send({ type: 'nope', payload: {}, ts: 1 });
    j.send({ type: 'typing', payload: {}, ts: 1 }); // no tableId
    j.send({ type: 'typing', tableId: table.id, payload: {}, ts: Date.now() });
    const ev = await s.next('typing');
    expect(ev.type === 'typing' && ev.payload.userId).toBe(johnMe.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(j.events.some((e) => e.type === 'typing')).toBe(false);
    j.ws.close();
    s.ws.close();
  });

  it('table.read moves the unread marker', async () => {
    const johnMe = (await api(JOHN)('GET', '/api/me')) as unknown as Me;
    const table = await api(JOHN)('POST', '/api/tables', { name: 'read' });
    const msg = await api(STEF)('POST', `/api/tables/${String(table.id)}/messages`, {
      body: `hi ${formatMention('user', johnMe.id)}`,
    });
    const j = await connect(JOHN);
    j.send({
      type: 'table.read',
      tableId: table.id,
      payload: { lastReadMessageId: msg.id },
      ts: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 50));
    const { tables } = (await api(JOHN)('GET', '/api/tables')) as {
      tables: { unreadCount: number; hasUnreadMention: boolean }[];
    };
    expect(tables[0]).toMatchObject({ unreadCount: 0, hasUnreadMention: false });
    j.ws.close();
  });

  it('refuses unidentified and cross-origin upgrades', async () => {
    await expect(connect({})).rejects.toThrow('401');
    await expect(connect(JOHN, { origin: 'https://evil.example' })).rejects.toThrow('403');
  });

  it('closes the socket after refusing an upgrade (no leaked connections)', async () => {
    const [host, port] = base.split(':');
    const sock = net.connect(Number(port), host);
    let data = '';
    sock.on('data', (d) => (data += String(d)));
    const closed = new Promise<boolean>((r) => sock.on('close', () => r(true)));
    sock.write(
      'GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
    );
    const result = await Promise.race([
      closed,
      new Promise<boolean>((r) => setTimeout(() => r(false), 1000)),
    ]);
    sock.destroy();
    expect(data).toMatch(/^HTTP\/1\.1 401/);
    expect(result).toBe(true);
  });
});
