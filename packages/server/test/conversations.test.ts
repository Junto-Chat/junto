import {
  formatMention,
  ServerToHelper,
  type Me,
  type Message,
  type Table,
  type TableCollab,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { conclusionOf, nextAiIn } from '../src/ai/conversations';
import { as, HOST, JOHN, makeApp, STEF } from './helpers';

// ADR 0033: AIs at a table talking to each other.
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
    for (let i = 0; i < 150; i++) {
      const k = events.findIndex((e) => e.type === 'ai.run.requested');
      if (k >= 0)
        return events.splice(k, 1)[0] as Extract<ServerToHelper, { type: 'ai.run.requested' }>;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('no run requested');
  };
  /** Play a whole turn: started, then completed with this reply. */
  const reply = async (text: string) => {
    const req = await next();
    send('ai.run.started', { runId: req.payload.runId });
    send('ai.run.completed', {
      runId: req.payload.runId,
      text,
      claudeSessionId: `c-${req.payload.runId}`,
    });
    await until(() => app.services.runs.get(req.payload.runId)?.status === 'completed');
    return req;
  };
  return { ws, events, send, next, reply };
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
  table = await api<Table>(j('POST', '/api/tables', { name: 'collab' }));
});
const msgs = () => app.services.messages.page(table.id, undefined, 200).messages;
const lastSystem = () =>
  msgs()
    .filter((m: Message) => m.kind === 'system')
    .at(-1)?.body ?? '';
const tag = (who: typeof j, ...owners: string[]) =>
  api<Message>(
    who('POST', `/api/tables/${table.id}/messages`, {
      body: `${owners.map((o) => formatMention('ai', o)).join(' ')} build it`,
    }),
  );
/** Turn it on with a tiny cooldown (the route enforces ≥ 5 s; tests go straight to the service). */
function enable(extra: object = {}) {
  app.services.convos.update(table.id, {
    enabled: true,
    cooldownSec: 0,
    planning: false,
    ...extra,
  });
  app.services.convos.setOptIn(table.id, johnMe.id, true);
  app.services.convos.setOptIn(table.id, stefMe.id, true);
}

describe('parsing', () => {
  it('finds a CONCLUSION line and the first AI handed over to', () => {
    expect(conclusionOf('done.\n\n**CONCLUSION:** shipped the job')).toBe('shipped the job');
    expect(conclusionOf('no conclusion here')).toBeNull();
    const c = [
      { ownerId: 'A', aiName: 'Sid' },
      { ownerId: 'B', aiName: "Stef's Claude" },
    ];
    expect(nextAiIn("Over to @stef's claude for the tests", c, 'A')).toBe('B');
    expect(nextAiIn('I did it myself, @Sid', c, 'A')).toBeNull();
    expect(nextAiIn('ask @Sidney or me@sid.dev', c, 'B')).toBeNull();
    expect(nextAiIn('**@Sid**, your turn', c, 'B')).toBe('A');
    const two = [...c, { ownerId: 'C', aiName: 'Sid Two' }];
    expect(nextAiIn('@Sid Two, go', two, 'B')).toBe('C');
  });
});

describe('AI conversations', () => {
  it("off: tagging someone else's AI still only notifies its owner", async () => {
    await tag(j, stefMe.id);
    expect(lastSystem()).toContain('can run');
  });

  it('AIs hand over to each other until one concludes', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable();
    await tag(j, johnMe.id, stefMe.id);
    expect(app.services.convos.active(table.id)).toMatchObject({ state: 'active', turns: 0 });
    await hj.reply("Here's a plan. @Stef's Claude can you write the tests?");
    const stefTurn = await hs.reply('Tests written. Over to @Sid.');
    expect(stefTurn.payload.tableId).toBe(table.id);
    // Sid isn't John's AI name by default ("John's Claude"): nobody was handed the turn → it ends.
    expect(lastSystem()).toContain("didn't hand the next turn");
    expect(app.services.convos.active(table.id)).toBeNull();
    hj.ws.close();
    hs.ws.close();
  });

  it('goes ahead between the AIs that opted in; the others are left out with a note', async () => {
    const hj = await helper(JOHN);
    app.services.convos.update(table.id, { enabled: true, cooldownSec: 0, planning: false });
    app.services.convos.setOptIn(table.id, johnMe.id, true); // Stef's AI hasn't opted in
    await tag(j, johnMe.id, stefMe.id);
    expect(app.services.convos.active(table.id)).toMatchObject({
      state: 'active',
      members: [johnMe.id],
    });
    expect(lastSystem()).toBe(
      "Stef's Claude hasn't opted in to AI conversations at this table, so the conversation goes ahead without them. Each person opts their own AI in under Table settings → AI conversations.",
    );
    const first = await hj.next();
    expect(app.services.runs.get(first.payload.runId)?.owner_id).toBe(johnMe.id);
    const stefRuns = app.services.db
      .prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE owner_id = ?')
      .get(stefMe.id) as { n: number };
    expect(stefRuns.n).toBe(0);
    hj.ws.close();
  });

  it('tagging only your own AI is a plain turn, even with conversations on and opted in', async () => {
    const hj = await helper(JOHN);
    enable();
    await tag(j, johnMe.id);
    expect(app.services.convos.active(table.id)).toBeNull();
    const run = await hj.next();
    expect(app.services.runs.get(run.payload.runId)?.conversation_id).toBeNull();
    hj.ws.close();
  });

  it("a plain turn's reply that tags an opted-in AI starts a conversation (ADR 0056)", async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    enable();
    await tag(j, johnMe.id);
    const first = await hj.reply("Sure. @Stef's Claude, what do you think?");
    const second = await hs.next();
    const c = app.services.convos.active(table.id);
    expect(c?.turns).toBe(1);
    for (const r of [first, second])
      expect(app.services.runs.get(r.payload.runId)?.conversation_id).toBe(c?.id);
    hj.ws.close();
    hs.ws.close();
  });

  it("says why when a plain turn tags an AI that can't answer (ADR 0056)", async () => {
    const hj = await helper(JOHN);
    await tag(j, johnMe.id);
    await hj.reply("@Stef's Claude, thoughts?");
    expect(lastSystem()).toContain('AI conversations are off');
    app.services.convos.update(table.id, { enabled: true, cooldownSec: 0 });
    app.services.convos.setOptIn(table.id, johnMe.id, true);
    await tag(j, johnMe.id);
    await hj.reply("@Stef's Claude, thoughts?");
    expect(lastSystem()).toContain("Stef's Claude hasn't opted in");
    expect(app.services.convos.active(table.id)).toBeNull();
    hj.ws.close();
  });

  it('tagging both AIs with conversations off says they will not answer each other', async () => {
    await tag(j, johnMe.id, stefMe.id);
    expect(msgs().some((m) => m.body.startsWith('Tagging several AIs'))).toBe(true);
    expect(app.services.convos.active(table.id)).toBeNull();
  });

  it('both tagged, one not opted in: handing over to it says why it stays silent', async () => {
    const hj = await helper(JOHN);
    app.services.convos.update(table.id, { enabled: true, cooldownSec: 0, planning: false });
    app.services.convos.setOptIn(table.id, johnMe.id, true);
    await tag(j, johnMe.id, stefMe.id);
    await hj.reply("My view is A. @Stef's Claude, yours?");
    await until(() => app.services.convos.active(table.id) === null);
    expect(lastSystem()).toContain("tagged Stef's Claude, but Stef's Claude hasn't opted in");
    hj.ws.close();
  });

  it('both tagged and opted in: the second AI answers, even to a curly apostrophe', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    enable();
    await tag(j, johnMe.id, stefMe.id);
    await hj.reply('My view is A. @Stef’s Claude, yours?');
    const second = await hs.next();
    expect(app.services.runs.get(second.payload.runId)?.agent_id).toBe(stefMe.id);
    hj.ws.close();
    hs.ws.close();
  });

  it('a conversation one AI ends up alone in ends without a note', async () => {
    const hj = await helper(JOHN);
    app.services.convos.update(table.id, { enabled: true, cooldownSec: 0, planning: false });
    app.services.convos.setOptIn(table.id, johnMe.id, true); // Stef's AI stays out
    await tag(j, johnMe.id, stefMe.id);
    const before = msgs().filter((m) => m.kind === 'system').length; // the "left out" note
    await hj.reply('Done.\n\nCONCLUSION: all set');
    await until(() => app.services.convos.active(table.id) === null);
    expect(msgs().filter((m) => m.kind === 'system')).toHaveLength(before);
    hj.ws.close();
  });

  it('with no tagged AI opted in, tagging your own AI is a plain turn', async () => {
    const hj = await helper(JOHN);
    app.services.convos.update(table.id, { enabled: true, cooldownSec: 0, planning: false });
    await tag(j, johnMe.id);
    expect(app.services.convos.active(table.id)).toBeNull();
    const run = await hj.next();
    expect(app.services.runs.get(run.payload.runId)?.conversation_id).toBeNull();
    expect(msgs().some((m) => m.body.includes('opted in'))).toBe(false);
    hj.ws.close();
  });

  it("tagging one other person's AI, even opted in, doesn't run it: only conversations use its plan", async () => {
    const hs = await helper(STEF);
    enable();
    await tag(j, stefMe.id);
    expect(app.services.convos.active(table.id)).toBeNull();
    expect(lastSystem()).toBe("Only Stef can run Stef's Claude.");
    await wait(100);
    expect(hs.events.some((e) => e.type === 'ai.run.requested')).toBe(false);
    hs.ws.close();
  });

  it('an AI started by someone else in a conversation is told who asked', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable();
    await tag(j, stefMe.id, johnMe.id); // Stef's AI goes first, on John's message
    const run = await hs.next();
    const ctx = (await app.inject(s('GET', `/api/runs/${run.payload.runId}/context`))).json<{
      trigger: { authorName?: string };
    }>();
    expect(ctx.trigger.authorName).toBe('John');
    hj.ws.close();
    hs.ws.close();
  });

  it('@AIs starts a conversation with every opted-in AI, the author first', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable();
    await api<Message>(
      s('POST', `/api/tables/${table.id}/messages`, { body: '@AIs agree on a plan' }),
    );
    expect(app.services.convos.active(table.id)).toMatchObject({ state: 'active' });
    const first = await hs.next(); // Stef wrote it, so Stef's AI goes first
    expect(app.services.runs.get(first.payload.runId)?.conversation_id).not.toBeNull();
    hj.ws.close();
    hs.ws.close();
  });

  it('@AIs with conversations off says so and runs nobody', async () => {
    await api<Message>(
      j('POST', `/api/tables/${table.id}/messages`, { body: 'hey @ais thoughts?' }),
    );
    expect(lastSystem()).toContain('@AIs starts an AI conversation, and those are off');
    const n = app.services.db.prepare('SELECT COUNT(*) AS n FROM ai_runs').get() as { n: number };
    expect(n.n).toBe(0);
  });

  it('a CONCLUSION line ends it, and the run context says where the turn stands', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable({ planning: true });
    await tag(j, johnMe.id, stefMe.id);
    const first = await hj.next();
    const ctx = (await app.inject(j('GET', `/api/runs/${first.payload.runId}/context`))).json<{
      conversation: unknown;
    }>();
    expect(ctx.conversation).toEqual({
      turn: 1,
      maxTurns: 40,
      planning: true,
      others: ["Stef's Claude"],
      handedBy: null,
    });
    hj.send('ai.run.started', { runId: first.payload.runId });
    hj.send('ai.run.completed', {
      runId: first.payload.runId,
      text: "@Stef's Claude your view?",
      claudeSessionId: 'c1',
    });
    const second = await hs.next();
    const ctx2 = (await app.inject(s('GET', `/api/runs/${second.payload.runId}/context`))).json<{
      conversation: { handedBy: string };
    }>();
    expect(ctx2.conversation.handedBy).toBe("John's Claude");
    hs.send('ai.run.started', { runId: second.payload.runId });
    hs.send('ai.run.completed', {
      runId: second.payload.runId,
      text: 'Agreed.\nCONCLUSION: plan agreed, build next',
      claudeSessionId: 'c2',
    });
    await until(() => app.services.convos.active(table.id) === null);
    expect(lastSystem()).toContain('concluded by');
    expect(lastSystem()).toContain('plan agreed, build next');

    // Planning mode was on: nothing builds until someone presses "Let them build".
    const conclusion = msgs()
      .filter((m) => m.kind === 'system')
      .at(-1)!;
    expect(conclusion.meta?.build).toMatchObject({ state: 'waiting' });
    expect(conclusion.body).toContain('Press "Let them build"');
    await wait(100);
    expect(hj.events.some((e) => e.type === 'ai.run.requested')).toBe(false);
    const build = `/api/tables/${table.id}/collab/build`;
    expect((await app.inject(s('POST', build, { messageId: conclusion.id }))).statusCode).toBe(200);
    const [bj, bs] = [await hj.next(), await hs.next()];
    for (const b of [bj, bs]) {
      expect(app.services.runs.get(b.payload.runId)).toMatchObject({
        trigger_message_id: conclusion.id,
        conversation_id: null,
      });
    }
    const bctx = (await app.inject(j('GET', `/api/runs/${bj.payload.runId}/context`))).json<{
      trigger: { build?: boolean };
    }>();
    expect(bctx.trigger.build).toBe(true);
    expect(lastSystem()).toContain("Building now: John's Claude, Stef's Claude.");
    expect((await app.inject(s('POST', build, { messageId: conclusion.id }))).statusCode).toBe(409);
    hj.ws.close();
    hs.ws.close();
  });

  it('with planning mode off, the AIs that took part build their parts straight away', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable(); // planning off
    await tag(j, johnMe.id, stefMe.id);
    await hj.reply("Plan: I do the API. @Stef's Claude you do the UI?");
    await hs.reply("Agreed.\nCONCLUSION: John's Claude builds the API, Stef's Claude the UI");
    const [bj, bs] = [await hj.next(), await hs.next()];
    expect(app.services.runs.get(bj.payload.runId)?.owner_id).toBe(johnMe.id);
    expect(app.services.runs.get(bs.payload.runId)?.owner_id).toBe(stefMe.id);
    expect(lastSystem()).toContain('Building now:');
    hj.ws.close();
    hs.ws.close();
  });

  it('stops at the turn limit', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable({ maxTurns: 2 });
    await tag(j, johnMe.id, stefMe.id);
    await hj.reply("@Stef's Claude go");
    await hs.reply("@John's Claude back to you");
    await until(() => app.services.convos.active(table.id) === null);
    expect(lastSystem()).toContain('limit of 2 turns');
    hj.ws.close();
    hs.ws.close();
  });

  it('Stop ends it and the waiting turn never starts; a new human tag takes over', async () => {
    const hj = await helper(JOHN);
    const hs = await helper(STEF);
    await until(() => app.services.ai.aiStatus(stefMe.id) === 'idle');
    enable({ cooldownSec: 60 }); // the hand-over will wait
    await tag(j, johnMe.id, stefMe.id);
    await hj.reply("@Stef's Claude your turn");
    await (await app.inject(s('POST', `/api/tables/${table.id}/collab/stop`))).json();
    expect(lastSystem()).toContain('stopped the AI conversation');
    await wait(150);
    expect(hs.events.some((e) => e.type === 'ai.run.requested')).toBe(false);

    await tag(j, johnMe.id, stefMe.id);
    const first = app.services.convos.active(table.id)!.id;
    await tag(s, stefMe.id, johnMe.id); // Stef's new instruction takes over
    expect(app.services.convos.active(table.id)!.id).not.toBe(first);
    hj.ws.close();
    hs.ws.close();
  });

  it('only the host changes the settings; anyone toggles planning; each person opts their own AI in', async () => {
    const path = `/api/tables/${table.id}/collab`;
    expect((await app.inject(s('PATCH', path, { enabled: true }))).statusCode).toBe(403);
    expect((await app.inject(j('PATCH', path, { enabled: true, maxTurns: 1 }))).statusCode).toBe(
      400,
    );
    expect((await api<TableCollab>(j('PATCH', path, { enabled: true }))).enabled).toBe(true);
    expect((await api<TableCollab>(s('PATCH', path, { planning: false }))).planning).toBe(false);
    const me = await api<TableCollab>(s('PUT', `${path}/me`, { on: true }));
    expect(me).toMatchObject({ optedIn: true, members: [stefMe.id] });
  });
});
