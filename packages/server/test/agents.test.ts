import {
  formatMention,
  MyAgentList,
  ServerToHelper,
  type Me,
  type Message,
  type MyAgent,
  type Table,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

// ADR 0045: a person can have several agents; each has its own runs and sessions.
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
  const events: ServerToHelper[] = [];
  ws.on('message', (d) =>
    events.push(ServerToHelper.parse(JSON.parse((d as Buffer).toString('utf8')))),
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
    maxParallel: 3,
    providers: [{ id: 'claude', ok: true, version: '2.1.330' }],
  });
  const next = async () => {
    for (let i = 0; i < 100; i++) {
      const k = events.findIndex((e) => e.type === 'ai.run.requested');
      if (k >= 0)
        return events.splice(k, 1)[0] as Extract<ServerToHelper, { type: 'ai.run.requested' }>;
      await wait(20);
    }
    throw new Error('no run');
  };
  const finish = async (runId: string) => {
    send('ai.run.started', { runId });
    send('ai.run.completed', { runId, text: 'ok', claudeSessionId: `c-${runId}` });
    for (let i = 0; i < 100 && app.services.runs.get(runId)?.status !== 'completed'; i++)
      await wait(20);
  };
  return { ws, next, finish };
}

describe('agents', () => {
  it('everyone starts with one, their first, sharing their id', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const mine = MyAgentList.parse(await api(j('GET', '/api/me/agents'))).agents;
    expect(mine).toEqual([
      {
        id: me.id,
        ownerId: me.id,
        name: me.aiName,
        avatar: null,
        provider: 'claude',
        character: '',
        model: null,
        effort: null,
        auth: null,
      },
    ]);
  });

  it('a second agent runs on its own session; others can only notify you', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Agents' }));
    const bob = await api<MyAgent>(
      j('POST', '/api/me/agents', {
        name: 'bob',
        provider: 'claude',
        character: 'terse',
        model: 'sonnet',
        effort: 'high',
      }),
    );
    expect(bob).toMatchObject({
      ownerId: me.id,
      name: 'Bob',
      provider: 'claude',
      character: 'terse',
      model: 'sonnet',
      effort: 'high',
    });
    const all = await api<{ agents: { id: string; character?: string }[] }>(
      s('GET', '/api/agents'),
    );
    expect(all.agents.map((a) => a.id)).toContain(bob.id);
    expect(all.agents.find((a) => a.id === bob.id)).not.toHaveProperty('character');
    expect(all.agents.find((a) => a.id === bob.id)).not.toHaveProperty('model');
    expect(all.agents.find((a) => a.id === bob.id)).not.toHaveProperty('effort');

    const h = await helper(JOHN);
    const say = (who: typeof j, body: string) =>
      api<Message>(who('POST', `/api/tables/${table.id}/messages`, { body }));
    await say(j, `${formatMention('ai', me.id)} first`);
    const r1 = await h.next();
    await h.finish(r1.payload.runId);
    await say(j, `${formatMention('ai', bob.id)} second`);
    const r2 = await h.next();
    expect(r2.payload).toMatchObject({
      agentId: bob.id,
      provider: 'claude',
      model: 'sonnet',
      effort: 'high',
    });
    expect(r2.payload.sessionId).not.toBe(r1.payload.sessionId); // its own session
    const ctx = await api<{ owner: { aiName: string; character: string | null } }>(
      j('GET', `/api/runs/${r2.payload.runId}/context`),
    );
    expect(ctx.owner).toMatchObject({ aiName: 'Bob', character: 'terse' });
    await h.finish(r2.payload.runId);
    const reply = app.services.messages
      .page(table.id, undefined, 50)
      .messages.find((m) => m.runId === r2.payload.runId && m.kind === 'ai');
    expect(reply?.aiAgentId).toBe(bob.id);

    // Stef tagging John's second agent only notifies John.
    await say(s, `${formatMention('ai', bob.id)} hi`);
    const last = app.services.messages.page(table.id, undefined, 50).messages.at(-1);
    expect(last?.body).toBe('Only John can run Bob.');
    h.ws.close();
  });

  it('validates model effort and clears the old choice when the provider changes', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const url = `/api/me/agents/${me.id}`;
    const patch = (body: object) => j('PATCH', url, body);
    expect((await app.inject(patch({ model: '--help' }))).statusCode).toBe(400);
    expect(
      (
        await app.inject(
          patch({ provider: 'gemini', model: 'gemini-3-pro-preview', effort: 'medium' }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      await api(patch({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' })),
    ).toMatchObject({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
    expect(await api(patch({ name: 'Manny' }))).toMatchObject({
      model: 'gpt-6.2-sol',
      effort: 'high',
    });
    expect(await api(patch({ provider: 'claude' }))).toMatchObject({ model: null, effort: null });
  });

  it("keeps each AI's subscription-or-key choice; DeepSeek and OpenRouter only take keys (ADR 0050)", async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const patch = (body: object) => j('PATCH', `/api/me/agents/${me.id}`, body);
    expect(await api(patch({ auth: 'apiKey' }))).toMatchObject({
      provider: 'claude',
      auth: 'apiKey',
    });
    expect(await api(patch({ auth: 'subscription' }))).toMatchObject({ auth: 'subscription' });
    expect(await api(patch({ provider: 'deepseek', auth: 'subscription' }))).toMatchObject({
      provider: 'deepseek',
      auth: 'apiKey',
    });
    expect(await api(patch({ provider: 'ollama', model: 'qwen3:8b' }))).toMatchObject({
      auth: null,
      model: 'qwen3:8b',
    });
    expect(
      (await app.inject(patch({ provider: 'openrouter', model: 'no-slash' }))).statusCode,
    ).toBe(400);
    expect(await api(patch({ provider: 'openrouter', model: 'openai/gpt-image-2' }))).toMatchObject(
      {
        auth: 'apiKey',
      },
    );
  });

  it('your main agent per table answers whispers; only your own agents can be chosen', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Main' }));
    const bob = await api<MyAgent>(
      j('POST', '/api/me/agents', { name: 'Bob', provider: 'claude' }),
    );
    const stefsAgent = (await api<{ agents: MyAgent[] }>(s('GET', '/api/me/agents'))).agents[0]!;
    const main = `/api/tables/${table.id}/main-agent`;
    expect((await app.inject(j('PUT', main, { agentId: stefsAgent.id }))).statusCode).toBe(404);
    expect((await app.inject(j('PUT', main, { agentId: bob.id }))).statusCode).toBe(200);
    const t = (await api<{ tables: Table[] }>(j('GET', '/api/tables'))).tables.find(
      (x) => x.id === table.id,
    );
    expect(t?.myMainAgentId).toBe(bob.id);
    const h = await helper(JOHN);
    await app.inject(j('POST', `/api/tables/${table.id}/whispers`, { body: 'psst' }));
    const r = await h.next();
    expect(r.payload.agentId).toBe(bob.id);
    expect(me.id).not.toBe(bob.id);
    h.ws.close();
  });

  it('a tagged whisper runs only the selected active agents and keeps their replies private', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Tagged whispers' }));
    const bob = await api<MyAgent>(
      j('POST', '/api/me/agents', { name: 'Bob', provider: 'claude' }),
    );
    const pat = await api<MyAgent>(
      j('POST', '/api/me/agents', { name: 'Pat', provider: 'claude' }),
    );
    const stef = await api<Me>(s('GET', '/api/me'));
    const url = `/api/tables/${table.id}/whispers`;
    const whisper = (body: string) => j('POST', url, { body });
    const tag = (id: string) => formatMention('ai', id);
    const h = await helper(JOHN);
    try {
      const message = await api<Message>(
        whisper(`${tag(bob.id)} ${tag(pat.id)} ${tag(bob.id)} psst`),
      );
      expect(message.privateTo).toBe(me.id);
      const runs = [await h.next(), await h.next()];
      expect(runs.map((run) => run.payload.agentId).sort()).toEqual([bob.id, pat.id].sort());
      for (const { payload } of runs) {
        expect(payload.triggerMessageId).toBe(message.id);
        await h.finish(payload.runId);
      }
      expect(app.services.runs.runningAll(me.id)).toEqual([]);
      expect(app.services.runs.oldestQueued(me.id)).toBeUndefined();
      expect(app.services.messages.page(table.id, undefined, 50).messages).toEqual([]);
      expect(await api(s('GET', url))).toMatchObject({ messages: [] });
      const history = () => app.services.messages.whispers(table.id, me.id, undefined, 50).messages;
      const beforeInvalidMentions = history();
      expect(beforeInvalidMentions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ aiAgentId: bob.id, privateTo: me.id, body: 'ok' }),
          expect.objectContaining({ aiAgentId: pat.id, privateTo: me.id, body: 'ok' }),
        ]),
      );

      expect((await app.inject(whisper(`${tag(bob.id)} ${tag(stef.id)} psst`))).statusCode).toBe(
        400,
      );
      expect((await app.inject(j('DELETE', `/api/me/agents/${pat.id}`))).statusCode).toBe(200);
      expect((await app.inject(whisper(`${tag(pat.id)} psst`))).statusCode).toBe(400);
      expect(history()).toEqual(beforeInvalidMentions);
    } finally {
      h.ws.close();
    }
  });

  it("lists the coding agents your helper can run, while it's connected", async () => {
    expect(MyAgentList.parse(await api(j('GET', '/api/me/agents'))).providers).toEqual([]);
    const h = await helper(JOHN);
    await wait(50);
    expect(MyAgentList.parse(await api(j('GET', '/api/me/agents'))).providers).toEqual([
      { id: 'claude', ok: true, version: '2.1.330' },
    ]);
    h.ws.close();
  });

  it('caps the count; the first agent stays; renaming it in Profile renames the agent', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push(
        (await api<MyAgent>(j('POST', '/api/me/agents', { name: `A${i}`, provider: 'claude' }))).id,
      );
    expect(
      (await app.inject(j('POST', '/api/me/agents', { name: 'Six', provider: 'claude' })))
        .statusCode,
    ).toBe(400);
    expect((await app.inject(j('DELETE', `/api/me/agents/${me.id}`))).statusCode).toBe(400);
    expect((await app.inject(s('DELETE', `/api/me/agents/${ids[0]}`))).statusCode).toBe(404);
    expect((await app.inject(j('DELETE', `/api/me/agents/${ids[0]}`))).statusCode).toBe(200);
    await app.inject(j('PATCH', '/api/me', { aiName: 'Sid' }));
    const mine = MyAgentList.parse(await api(j('GET', '/api/me/agents'))).agents;
    expect(mine[0]).toMatchObject({ id: me.id, name: 'Sid' });
    expect(mine).toHaveLength(4);
  });
});
