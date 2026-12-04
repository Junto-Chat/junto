import type { Me } from '@junto/shared';
import { formatMention, type Message, type Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

// ADR 0039: at a table where AIs always reply, the author's AI answers untagged messages once they pause.
let app: FastifyInstance;
let base: string;
const j = as(JOHN);
const s = as(STEF);
const api = async <T>(req: ReturnType<typeof j>) => (await app.inject(req)).json<T>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  app = await makeApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterEach(async () => app.close());

async function helper(user: Record<string, string>) {
  const ws = new WebSocket(`ws://${base}/ws?client=helper`, { headers: { ...user, host: HOST } });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(
    JSON.stringify({
      type: 'helper.hello',
      payload: {
        version: '0.0.0',
        sshAlias: 'junto-dev-ws',
        claudeOk: true,
        claudeVersion: '2.1.330',
        sshOk: true,
      },
      ts: Date.now(),
    }),
  );
  await wait(50);
  return ws;
}

async function setup(aiReplies: 'tagged' | 'always') {
  const me = await api<Me>(j('GET', '/api/me'));
  const stef = await api<Me>(s('GET', '/api/me'));
  const table = await api<Table>(j('POST', '/api/tables', { name: `Auto ${aiReplies}` }));
  await app.inject(j('PATCH', `/api/tables/${table.id}`, { aiReplies }));
  const ws = await helper(JOHN);
  const say = (body: string, extra: object = {}, who = j) =>
    api<Message>(who('POST', `/api/tables/${table.id}/messages`, { body, ...extra }));
  const runs = () =>
    app.services.db
      .prepare('SELECT * FROM ai_runs WHERE table_id = ? ORDER BY id')
      .all(table.id) as { trigger_message_id: string; owner_id: string }[];
  return { me, stef, table, ws, say, runs };
}

describe('AI replies without a tag (ADR 0039)', { timeout: 20_000 }, () => {
  it('only when tagged by default', async () => {
    const t = await setup('tagged');
    await t.say('hello there');
    await wait(3400);
    expect(t.runs()).toHaveLength(0);
    t.ws.close();
  });

  it('waits for a pause, then answers a burst of messages with one run', async () => {
    const t = await setup('always');
    expect(app.services.tables.getFor(t.table.id, t.me.id)?.aiReplies).toBe('always');
    await t.say('first thought');
    await wait(1500);
    const second = await t.say('second thought');
    await wait(2000);
    expect(t.runs()).toHaveLength(0); // 2 s after the last message: still waiting
    await wait(1400);
    const runs = t.runs();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger_message_id: second.id, owner_id: t.me.id });
    t.ws.close();
  });

  it('keeps waiting while the author types', async () => {
    const t = await setup('always');
    await t.say('let me think');
    await wait(2500);
    app.services.ai.onTyping(t.table.id, t.me.id);
    await wait(1500); // 4 s after the message, 1.5 s after typing
    expect(t.runs()).toHaveLength(0);
    await wait(3000);
    expect(t.runs()).toHaveLength(1);
    t.ws.close();
  });

  it('skips messages to people: a mention, a reply to someone, or switched off', async () => {
    const t = await setup('always');
    await t.say(`${formatMention('user', t.stef.id)} what do you think?`);
    const stefs = await t.say('I like it', {}, s);
    await t.say('agreed', { replyTo: stefs.id });
    await t.say('just a note', { noAi: true });
    await wait(3400);
    expect(t.runs()).toHaveLength(0);
    // Mentioning yourself is not talking to someone else.
    await t.say(`${formatMention('user', t.me.id)} reminder to self`);
    await wait(3400);
    expect(t.runs()).toHaveLength(1);
    t.ws.close();
  });

  it("a tag answers now, and other people's untagged messages never start your AI", async () => {
    const t = await setup('always');
    await t.say('context first');
    await t.say(`${formatMention('ai', t.me.id)} go`);
    await t.say('stef here', {}, s); // Stef has no helper; and it's not John's message
    await wait(3400);
    expect(t.runs()).toHaveLength(1); // only the tag's run
    t.ws.close();
  });
});
