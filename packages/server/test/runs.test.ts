import {
  formatMention,
  RunContext,
  ServerToHelper,
  type Me,
  type Message,
  type Table,
} from '@junto/shared';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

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

/** A fake helper: a real WebSocket as the given user, recording ServerToHelper events. */
async function helper(user: Record<string, string>, hello: object = {}) {
  const ws = new WebSocket(`ws://${base}/ws?client=helper`, { headers: { ...user, host: HOST } });
  const events: ServerToHelper[] = [];
  let closeCode = 0;
  ws.on('message', (d) =>
    events.push(ServerToHelper.parse(JSON.parse((d as Buffer).toString('utf8')))),
  );
  ws.on('close', (code) => (closeCode = code));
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
    ...hello,
  });
  const next = async <T extends ServerToHelper['type']>(type: T) => {
    for (let i = 0; i < 100; i++) {
      const i2 = events.findIndex((e) => e.type === type);
      if (i2 >= 0) return events.splice(i2, 1)[0] as Extract<ServerToHelper, { type: T }>;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no ${type}`);
  };
  return { ws, events, send, next, closeCode: () => closeCode };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (pred()) return;
    await wait(20);
  }
  throw new Error('condition not met');
}

let johnMe: Me;
let stefMe: Me;
let table: Table;
beforeEach(async () => {
  johnMe = await api<Me>(j('GET', '/api/me'));
  stefMe = await api<Me>(s('GET', '/api/me'));
  table = await api<Table>(j('POST', '/api/tables', { name: 'AI table' }));
});
const msgs = () => app.services.messages.page(table.id, undefined, 100).messages;
const tag = (
  body = 'add a health endpoint',
  who = j,
  owner = () => johnMe.id,
  tableId = () => table.id,
) =>
  api<Message>(
    who('POST', `/api/tables/${tableId()}/messages`, {
      body: `${formatMention('ai', owner())} ${body}`,
    }),
  );

describe('AI runs', () => {
  it('offline helper: the run fails with a clear message', async () => {
    await tag();
    expect(msgs().at(-1)).toMatchObject({
      kind: 'system',
      body: "John's Claude is offline. John, start your helper.",
    });
    expect(app.services.ai.aiStatus(johnMe.id)).toBe('offline');
  });

  it("tagging someone else's AI posts a note that mentions the owner, and starts nothing", async () => {
    const h = await helper(STEF);
    await tag('do it', j, () => stefMe.id);
    const note = msgs().at(-1)!;
    expect(note).toMatchObject({ kind: 'system', body: "Only Stef can run Stef's Claude." });
    expect(note.meta?.mentions).toEqual([{ kind: 'user', userId: stefMe.id }]);
    await wait(100);
    expect(h.events.filter((e) => e.type === 'ai.run.requested')).toHaveLength(0);
    h.ws.close();
  });

  it("context carries the repo's CLAUDE.md / AGENTS.md, read safely (ADR 0023)", async () => {
    const h = await helper(JOHN);
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    const repo = table.repoPath;
    writeFileSync(join(repo, 'CLAUDE.md'), 'Use uv, never pip.\n');
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'CLAUDE.md'), 'x'.repeat(70 * 1024)); // over the 64 KB cap
    symlinkSync('/etc/passwd', join(repo, 'AGENTS.md')); // out of the table: never followed
    await tag();
    const runId = (await h.next('ai.run.requested')).payload.runId;
    const get = async () =>
      RunContext.parse((await app.inject(j('GET', `/api/runs/${runId}/context`))).json());
    expect((await get()).projectDocs).toEqual([
      { path: 'CLAUDE.md', text: 'Use uv, never pip.\n' },
      { path: '.claude/CLAUDE.md', text: null },
      { path: 'AGENTS.md', text: null },
    ]);
    const largeDoc = 'x'.repeat(2_000);
    writeFileSync(join(repo, '.claude', 'CLAUDE.md'), largeDoc);
    const bounded = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${runId}/context?chatOnly=1`))).json(),
    );
    expect(bounded.projectDocs).toEqual([
      { path: 'CLAUDE.md', text: 'Use uv, never pip.\n' },
      { path: '.claude/CLAUDE.md', text: null },
      { path: 'AGENTS.md', text: null },
    ]);

    // AGENTS.md → CLAUDE.md (a link inside the table) repeats CLAUDE.md, so it's sent once; a missing
    // file isn't listed at all.
    rmSync(join(repo, 'AGENTS.md'));
    symlinkSync('CLAUDE.md', join(repo, 'AGENTS.md'));
    rmSync(join(repo, '.claude'), { recursive: true });
    expect((await get()).projectDocs).toEqual([
      { path: 'CLAUDE.md', text: 'Use uv, never pip.\n' },
    ]);
    h.ws.close();
  });

  it.each(['recent', 'old', 'large', 'private', 'failed'])(
    'returns resume metadata only for the latest compatible run (%s)',
    async (scenario) => {
      await api(j('PATCH', `/api/tables/${table.id}`, { autoCompressTokens: 80_000 }));
      const h = await helper(JOHN);
      try {
        if (scenario === 'private')
          await api(j('POST', `/api/tables/${table.id}/whispers`, { body: 'private task' }));
        else await tag('start');
        const first = (await h.next('ai.run.requested')).payload;
        const during = await api<Message>(
          s('POST', `/api/tables/${table.id}/messages`, {
            body: 'Decision while the AI is running',
          }),
        );
        const threadKey = 'a'.repeat(64);
        h.send('ai.run.completed', {
          runId: first.runId,
          text: 'done',
          claudeSessionId: 'provider-thread',
          usage: { contextTokens: scenario === 'large' ? 60_000 : 30_000, threadKey },
        });
        await until(() => app.services.runs.get(first.runId)?.status === 'completed');
        if (scenario === 'failed') {
          await tag('a turn that fails');
          const failed = (await h.next('ai.run.requested')).payload;
          h.send('ai.run.failed', { runId: failed.runId, error: 'failed' });
          await until(() => app.services.runs.get(failed.runId)?.status === 'failed');
        }
        const between = await api<Message>(
          s('POST', `/api/tables/${table.id}/messages`, { body: 'Decision before the next tag' }),
        );
        await tag('continue');
        const second = (await h.next('ai.run.requested')).payload;
        if (scenario === 'old') {
          const endedAt = app.services.runs.get(first.runId)!.ended_at!;
          app.services.now = () => endedAt + 5 * 60_000;
        }
        const ctx = RunContext.parse(
          (await app.inject(j('GET', `/api/runs/${second.runId}/context?chatOnly=1`))).json(),
        );
        expect(ctx.session.resumableThreadKey).toBe(scenario === 'recent' ? threadKey : undefined);
        if (scenario === 'recent') {
          expect(ctx.messages.filter((m) => m.sinceLastTurn).map((m) => m.id)).toEqual([
            during.id,
            between.id,
          ]);
        }
      } finally {
        h.ws.close();
      }
    },
  );

  it('full run: requested → streaming → activity → completed, session updated', async () => {
    const h = await helper(JOHN);
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    const trigger = await tag();
    const req = await h.next('ai.run.requested');
    expect(req.payload).toMatchObject({
      tableId: table.id,
      triggerMessageId: trigger.id,
      mode: 'turn',
    });
    const runId = req.payload.runId;
    const reply = app.services.messages.get(req.payload.replyMessageId)!;
    expect(reply).toMatchObject({
      kind: 'ai',
      aiOwnerId: johnMe.id,
      replyTo: trigger.id,
      meta: { ai: { streaming: true } },
    });

    // The context endpoint: owner only, first turn of a new session.
    const ctxRes = await app.inject(j('GET', `/api/runs/${runId}/context`));
    const ctx = RunContext.parse(ctxRes.json());
    expect(ctx).toMatchObject({
      sshAlias: 'junto-dev-ws',
      roomName: 'Junto',
      owner: { slug: 'john', aiName: "John's Claude" },
      session: { claudeSessionId: null, lastSeenMessageId: null },
    });
    expect(ctx.table.repoPath).toBe(`/workspace/${table.slug}`);
    expect(ctx.changes.unavailable).toBe('no-baseline');
    expect((await app.inject(s('GET', `/api/runs/${runId}/context`))).statusCode).toBe(403);

    h.send('ai.run.started', { runId });
    h.send('session.updated', {
      sessionId: req.payload.sessionId,
      claudeSessionId: 'claude-1',
      lastSeenMessageId: null,
      lastSeenSnapshotId: null,
    });
    h.send('ai.run.delta', { runId, textChunk: 'Adding ' });
    h.send('ai.run.delta', { runId, textChunk: 'it now.' });
    h.send('ai.run.activity', {
      runId,
      activityId: 'toolu_1',
      kind: 'command',
      summary: 'ran: npm test',
      status: 'running',
    });
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'running');
    h.send('ai.run.activity', {
      runId,
      activityId: 'toolu_1',
      kind: 'command',
      summary: 'ran: npm test',
      status: 'done',
      output: 'ok\ngho_' + 'x'.repeat(36),
    });
    await until(
      () => !!msgs().find((m) => m.kind === 'ai_activity')?.meta?.activity?.entries[0]?.output,
    );
    const activity = msgs().find((m) => m.kind === 'ai_activity')!;
    expect(activity.meta?.activity?.entries).toHaveLength(1); // updated in place by activityId
    expect(activity.meta?.activity?.entries[0]?.output).toContain('[redacted]');

    h.send('ai.run.completed', {
      runId,
      text: 'Added /health in src/api.ts:12',
      claudeSessionId: 'claude-1',
      usage: { costUsd: 0.04, numTurns: 3, durationMs: 42000 },
    });
    await until(() => app.services.runs.get(runId)?.status === 'completed');
    // Everything stays where it was posted, in time order (from Sam): the start message keeps the text
    // written before the command, the command batch follows, and the final reply is a new message.
    const final = msgs().at(-1)!;
    expect(final).toMatchObject({
      kind: 'ai',
      runId,
      replyTo: trigger.id,
      body: 'Added /health in src/api.ts:12',
      meta: { ai: { streaming: false, status: 'completed', costUsd: 0.04, numTurns: 3 } },
    });
    expect(final.id).not.toBe(reply.id);
    expect(app.services.messages.get(reply.id)).toMatchObject({
      body: 'Adding it now.',
      meta: { ai: { streaming: false, status: 'completed' } },
    });
    const order = msgs()
      .filter((m) => m.runId === runId)
      .map((m) => [m.kind, m.body.split('\n')[0]]);
    expect(order).toEqual([
      ['ai', 'Adding it now.'],
      ['ai_activity', 'ran: npm test'],
      ['ai', 'Added /health in src/api.ts:12'],
    ]);
    const session = app.services.sessions.get(req.payload.sessionId)!;
    expect(session).toMatchObject({
      claude_session_id: 'claude-1',
      last_seen_message_id: final.id,
    });
    expect(session.last_seen_snapshot_id).toBeTruthy();
    expect(app.services.ai.aiStatus(johnMe.id)).toBe('idle');

    // Next turn: resumes the session and sees only what's new.
    await api(s('POST', `/api/tables/${table.id}/messages`, { body: 'nice, thanks' }));
    await tag('now add a test');
    const req2 = await h.next('ai.run.requested');
    expect(req2.payload.sessionId).toBe(req.payload.sessionId);
    const ctx2 = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${req2.payload.runId}/context`))).json(),
    );
    expect(ctx2.session).toMatchObject({
      claudeSessionId: 'claude-1',
      lastSeenMessageId: final.id,
    });
    expect(ctx2.messages.map((m) => [m.authorName, m.body])).toEqual([['Stef', 'nice, thanks']]);
    h.ws.close();
  });

  it('queues one run at a time per owner across tables, FIFO', async () => {
    const h = await helper(JOHN);
    const table2 = await api<Table>(j('POST', '/api/tables', { name: 'Second' }));
    await tag('first');
    await tag(
      'second',
      j,
      () => johnMe.id,
      () => table2.id,
    );
    const first = await h.next('ai.run.requested');
    await wait(100);
    expect(h.events.filter((e) => e.type === 'ai.run.requested')).toHaveLength(0);
    expect(app.services.runs.queuedCount(johnMe.id)).toBe(1);
    h.send('ai.run.completed', { runId: first.payload.runId, text: 'done', claudeSessionId: 'c1' });
    const second = await h.next('ai.run.requested');
    expect(second.payload.tableId).toBe(table2.id);
    h.ws.close();
  });

  it('cancel: queued immediately, running via the helper', async () => {
    const h = await helper(JOHN);
    await tag('first');
    await tag('second');
    const first = await h.next('ai.run.requested');
    const queued = app.services.runs.oldestQueued(johnMe.id)!;
    expect((await app.inject(s('POST', `/api/runs/${queued.id}/cancel`))).statusCode).toBe(403);
    await app.inject(j('POST', `/api/runs/${queued.id}/cancel`));
    expect(app.services.runs.get(queued.id)?.status).toBe('cancelled');

    await app.inject(j('POST', `/api/runs/${first.payload.runId}/cancel`));
    expect((await h.next('ai.run.cancel')).payload.runId).toBe(first.payload.runId);
    h.send('ai.run.failed', { runId: first.payload.runId, error: 'cancelled' });
    await until(() => app.services.runs.get(first.payload.runId)?.status === 'cancelled');
    // The start message stays where it is (a "worked for" line); the note goes at the bottom, after the
    // second message.
    expect(msgs().at(-1)).toMatchObject({ kind: 'ai', body: '⏹ Stopped.' });
    expect(app.services.messages.get(first.payload.replyMessageId)?.meta?.ai?.workLog).toBeTruthy();
    h.ws.close();
  });

  it('attaches the files the AI made to its reply and copies them into generated/ (ADR 0050)', async () => {
    const h = await helper(JOHN);
    await tag('draw a cat');
    const req = await h.next('ai.run.requested');
    const runId = req.payload.runId;
    h.send('ai.run.started', { runId });
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('cat'),
    ]);
    const up = (who: Record<string, string>, name: string) =>
      app
        .inject({
          method: 'POST',
          url: `/api/tables/${table.id}/uploads`,
          headers: {
            ...who,
            host: HOST,
            'content-type': 'application/octet-stream',
            'x-junto-filename': name,
          },
          payload: png,
        })
        .then((r) => r.json<{ id: string }>().id);
    const mine = await up(j('GET', '/').headers, 'ig_cat.png');
    const stefs = await up(s('GET', '/').headers, 'not-yours.png');
    h.send('ai.run.completed', {
      runId,
      text: 'Here is your cat.',
      claudeSessionId: 'c1',
      attachmentIds: [mine, stefs],
    });
    await until(() => app.services.runs.get(runId)?.status === 'completed');
    const reply = msgs().find((m) => m.kind === 'ai' && m.runId === runId)!;
    expect(reply.body).toBe('Here is your cat.');
    expect(reply.meta?.attachments?.map((a) => a.id)).toEqual([mine]);
    expect(app.services.attachments.get(mine)?.message_id).toBe(reply.id);
    expect(app.services.attachments.get(stefs)?.message_id).toBeNull();
    const repo = join(app.services.config.workspaceDir, table.slug);
    expect(readFileSync(join(repo, 'generated', 'ig_cat.png'))).toEqual(png);
    h.ws.close();
  });

  it("an older helper's all-text reply drops what was already posted", async () => {
    const h = await helper(JOHN);
    await tag('go');
    const req = await h.next('ai.run.requested');
    const runId = req.payload.runId;
    h.send('ai.run.started', { runId });
    h.send('ai.run.delta', { runId, textChunk: 'Looking first.' });
    h.send('ai.run.activity', {
      runId,
      activityId: 'a',
      kind: 'command',
      summary: 'ran: ls',
      status: 'done',
    });
    await until(() => msgs().some((m) => m.kind === 'ai_activity' && m.runId === runId));
    h.send('ai.run.completed', {
      runId,
      text: 'Looking first.\n\nAll done.',
      claudeSessionId: 'c1',
    });
    await until(() => app.services.runs.get(runId)?.status === 'completed');
    expect(msgs().at(-1)?.body).toBe('All done.');
    h.ws.close();
  });

  it('text after commands is a new message; the final reply finishes the newest one in place', async () => {
    const h = await helper(JOHN);
    await tag('build it');
    const req = await h.next('ai.run.requested');
    const runId = req.payload.runId;
    h.send('ai.run.started', { runId });
    // A command first: the empty start message stays the "thinking" line.
    h.send('ai.run.activity', {
      runId,
      activityId: 't1',
      kind: 'command',
      summary: 'ran: ls',
      status: 'done',
    });
    h.send('ai.run.delta', { runId, textChunk: 'Found the bug. ' });
    h.send('ai.run.activity', {
      runId,
      activityId: 't2',
      kind: 'command',
      summary: 'ran: fix',
      status: 'done',
    });
    h.send('ai.run.delta', { runId, textChunk: 'Fixed it.' });
    await until(() => msgs().filter((m) => m.runId === runId).length === 5);
    h.send('ai.run.completed', { runId, text: 'Fixed it.', claudeSessionId: 'c1' });
    await until(() => app.services.runs.get(runId)?.status === 'completed');
    const order = msgs()
      .filter((m) => m.runId === runId)
      .map((m) => [m.kind, m.body, m.meta?.ai?.workLog ? 'worklog' : '']);
    expect(order).toEqual([
      ['ai', '', 'worklog'],
      ['ai_activity', 'ran: ls', ''],
      ['ai', 'Found the bug.', ''],
      ['ai_activity', 'ran: fix', ''],
      ['ai', 'Fixed it.', ''],
    ]);
    const last = msgs().at(-1)!;
    expect(last.meta?.ai).toMatchObject({ streaming: false, status: 'completed' });
    expect(app.services.sessions.get(req.payload.sessionId)?.last_seen_message_id).toBe(last.id);
    h.ws.close();
  });

  it("ignores events for someone else's run", async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await tag();
    const req = await hj.next('ai.run.requested');
    hs.send('ai.run.completed', { runId: req.payload.runId, text: 'pwned', claudeSessionId: 'x' });
    hs.send('ai.run.delta', { runId: req.payload.runId, textChunk: 'pwned' });
    await wait(300);
    expect(app.services.runs.get(req.payload.runId)?.status).toBe('running');
    expect(app.services.messages.get(req.payload.replyMessageId)?.body).not.toContain('pwned');
    hj.ws.close();
    hs.ws.close();
  });

  it('a failed run shows a short message and keeps the details in the activity log', async () => {
    const h = await helper(JOHN);
    await tag();
    const req = await h.next('ai.run.requested');
    h.send('ai.run.failed', {
      runId: req.payload.runId,
      error: 'Claude Code exited with code 1\nstack trace here',
    });
    await until(() => app.services.runs.get(req.payload.runId)?.status === 'failed');
    expect(app.services.messages.get(req.payload.replyMessageId)?.body).toBe(
      '⚠ Run failed: Claude Code exited with code 1',
    );
    expect(
      msgs().find((m) => m.kind === 'ai_activity')?.meta?.activity?.entries[0]?.output,
    ).toContain('stack trace');
    expect(app.services.ai.aiStatus(johnMe.id)).toBe('error');
    h.ws.close();
  });

  it('a helper that drops mid-run gets a grace period, then the run fails', async () => {
    app.services.helperGraceMs = 300;
    const h = await helper(JOHN);
    await tag();
    const req = await h.next('ai.run.requested');
    h.ws.close();
    await wait(100);
    expect(app.services.runs.get(req.payload.runId)?.status).toBe('running');
    await until(() => app.services.runs.get(req.payload.runId)?.status === 'failed');
    expect(app.services.messages.get(req.payload.replyMessageId)?.body).toContain(
      'lost its connection',
    );
  });

  it('reconnecting within the grace period lets the run finish', async () => {
    app.services.helperGraceMs = 2000;
    const h = await helper(JOHN);
    await tag();
    const req = await h.next('ai.run.requested');
    h.ws.close();
    await wait(100);
    const h2 = await helper(JOHN);
    h2.send('ai.run.completed', {
      runId: req.payload.runId,
      text: 'finished after reconnect',
      claudeSessionId: 'c',
    });
    await until(() => app.services.runs.get(req.payload.runId)?.status === 'completed');
    h2.ws.close();
  });

  it('a second helper replaces the first (close code 4001)', async () => {
    const h1 = await helper(JOHN);
    const h2 = await helper(JOHN);
    await until(() => h1.closeCode() === 4001);
    expect(app.services.hub.hasHelper(johnMe.id)).toBe(true);
    h2.ws.close();
  });

  it('server restart fails unfinished runs and finishes their replies', async () => {
    const h = await helper(JOHN);
    await tag();
    const req = await h.next('ai.run.requested');
    h.send('ai.run.delta', { runId: req.payload.runId, textChunk: 'partial' });
    await wait(300);
    app.services.ai.recoverAfterRestart();
    expect(app.services.runs.get(req.payload.runId)?.status).toBe('failed');
    expect(app.services.messages.get(req.payload.replyMessageId)?.body).toContain(
      'server restarted',
    );
    h.ws.close();
  });

  it('server-info describes the workspace for junto join', async () => {
    const info: unknown = (
      await app.inject({
        method: 'GET',
        url: '/api/server-info',
        headers: { ...JOHN, host: 'junto-john.tail1234.ts.net' },
      })
    ).json();
    expect(info).toMatchObject({
      appUrl: 'https://junto-john.tail1234.ts.net',
      sshAlias: 'junto-john-ws',
      workspaceHost: 'junto-john-ws.tail1234.ts.net',
      tailnet: 'tail1234.ts.net',
    });
  });
});

describe('parallel tables (ADR 0032)', () => {
  const tagAt = async (tableId: string, body = 'go') =>
    api<Message>(
      j('POST', `/api/tables/${tableId}/messages`, {
        body: `${formatMention('ai', johnMe.id)} ${body}`,
      }),
    );
  const requested = (h: Awaited<ReturnType<typeof helper>>) =>
    h.events.filter((e) => e.type === 'ai.run.requested').length;

  it('a helper that can run 2 gets one run per table, up to 2; the rest wait', async () => {
    const t2 = await api<Table>(j('POST', '/api/tables', { name: 'second' }));
    const t3 = await api<Table>(j('POST', '/api/tables', { name: 'third' }));
    const h = await helper(JOHN, { maxParallel: 2 });
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    await tagAt(table.id);
    await tagAt(table.id, 'again'); // same table: waits for the first
    await tagAt(t2.id);
    await tagAt(t3.id); // over the limit: waits
    await until(() => requested(h) === 2);
    await wait(150);
    expect(requested(h)).toBe(2);
    const started = h.events.filter((e) => e.type === 'ai.run.requested').map((e) => e.payload);
    expect(started.map((p) => p.tableId).sort()).toEqual([table.id, t2.id].sort());
    expect(app.services.runs.runningAll(johnMe.id)).toHaveLength(2);

    // Finishing the run at t2 frees a slot: the oldest startable one is t3 (table is still busy).
    const atT2 = started.find((p) => p.tableId === t2.id)!;
    h.send('ai.run.started', { runId: atT2.runId });
    h.send('ai.run.completed', { runId: atT2.runId, text: 'done', claudeSessionId: 'c2' });
    await until(() => requested(h) === 3);
    const third = h.events.filter((e) => e.type === 'ai.run.requested').at(-1)!;
    expect(third.type === 'ai.run.requested' && third.payload.tableId).toBe(t3.id);
    h.ws.close();
  });

  it('an older helper (no maxParallel) still gets one run at a time', async () => {
    const t2 = await api<Table>(j('POST', '/api/tables', { name: 'second' }));
    const h = await helper(JOHN);
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    await tagAt(table.id);
    await tagAt(t2.id);
    await until(() => requested(h) === 1);
    await wait(150);
    expect(requested(h)).toBe(1);
    h.ws.close();
  });
});

describe('instruction fingerprints (ADR 0035)', () => {
  it('stores the fingerprint, returns it in the context, and notes a refresh in the chat', async () => {
    const h = await helper(JOHN);
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    await tag();
    const req = await h.next('ai.run.requested');
    const ctx0 = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${req.payload.runId}/context`))).json(),
    );
    expect(ctx0.session.promptHash).toBeNull();
    h.send('session.updated', {
      sessionId: req.payload.sessionId,
      claudeSessionId: 'fresh-1',
      lastSeenMessageId: null,
      lastSeenSnapshotId: null,
      promptHash: 'abc123',
      refreshed: true,
    });
    await until(() => app.services.sessions.get(req.payload.sessionId)?.prompt_hash === 'abc123');
    await until(() =>
      msgs().some((m) => m.kind === 'system' && m.body.includes('started a fresh session')),
    );
    const ctx1 = RunContext.parse(
      (await app.inject(j('GET', `/api/runs/${req.payload.runId}/context`))).json(),
    );
    expect(ctx1.session).toMatchObject({ claudeSessionId: 'fresh-1', promptHash: 'abc123' });
    h.ws.close();
  });
});

describe('stuck runs (ADR 0036)', () => {
  /** A running run for John, on a helper that then goes away. */
  async function runningThenGone(hello: object = { activeRunIds: [] }) {
    const h = await helper(JOHN, hello);
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    await tag();
    const req = await h.next('ai.run.requested');
    h.send('ai.run.started', { runId: req.payload.runId });
    await until(() => app.services.runs.get(req.payload.runId)?.status === 'running');
    h.ws.close();
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'offline');
    return req.payload.runId;
  }

  it('a restarted helper (empty active list) ends the stale run, and the queue moves on', async () => {
    const runId = await runningThenGone();
    const h2 = await helper(JOHN, { activeRunIds: [] });
    await until(() => app.services.runs.get(runId)?.status === 'failed');
    expect(app.services.runs.get(runId)?.error).toBe('helper restarted');
    await until(() =>
      msgs().some((m) => m.body.includes("John's Claude restarted and the run was stopped")),
    );
    await tag('next one');
    await h2.next('ai.run.requested');
    h2.ws.close();
  });

  it('a reconnecting helper that still has the run keeps it', async () => {
    const runId = await runningThenGone();
    const h2 = await helper(JOHN, { activeRunIds: [runId] });
    await wait(150);
    expect(app.services.runs.get(runId)?.status).toBe('running');
    h2.ws.close();
  });

  it("an older helper (no active list) keeps today's behaviour", async () => {
    const runId = await runningThenGone({});
    const h2 = await helper(JOHN);
    await wait(150);
    expect(app.services.runs.get(runId)?.status).toBe('running');
    h2.ws.close();
  });

  it('Stop ends the run itself if the helper never confirms, and ignores a late answer', async () => {
    app.services.cancelTimeoutMs = 100;
    const h = await helper(JOHN, { activeRunIds: [] });
    await until(() => app.services.ai.aiStatus(johnMe.id) === 'idle');
    await tag();
    const req = await h.next('ai.run.requested');
    const runId = req.payload.runId;
    h.send('ai.run.started', { runId });
    await until(() => app.services.runs.get(runId)?.status === 'running');
    await app.inject(j('POST', `/api/runs/${runId}/cancel`));
    await h.next('ai.run.cancel'); // sent, but this helper never answers
    await until(() => app.services.runs.get(runId)?.status === 'cancelled');
    expect(app.services.messages.get(req.payload.replyMessageId)?.body).toContain('⏹ Stopped.');
    h.send('ai.run.completed', { runId, text: 'too late', claudeSessionId: 'c' });
    await wait(100);
    expect(app.services.runs.get(runId)?.status).toBe('cancelled');
    expect(app.services.ai.aiStatus(johnMe.id)).toBe('idle');
    h.ws.close();
  });
});
