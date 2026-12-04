import {
  formatMention,
  MAX_REACTION_KINDS,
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

// ADR 0042: emoji reactions. A reaction updates the message in place (never a new message or an
// AI turn), respects whisper privacy, and shows up in the reacting table's AIs' next context.
let app: FastifyInstance;
let base: string;
const j = as(JOHN);
const s = as(STEF);
const api = async <T>(req: ReturnType<typeof j>) => (await app.inject(req)).json<T>();
const react = (who: typeof j, id: string, emoji: string, on = true) =>
  app.inject(who('POST', `/api/messages/${id}/reactions`, { emoji, on }));

let johnMe: Me;
let stefMe: Me;
let table: Table;
beforeEach(async () => {
  app = await makeApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  base = typeof addr === 'object' && addr ? `127.0.0.1:${addr.port}` : '';
  johnMe = await api<Me>(j('GET', '/api/me'));
  stefMe = await api<Me>(s('GET', '/api/me'));
  table = await api<Table>(j('POST', '/api/tables', { name: 'reactions' }));
});
afterEach(async () => app.close());

const until = async (f: () => boolean) => {
  for (let i = 0; i < 150 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(f()).toBe(true);
};

async function helper(user: Record<string, string>) {
  const ws = new WebSocket(`ws://${base}/ws?client=helper`, {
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
  send('helper.hello', {
    version: '0.0.0',
    sshAlias: 'junto-dev-ws',
    claudeOk: true,
    claudeVersion: '2.1.330',
    sshOk: true,
  });
  const nextRun = async () => {
    await until(() => events.some((e) => e.type === 'ai.run.requested'));
    const k = events.findIndex((e) => e.type === 'ai.run.requested');
    return ServerToHelper.parse(events.splice(k, 1)[0]) as Extract<
      ServerToHelper,
      { type: 'ai.run.requested' }
    >;
  };
  return { ws, events, send, nextRun };
}

describe('reactions', () => {
  it('adds, groups and removes reactions, in history too', async () => {
    const m = await api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body: 'ship?' }));
    expect((await react(j, m.id, '👍')).json<Message>().reactions).toEqual([
      { emoji: '👍', userIds: [johnMe.id] },
    ]);
    await react(s, m.id, '👍');
    await react(s, m.id, '👍'); // twice is still once
    const both = (await react(s, m.id, '🎉')).json<Message>();
    expect(both.reactions).toEqual([
      { emoji: '👍', userIds: [johnMe.id, stefMe.id] },
      { emoji: '🎉', userIds: [stefMe.id] },
    ]);
    await react(j, m.id, '👍', false);
    const page = await api<MessagePage>(s('GET', `/api/tables/${table.id}/messages`));
    expect(page.messages.find((x) => x.id === m.id)?.reactions).toEqual([
      { emoji: '👍', userIds: [stefMe.id] },
      { emoji: '🎉', userIds: [stefMe.id] },
    ]);
    // Reacting posted nothing new.
    expect(page.messages).toHaveLength(1);
  });

  it('accepts one emoji only, and caps the kinds per message', async () => {
    const m = await api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body: 'x' }));
    for (const bad of ['', 'hi', '<img>', '1', '👍 lol'])
      expect((await react(j, m.id, bad)).statusCode).toBe(400);
    for (const ok of ['❤️', '👍🏽', '🏳️‍🌈', '🇬🇧'])
      expect((await react(j, m.id, ok)).statusCode).toBe(200);
    const pool = [...'😀😃😄😁😆😅🤣😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😝😜🤪🤨'];
    let added = 4;
    for (const e of pool) {
      const r = await react(j, m.id, e);
      if (added < MAX_REACTION_KINDS) {
        expect(r.statusCode).toBe(200);
        added++;
      } else expect(r.statusCode).toBe(400);
    }
    // A kind that's already there can still be joined.
    expect((await react(s, m.id, '❤️')).statusCode).toBe(200);
  });

  it("hides others' whispers and refuses system messages", async () => {
    const w = await api<Message>(j('POST', `/api/tables/${table.id}/whispers`, { body: 'psst' }));
    expect((await react(s, w.id, '👀')).statusCode).toBe(404);
    expect((await react(j, w.id, '👀')).statusCode).toBe(200);
    const system = app.services.messages.create({
      tableId: table.id,
      kind: 'system',
      body: 'setup finished',
    });
    expect((await react(j, system.id, '👍')).statusCode).toBe(400);
    expect((await react(j, '01JD0000000000000000000000', '👍')).statusCode).toBe(404);
  });

  it("never starts an AI turn, and reaches the AI's next context", async () => {
    const ai = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    await api(
      s('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', stefMe.id)} propose a plan`,
      }),
    );
    const r0 = await ai.nextRun();
    ai.send('ai.run.started', { runId: r0.payload.runId });
    ai.send('ai.run.completed', {
      runId: r0.payload.runId,
      text: 'Plan: rename the button.',
      claudeSessionId: 'stef-1',
    });
    await until(() => app.services.runs.get(r0.payload.runId)?.status === 'completed');
    const reply = app.services.runs.get(r0.payload.runId)!.reply_message_id!;

    // Even at a table where AIs reply without a tag, a reaction is not a message.
    await app.inject(j('PATCH', `/api/tables/${table.id}`, { aiReplies: 'always' }));
    expect((await react(s, reply, '✅')).statusCode).toBe(200);
    const secret = await api<Message>(
      j('POST', `/api/tables/${table.id}/whispers`, { body: 'secret plan' }),
    );
    await react(j, secret.id, '🎉');
    await new Promise((r) => setTimeout(r, 200));
    expect(ai.events.some((e) => e.type === 'ai.run.requested')).toBe(false);

    await api(
      s('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', stefMe.id)} go`,
      }),
    );
    const r1 = await ai.nextRun();
    const ctx = RunContext.parse(
      (await app.inject(s('GET', `/api/runs/${r1.payload.runId}/context`))).json(),
    );
    const lines = ctx.messages.filter((m) => m.body.startsWith('reacted'));
    expect(lines.map((m) => [m.authorName, m.body])).toEqual([
      [stefMe.displayName, 'reacted ✅ to your reply "Plan: rename the button."'],
    ]);
    expect(JSON.stringify(ctx)).not.toContain('secret plan');
    ai.ws.close();
  });
});
