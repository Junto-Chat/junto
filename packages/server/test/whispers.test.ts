import {
  formatMention,
  RunContext,
  ServerToHelper,
  type Me,
  type Message,
  type MessagePage,
  type Table,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

// ADR 0034: whispers are private between a person and their own AI. The guarantee under test:
// nobody else sees them, live or in history, and no other AI ever gets them in its context.
let app: FastifyInstance;
let base: string;
const j = as(JOHN);
const s = as(STEF);
const api = async <T>(req: ReturnType<typeof j>) => (await app.inject(req)).json<T>();

beforeEach(async () => {
  app = await makeApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  base = typeof addr === 'object' && addr ? `127.0.0.1:${addr.port}` : '';
});
afterEach(async () => app.close());

async function socket(user: Record<string, string>, client: 'web' | 'helper') {
  const ws = new WebSocket(`ws://${base}/ws?client=${client}`, {
    headers: { ...user, host: HOST, origin: `https://${HOST}` },
  });
  const events: { type: string; payload: unknown }[] = [];
  ws.on('message', (d) =>
    events.push(JSON.parse((d as Buffer).toString('utf8')) as { type: string; payload: unknown }),
  );
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const send = (type: string, payload: object) =>
    ws.send(JSON.stringify({ type, payload, ts: Date.now() }));
  if (client === 'helper')
    send('helper.hello', {
      version: '0.0.0',
      sshAlias: 'junto-dev-ws',
      claudeOk: true,
      claudeVersion: '2.1.330',
      sshOk: true,
    });
  const nextRun = async () => {
    for (let i = 0; i < 150; i++) {
      const k = events.findIndex((e) => e.type === 'ai.run.requested');
      if (k >= 0)
        return ServerToHelper.parse(events.splice(k, 1)[0]) as Extract<
          ServerToHelper,
          { type: 'ai.run.requested' }
        >;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('no run requested');
  };
  return { ws, events, send, nextRun };
}
const until = async (f: () => boolean) => {
  for (let i = 0; i < 150 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(f()).toBe(true);
};
const SECRET = 'the launch date is 3 March';
const mentionsSecret = (x: unknown) => JSON.stringify(x).includes('3 March');

let johnMe: Me;
let stefMe: Me;
let table: Table;
beforeEach(async () => {
  johnMe = await api<Me>(j('GET', '/api/me'));
  stefMe = await api<Me>(s('GET', '/api/me'));
  table = await api<Table>(j('POST', '/api/tables', { name: 'whispers' }));
});

describe('whispers', () => {
  it('only the whisperer and their own AI ever see a whisper', async () => {
    const johnWeb = await socket(JOHN, 'web');
    const stefWeb = await socket(STEF, 'web');
    const johnAi = await socket(JOHN, 'helper');
    const stefAi = await socket(STEF, 'helper');
    await until(
      () =>
        app.services.ai.aiStatus(stefMe.id) === 'idle' &&
        app.services.ai.aiStatus(johnMe.id) === 'idle',
    );

    // Stef's AI has had a turn already, so its next context is "everything since then".
    const t0 = await api<Message>(
      s('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', stefMe.id)} hello`,
      }),
    );
    const r0 = await stefAi.nextRun();
    stefAi.send('ai.run.started', { runId: r0.payload.runId });
    stefAi.send('ai.run.completed', {
      runId: r0.payload.runId,
      text: 'hi',
      claudeSessionId: 'stef-1',
    });
    await until(() => app.services.runs.get(r0.payload.runId)?.status === 'completed');
    expect(t0.privateTo).toBeUndefined();

    // John whispers to his AI: it runs, privately.
    const w = await api<Message>(j('POST', `/api/tables/${table.id}/whispers`, { body: SECRET }));
    expect(w.privateTo).toBe(johnMe.id);
    const run = await johnAi.nextRun();
    const ctx = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${run.payload.runId}/context`))).json(),
    );
    expect(ctx.trigger).toMatchObject({ body: SECRET, private: true });
    johnAi.send('ai.run.started', { runId: run.payload.runId });
    johnAi.send('ai.run.completed', {
      runId: run.payload.runId,
      text: 'Noted: 3 March.',
      claudeSessionId: 'john-1',
    });
    await until(() => app.services.runs.get(run.payload.runId)?.status === 'completed');

    // History: not in the table for anyone; in John's whispers only.
    const stefPage = await api<MessagePage>(s('GET', `/api/tables/${table.id}/messages`));
    const johnPage = await api<MessagePage>(j('GET', `/api/tables/${table.id}/messages`));
    expect(mentionsSecret(stefPage)).toBe(false);
    expect(mentionsSecret(johnPage)).toBe(false);
    expect(
      mentionsSecret(await api<MessagePage>(s('GET', `/api/tables/${table.id}/whispers`))),
    ).toBe(false);
    const johnWhispers = await api<MessagePage>(j('GET', `/api/tables/${table.id}/whispers`));
    expect(johnWhispers.messages.map((m) => [m.kind, m.privateTo])).toEqual([
      ['chat', johnMe.id],
      ['ai', johnMe.id],
    ]);

    // Live: John's browser got it; Stef's never did.
    expect(mentionsSecret(johnWeb.events)).toBe(true);
    expect(mentionsSecret(stefWeb.events)).toBe(false);

    // Stef's AI's next turn: nothing of the whisper in its context.
    await api(
      s('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', stefMe.id)} anything new?`,
      }),
    );
    const r1 = await stefAi.nextRun();
    const stefCtx = (
      await app.inject(s('GET', `/api/runs/${r1.payload.runId}/context`))
    ).json<unknown>();
    expect(mentionsSecret(stefCtx)).toBe(false);
    for (const c of [johnWeb, stefWeb, johnAi, stefAi]) c.ws.close();
  });

  it('the "offline" notice for a whisper stays in the whisper, not the table', async () => {
    // No helper connected: the whisper's run fails at once with an offline notice.
    await api<Message>(j('POST', `/api/tables/${table.id}/whispers`, { body: SECRET }));
    const notice = (m: Message) => m.kind === 'system' && m.body.includes('is offline');
    const tablePage = await api<MessagePage>(s('GET', `/api/tables/${table.id}/messages`));
    expect(tablePage.messages.some(notice)).toBe(false);
    expect(
      (await api<MessagePage>(j('GET', `/api/tables/${table.id}/messages`))).messages.some(notice),
    ).toBe(false);
    const mine = await api<MessagePage>(j('GET', `/api/tables/${table.id}/whispers`));
    expect(mine.messages.filter(notice).map((m) => m.privateTo)).toEqual([johnMe.id]);
  });

  it("refuses a public reply to someone else's whisper", async () => {
    const w = await api<Message>(j('POST', `/api/tables/${table.id}/whispers`, { body: SECRET }));
    const r = await app.inject(
      s('POST', `/api/tables/${table.id}/messages`, { body: 'quoting', replyTo: w.id }),
    );
    expect(r.statusCode).toBe(400);
  });

  it('sharing posts the agreed text to the table, publicly, as your AI', async () => {
    const shared = await api<Message>(
      j('POST', `/api/tables/${table.id}/whispers/share`, { text: 'Launch is 3 March.' }),
    );
    expect(shared).toMatchObject({ kind: 'ai', aiOwnerId: johnMe.id, body: 'Launch is 3 March.' });
    expect(shared.privateTo).toBeUndefined();
    const page = await api<MessagePage>(s('GET', `/api/tables/${table.id}/messages`));
    expect(page.messages.some((m) => m.id === shared.id)).toBe(true);
  });
});
