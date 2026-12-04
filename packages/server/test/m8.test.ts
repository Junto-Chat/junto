import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  formatMention,
  Me,
  type MessagePage,
  type MyAgent,
  TablePorts,
  RunContext,
  ServerSettings,
  ServerToHelper,
  SessionList,
  type Message,
  type Table,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { defaultRoomName } from '../src/room';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

let app: FastifyInstance;
let base: string;
const j = as(JOHN);
const s = as(STEF);
const api = async <T>(req: ReturnType<typeof j>) => (await app.inject(req)).json<T>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (pred()) return;
    await wait(20);
  }
  throw new Error('condition not met');
}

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
  return { ws, send, next };
}

describe('sessions: /compress, /new and resume', () => {
  it('hands off, archives, starts fresh, and the next turn gets the summary', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Sess' }));
    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/compress`))).json<{
        error: string;
      }>().error,
    ).toBe('No session to compress.');

    const h = await helper(JOHN);
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', me.id)} start`,
      }),
    );
    const r1 = await h.next();
    h.send('ai.run.completed', {
      runId: r1.payload.runId,
      text: 'done',
      claudeSessionId: 'claude-A',
    });
    await until(() => app.services.runs.get(r1.payload.runId)?.status === 'completed');
    app.services.messages.create({
      tableId: table.id,
      kind: 'chat',
      privateTo: me.id,
      body: 'private detail',
    });

    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/compress`))).statusCode,
    ).toBe(200);
    const hand = await h.next();
    expect(hand.payload.mode).toBe('handoff');
    expect(hand.payload.sessionId).toBe(r1.payload.sessionId);
    app.services.messages.create({
      tableId: table.id,
      kind: 'chat',
      body: 'post-compression update',
    });
    const handoffContext = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${hand.payload.runId}/context?chatOnly=1`))).json(),
    );
    expect(handoffContext.chatOnly).toBe(true);
    expect(handoffContext.messages.some((m) => m.body === 'done')).toBe(true);
    expect(handoffContext.messages.some((m) => m.body === 'private detail')).toBe(false);
    expect(handoffContext.messages.some((m) => m.body === 'post-compression update')).toBe(false);
    h.send('ai.run.completed', {
      runId: hand.payload.runId,
      text: 'Goal: X. Current state: Y.',
      claudeSessionId: 'claude-A',
    });
    await until(() => app.services.runs.get(hand.payload.runId)?.status === 'completed');

    const msgs = app.services.messages.page(table.id, undefined, 50).messages;
    expect(msgs.find((m) => m.meta?.handoff)).toMatchObject({
      kind: 'system',
      body: "John compressed John's Claude's session: it continues in a new one from this summary.",
      meta: { handoff: { summary: 'Goal: X. Current state: Y.' } },
    });
    const list = SessionList.parse(
      (await app.inject(j('GET', `/api/tables/${table.id}/sessions`))).json(),
    ).sessions;
    expect(list.map((x) => x.status)).toEqual(['active', 'archived']);
    expect(list[1]).toMatchObject({
      handoffSummary: 'Goal: X. Current state: Y.',
      resumable: true,
    });
    expect(
      SessionList.parse((await app.inject(s('GET', `/api/tables/${table.id}/sessions`))).json())
        .sessions,
    ).toEqual([]); // owner's own only

    // Next tag: a new Claude session whose first turn includes the handoff.
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', me.id)} continue`,
      }),
    );
    const r2 = await h.next();
    expect(r2.payload.sessionId).not.toBe(r1.payload.sessionId);
    const ctx = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${r2.payload.runId}/context`))).json(),
    );
    expect(ctx).toMatchObject({
      previousHandoff: 'Goal: X. Current state: Y.',
      session: { claudeSessionId: null, lastSeenMessageId: null },
    });
    const boundedContext = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${r2.payload.runId}/context?chatOnly=1`))).json(),
    );
    expect(boundedContext.previousHandoff).toBe('Goal: X. Current state: Y.');
    expect(boundedContext.messages.map((m) => m.body)).toContain('post-compression update');
    expect(boundedContext.messages.map((m) => m.body)).not.toContain('done');
    expect(boundedContext.messages.map((m) => m.body)).not.toContain(
      boundedContext.previousHandoff,
    );
    h.send('ai.run.completed', {
      runId: r2.payload.runId,
      text: 'ok',
      claudeSessionId: 'claude-B',
    });
    await until(() => app.services.runs.get(r2.payload.runId)?.status === 'completed');

    // Resume the archived one.
    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/${list[1]!.id}/resume`)))
        .statusCode,
    ).toBe(200);
    const after = SessionList.parse(
      (await app.inject(j('GET', `/api/tables/${table.id}/sessions`))).json(),
    ).sessions;
    expect(after.find((x) => x.id === list[1]!.id)?.status).toBe('active');
    expect(after.filter((x) => x.status === 'active')).toHaveLength(1);
    expect(
      (await app.inject(s('POST', `/api/tables/${table.id}/sessions/${list[1]!.id}/resume`)))
        .statusCode,
    ).toBe(404);
    h.ws.close();
  });

  it('compresses only the AI that crossed the threshold, straight after its turn', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const stef = await api<Me>(s('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Compress one' }));
    const other = await api<Table>(j('POST', '/api/tables', { name: 'Separate table' }));
    const reviewer = await api<MyAgent>(
      j('POST', '/api/me/agents', { name: 'Reviewer', provider: 'codex' }),
    );
    const reviewerSession = app.services.sessions.activeOrCreate(table.id, reviewer.id);
    app.services.sessions.setClaudeSession(reviewerSession.id, 'reviewer-thread');
    const foreignSession = app.services.sessions.activeOrCreate(table.id, stef.id);
    app.services.sessions.setClaudeSession(foreignSession.id, 'stef-thread');
    const separate = app.services.sessions.activeOrCreate(other.id, me.id);
    app.services.sessions.setClaudeSession(separate.id, 'other-thread');
    const h = await helper(JOHN);
    const say = (body: string) =>
      api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body }));
    const complete = (
      runId: string,
      text: string,
      claudeSessionId: string,
      contextTokens?: number,
    ) => {
      h.send('ai.run.completed', { runId, text, claudeSessionId, usage: { contextTokens } });
      return until(() => app.services.runs.get(runId)?.status === 'completed');
    };
    try {
      await say(`${formatMention('ai', reviewer.id)} review`);
      const lowTurn = await h.next();
      await complete(lowTurn.payload.runId, 'reviewed', 'reviewer-thread', 5_000);
      await say(`${formatMention('ai', me.id)} build`);
      const highTurn = await h.next();
      const waiting = await say(`${formatMention('ai', me.id)} follow-up`);
      await complete(highTurn.payload.runId, 'built', 'primary-thread', 60_000);
      // Queued at once (cache still warm), ahead of the turn that was already waiting.
      const handoff = await h.next();
      expect(handoff.payload).toMatchObject({ mode: 'handoff', agentId: me.id });
      await complete(handoff.payload.runId, 'main summary', 'primary-thread');
      const next = await h.next();
      expect(next.payload).toMatchObject({ mode: 'turn', triggerMessageId: waiting.id });
      await complete(next.payload.runId, 'done', 'fresh-thread', 1_000);
      expect(app.services.sessions.get(reviewerSession.id)?.status).toBe('active');
      expect(app.services.sessions.get(foreignSession.id)?.status).toBe('active');
      expect(app.services.sessions.get(separate.id)?.status).toBe('active');
      const notes = app.services.messages
        .whispers(table.id, me.id, undefined, 50)
        .messages.filter((m) => m.body.startsWith('Queued automatic compression'));
      expect(notes.map((m) => m.body)).toEqual([
        "Queued automatic compression for John's Claude (60,000 tokens).",
      ]);
      expect(app.services.runs.queuedCount(me.id)).toBe(0);
    } finally {
      h.ws.close();
    }
  });

  it("usage shows each of your own AIs at the table, and nobody else's", async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Usage' }));
    const h = await helper(JOHN);
    try {
      await api<Message>(
        j('POST', `/api/tables/${table.id}/messages`, { body: `${formatMention('ai', me.id)} hi` }),
      );
      const turn = await h.next();
      h.send('ai.run.completed', {
        runId: turn.payload.runId,
        text: 'hello',
        claudeSessionId: 'c-U',
        usage: {
          costUsd: 0.25,
          inputTokens: 10,
          outputTokens: 200,
          cacheReadTokens: 30_000,
          cacheWriteTokens: 12_000,
          contextTokens: 12_500,
        },
      });
      await until(() => app.services.runs.get(turn.payload.runId)?.status === 'completed');
      await api(
        j('POST', `/api/tables/${table.id}/messages`, {
          body: `${formatMention('ai', me.id)} follow up`,
        }),
      );
      const legacy = await h.next();
      h.send('ai.run.completed', {
        runId: legacy.payload.runId,
        text: 'legacy usage',
        claudeSessionId: 'c-U',
        usage: { inputTokens: 5_000 },
      });
      await until(() => app.services.runs.get(legacy.payload.runId)?.status === 'completed');
      expect(await api(j('GET', `/api/tables/${table.id}/usage?days=1`))).toEqual({
        days: 1,
        agents: [
          {
            agentId: me.id,
            turns: 2,
            handoffs: 0,
            costUsd: 0.25,
            inputTokens: 5_010,
            unclassifiedInputTokens: 5_000,
            outputTokens: 200,
            cacheReadTokens: 30_000,
            cacheWriteTokens: 12_000,
            contextTokens: 12_500,
          },
        ],
      });
      expect(await api(s('GET', `/api/tables/${table.id}/usage`))).toEqual({ days: 7, agents: [] });
      expect(
        (await app.inject(j('GET', `/api/tables/${table.id}/usage?days=365`))).statusCode,
      ).toBe(400);
    } finally {
      h.ws.close();
    }
  });

  it('manual /compress covers only your main AI at the table', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Manual compress' }));
    const reviewer = await api<MyAgent>(
      j('POST', '/api/me/agents', { name: 'Reviewer', provider: 'claude' }),
    );
    const first = app.services.sessions.activeOrCreate(table.id, me.id);
    const second = app.services.sessions.activeOrCreate(table.id, reviewer.id);
    app.services.sessions.setClaudeSession(first.id, 'main-thread');
    app.services.sessions.setClaudeSession(second.id, 'reviewer-thread');
    const h = await helper(JOHN);
    try {
      const response = await app.inject(j('POST', `/api/tables/${table.id}/sessions/compress`));
      expect(response.statusCode).toBe(200);
      const handoff = await h.next();
      expect(handoff.payload).toMatchObject({ mode: 'handoff', sessionId: first.id });
      expect(app.services.runs.hasPendingHandoff(reviewer.id, table.id)).toBe(false);
      h.send('ai.run.completed', {
        runId: handoff.payload.runId,
        text: 'main summary',
        claudeSessionId: 'main-thread',
      });
      await until(() => app.services.runs.get(handoff.payload.runId)?.status === 'completed');
      expect(
        app.services.messages
          .page(table.id, undefined, 50)
          .messages.filter((m) => m.meta?.handoff)
          .map((m) => m.meta?.handoff?.summary),
      ).toEqual(['main summary']);
      expect(app.services.sessions.get(second.id)?.status).toBe('active');
    } finally {
      h.ws.close();
    }
  });

  it('checks untagged messages against the table threshold and keeps the handoff private', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Auto compress' }));
    const other = await api<Table>(j('POST', '/api/tables', { name: 'Another table' }));
    expect(table.autoCompressTokens).toBe(50_000);
    const settings = `/api/tables/${table.id}`;
    expect((await app.inject(j('PATCH', settings, { autoCompressTokens: 0 }))).statusCode).toBe(
      400,
    );
    expect(await api(j('PATCH', settings, { autoCompressTokens: 80_000 }))).toMatchObject({
      autoCompressTokens: 80_000,
    });
    const list = await api<{ tables: Table[] }>(j('GET', '/api/tables'));
    expect(list.tables.find((t) => t.id === other.id)?.autoCompressTokens).toBe(50_000);

    const h = await helper(JOHN);
    const publicMessages = `${settings}/messages`;
    const say = (body: string) => api<Message>(j('POST', publicMessages, { body }));
    const tag = formatMention('ai', me.id);
    try {
      await say(`${tag} start`);
      const first = await h.next();
      h.send('ai.run.completed', {
        runId: first.payload.runId,
        text: 'done',
        claudeSessionId: 'c-A',
        usage: { contextTokens: 70_000 },
      });
      await until(() => app.services.runs.get(first.payload.runId)?.status === 'completed');
      expect(app.services.runs.hasPendingHandoff(me.id, table.id)).toBe(false);
      // Lowered below the session's size: the next message from its owner catches it.
      await api(j('PATCH', settings, { autoCompressTokens: 60_000 }));

      await api(s('POST', publicMessages, { body: 'someone else sent this' }));
      expect(app.services.runs.hasPendingHandoff(me.id, table.id)).toBe(false);
      await say('a regular message');
      const handoff = await h.next();
      expect(handoff.payload).toMatchObject({
        mode: 'handoff',
        sessionId: first.payload.sessionId,
      });
      const queuedMessage = await say(`${tag} next`);
      await say('another regular message');
      h.send('ai.run.completed', {
        runId: handoff.payload.runId,
        text: 'private summary',
        claudeSessionId: 'c-A',
        usage: { contextTokens: 81_000 },
      });
      const turn = await h.next();
      expect(turn.payload).toMatchObject({ mode: 'turn', triggerMessageId: queuedMessage.id });
      expect(turn.payload.sessionId).not.toBe(first.payload.sessionId);
      const context = await api<RunContext>(j('GET', `/api/runs/${turn.payload.runId}/context`));
      expect(context.previousHandoff).toBe('private summary');
      expect(
        app.services.messages.page(table.id, undefined, 50).messages.some((m) => m.meta?.handoff),
      ).toBe(false);
      const whispers = app.services.messages.whispers(table.id, me.id, undefined, 50).messages;
      expect(
        whispers.filter((m) => m.body.startsWith('Queued automatic compression')),
      ).toHaveLength(1);
      expect(whispers.find((m) => m.meta?.handoff)?.meta?.handoff?.summary).toBe('private summary');
    } finally {
      h.ws.close();
    }
  });

  it('rechecks a waiting whisper after the current run, and a failed handoff lets it through', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Auto compress queue' }));
    const h = await helper(JOHN);
    const whisper = (body: string) =>
      api<Message>(j('POST', `/api/tables/${table.id}/whispers`, { body }));
    try {
      await whisper('start');
      const first = await h.next();
      const waiting = await whisper('sent before the first usage was known');
      h.send('ai.run.completed', {
        runId: first.payload.runId,
        text: 'done',
        claudeSessionId: 'c-A',
        usage: { contextTokens: 100_001 },
      });
      const handoff = await h.next();
      expect(handoff.payload).toMatchObject({
        mode: 'handoff',
        sessionId: first.payload.sessionId,
      });
      expect(app.services.runs.get(handoff.payload.runId)?.private_to).toBe(me.id);
      h.send('ai.run.failed', { runId: handoff.payload.runId, error: 'model unavailable' });
      const turn = await h.next();
      expect(turn.payload).toMatchObject({
        mode: 'turn',
        triggerMessageId: waiting.id,
        sessionId: first.payload.sessionId,
      });
    } finally {
      h.ws.close();
    }
  });

  it('/new starts a session that only sees the chat from that point on', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Fresh' }));
    const h = await helper(JOHN);
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', me.id)} remember the old plan`,
      }),
    );
    const r1 = await h.next();
    h.send('ai.run.completed', { runId: r1.payload.runId, text: 'ok', claudeSessionId: 'c-A' });
    await until(() => app.services.runs.get(r1.payload.runId)?.status === 'completed');
    await api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body: 'before the reset' }));

    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/new`, {}))).statusCode,
    ).toBe(200);
    // No handoff run: the old session is archived (resumable) and a clean one is active at once.
    const list = SessionList.parse(
      (await app.inject(j('GET', `/api/tables/${table.id}/sessions`))).json(),
    ).sessions;
    expect(list.map((x) => x.status)).toEqual(['active', 'archived']);
    expect(list[1]).toMatchObject({ handoffSummary: null, resumable: true });

    await api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body: 'after the reset' }));
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', me.id)} go`,
      }),
    );
    const r2 = await h.next();
    expect(r2.payload.mode).toBe('turn');
    expect(r2.payload.sessionId).not.toBe(r1.payload.sessionId);
    const ctx = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${r2.payload.runId}/context`))).json(),
    );
    expect(ctx.previousHandoff).toBeNull();
    expect(ctx.session.claudeSessionId).toBeNull();
    expect(ctx.messages.map((m) => m.body)).toEqual(['after the reset']);
    h.send('ai.run.completed', {
      runId: r2.payload.runId,
      text: 'new reply',
      claudeSessionId: 'c-B',
    });
    await until(() => app.services.runs.get(r2.payload.runId)?.status === 'completed');
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, {
        body: `${formatMention('ai', me.id)} follow up`,
      }),
    );
    const r3 = await h.next();
    const bounded = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${r3.payload.runId}/context?chatOnly=1`))).json(),
    );
    expect(bounded.messages.map((m) => m.body)).toContain('new reply');
    expect(bounded.messages.map((m) => m.body)).not.toContain('before the reset');
    h.ws.close();
  });

  it('/new and /compress from the whisper panel keep their notes private', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Quiet' }));
    const h = await helper(JOHN);
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, { body: `${formatMention('ai', me.id)} hi` }),
    );
    const r1 = await h.next();
    h.send('ai.run.completed', { runId: r1.payload.runId, text: 'ok', claudeSessionId: 'c-A' });
    await until(() => app.services.runs.get(r1.payload.runId)?.status === 'completed');

    const large = Array(200).fill('older line').join('\n');
    const post = (body: string) =>
      api<Message>(j('POST', `/api/tables/${table.id}/messages`, { body }));
    await post(large);
    const [first, second, third] = [
      await post(Array(32).fill('first kept line').join('\n')),
      await post(Array(32).fill('second kept line').join('\n')),
      await post(Array(32).fill('third kept line').join('\n')),
    ];
    const kept = [first, second, third];
    const pub = () => app.services.messages.page(table.id, undefined, 50).messages;
    const before = pub().length;
    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/compress`, { private: true })))
        .statusCode,
    ).toBe(200);
    const hand = await h.next();
    h.send('ai.run.completed', { runId: hand.payload.runId, text: 'Sum.', claudeSessionId: 'c-A' });
    await until(() => app.services.runs.get(hand.payload.runId)?.status === 'completed');
    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/sessions/new`, { private: true })))
        .statusCode,
    ).toBe(200);

    // Nothing reached the table; it's all in John's whisper.
    expect(pub().filter((m) => !m.privateTo)).toHaveLength(before);
    const mine = app.services.messages.whispers(table.id, me.id, undefined, 50).messages;
    expect(mine.map((m) => m.body)).toEqual(
      expect.arrayContaining([
        "John asked John's Claude to compress its session into a summary.",
        "John started a new session for John's Claude: it only sees the chat from here on.",
      ]),
    );
    expect(mine.find((m) => m.meta?.handoff)?.meta?.handoff?.summary).toBe('Sum.');

    const history = `/api/tables/${table.id}/messages`;
    const filtered = await api<MessagePage>(j('GET', `${history}?sinceCompression=1`));
    const run = app.services.runs.get(hand.payload.runId);
    expect(run?.chat_cutoff_message_id).toBe(first.id);
    expect(filtered).toMatchObject({
      messages: kept,
      hasMore: true,
      compressionCutoff: first.id,
      compressionTriggerId: run?.trigger_message_id,
    });
    const older = await api<MessagePage>(
      j('GET', `${history}?before=${filtered.compressionCutoff}`),
    );
    expect(older.messages).toEqual(pub().slice(0, -3));
    expect(older.messages.at(-1)?.body).toBe(large);
    expect(older.hasMore).toBe(false);
    const other = await api<MessagePage>(s('GET', `${history}?sinceCompression=1`));
    expect(other.messages).toEqual(pub());
    expect(other.compressionCutoff).toBeUndefined();

    const recent = await post('after compression');
    app.services.messages.setContent(third.id, large, null);
    const refreshed = await api<MessagePage>(j('GET', `${history}?sinceCompression=1`));
    expect(refreshed.compressionCutoff).toBe(first.id);
    expect(refreshed.messages.map((message) => message.id)).toEqual(
      [...kept, recent].map((message) => message.id),
    );
    h.ws.close();
  });

  it('keeps an oversized newest message when opening an older compression', async () => {
    const me = await api<Me>(j('GET', '/api/me'));
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Old handoff' }));
    const { messages, runs } = app.services;
    messages.create({ tableId: table.id, kind: 'system', body: 'Earlier' });
    const large = messages.create({
      tableId: table.id,
      kind: 'system',
      body: Array(150).fill('line').join('\n'),
    });
    const trigger = messages.create({
      tableId: table.id,
      kind: 'system',
      body: 'Handoff',
      privateTo: me.id,
    });
    const run = runs.create({
      tableId: table.id,
      ownerId: me.id,
      mode: 'handoff',
      privateTo: me.id,
      triggerMessageId: trigger.id,
    });
    runs.finish(run.id, 'completed');
    const history = `/api/tables/${table.id}/messages?sinceCompression=1`;
    expect(await api<MessagePage>(j('GET', history))).toMatchObject({
      messages: [large],
      hasMore: true,
      compressionCutoff: large.id,
    });
    expect(runs.get(run.id)?.chat_cutoff_message_id).toBe(large.id);
  });
});

describe('ports list', () => {
  const runtime = () => join(app.services.config.workspaceDir, '.junto-runtime');
  it('reads ports.json (validated), marks this table, and survives garbage', async () => {
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Web' }));
    mkdirSync(runtime(), { recursive: true });
    writeFileSync(
      join(runtime(), 'ports.json'),
      JSON.stringify({
        ts: Date.now(),
        ports: [
          {
            port: 8000,
            address: '0.0.0.0',
            process: 'python3',
            pid: 12,
            cwd: `/workspace/${table.slug}`,
          },
          { port: 5432, address: '127.0.0.1', process: 'postgres', pid: 13, cwd: '/home/dev' },
        ],
      }),
    );
    await app.services.ports.load();
    const res = TablePorts.parse(
      (
        await app.inject({
          ...j('GET', `/api/tables/${table.id}/ports`),
          headers: { ...JOHN, host: 'junto-john.tail1234.ts.net' },
        })
      ).json(),
    );
    expect(res.workspaceHost).toBe('junto-john-ws.tail1234.ts.net');
    expect(res.ports.map((p) => [p.port, p.inTable])).toEqual([
      [8000, true],
      [5432, false],
    ]);

    writeFileSync(
      join(runtime(), 'ports.json'),
      JSON.stringify({ ts: 1, ports: [{ port: 999999, address: 'x' }] }),
    );
    await app.services.ports.load();
    expect(
      TablePorts.parse((await app.inject(j('GET', `/api/tables/${table.id}/ports`))).json()).ports,
    ).toEqual([]);
  });

  it('never reads a symlinked ports.json', async () => {
    const table = await api<Table>(j('POST', '/api/tables', { name: 'Web2' }));
    mkdirSync(runtime(), { recursive: true });
    const secret = join(app.services.config.dataDir, 'leak.json');
    mkdirSync(app.services.config.dataDir, { recursive: true });
    writeFileSync(
      secret,
      JSON.stringify({
        ts: 1,
        ports: [{ port: 1, address: 'ghp_SECRET', process: null, pid: null }],
      }),
    );
    symlinkSync(secret, join(runtime(), 'ports.json'));
    await app.services.ports.load();
    expect((await app.inject(j('GET', `/api/tables/${table.id}/ports`))).body).not.toContain(
      'ghp_SECRET',
    );
  });
});

describe('settings', () => {
  it('server settings are host-only and drive snapshot retention', async () => {
    expect((await app.inject(j('GET', '/api/settings/server'))).json()).toEqual({
      snapshotRetentionDays: 7,
      roomName: 'Junto', // no JUNTO_WS_HOSTNAME in tests
    });
    expect(
      (await app.inject(s('PATCH', '/api/settings/server', { snapshotRetentionDays: 3 })))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject(j('PATCH', '/api/settings/server', { snapshotRetentionDays: 400 })))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject(j('PATCH', '/api/settings/server', { snapshotRetentionDays: 3 }))).json(),
    ).toEqual({ snapshotRetentionDays: 3, roomName: 'Junto' });
    expect(app.services.settings.get('snapshot_retention_days', 7)).toBe(3);
  });

  it('the Room name: from the hostname until the host names it; everyone can read it (ADR 0027)', async () => {
    expect(defaultRoomName('junto-pendoo-ws')).toBe('Pendoo');
    expect(defaultRoomName('junto-acme-labs-ws')).toBe('Acme Labs');
    expect(defaultRoomName('junto-ws')).toBe('Junto');
    expect(defaultRoomName('')).toBe('Junto');
    expect(defaultRoomName('team-ws')).toBe('Team');

    const name = async (who: typeof j) =>
      ServerSettings.parse((await app.inject(who('GET', '/api/settings/server'))).json()).roomName;
    expect(
      (await app.inject(s('PATCH', '/api/settings/server', { roomName: 'Nope' }))).statusCode,
    ).toBe(403);
    expect(
      (await app.inject(j('PATCH', '/api/settings/server', { roomName: '   ' }))).statusCode,
    ).toBe(400);
    await app.inject(j('PATCH', '/api/settings/server', { roomName: '  Pendoo HQ ' }));
    expect(await name(s)).toBe('Pendoo HQ');
  });

  it('notification prefs and default branch', async () => {
    const me = Me.parse((await app.inject(j('GET', '/api/me'))).json());
    expect(me.notifyPrefs).toEqual({
      mentions: true,
      aiTagAttempts: true,
      runs: true,
      setupFailures: true,
    });
    const upd = Me.parse(
      (
        await app.inject(j('PATCH', '/api/me', { notifyPrefs: { ...me.notifyPrefs, runs: false } }))
      ).json(),
    );
    expect(upd.notifyPrefs.runs).toBe(false);
    const table = await api<Table>(j('POST', '/api/tables', { name: 'B' }));
    expect(
      (await api<Table>(j('PATCH', `/api/tables/${table.id}`, { defaultBranch: 'develop' })))
        .defaultBranch,
    ).toBe('develop');
    expect(
      (await app.inject(j('PATCH', `/api/tables/${table.id}`, { defaultBranch: 'bad name' })))
        .statusCode,
    ).toBe(400);
  });
});
