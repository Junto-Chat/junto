import { describe, expect, it } from 'vitest';
import {
  HelperToServer,
  LIMITS,
  makeEvent,
  newId,
  ServerToHelper,
  ServerToWeb,
  WebToServer,
} from '../src';

const msg = () => ({
  id: newId(),
  tableId: newId(),
  kind: 'ai' as const,
  authorUserId: null,
  aiOwnerId: newId(),
  body: 'done',
  meta: { usage: { input_tokens: 3 } },
  replyTo: null,
  runId: newId(),
  createdAt: 1,
  editedAt: null,
});

describe('ws envelope', () => {
  it('parses valid events from each direction', () => {
    expect(ServerToWeb.parse(makeEvent('message.created', { message: msg() })).type).toBe(
      'message.created',
    );
    expect(
      ServerToWeb.parse(makeEvent('ai.status', { ownerId: newId(), status: 'idle', queue: 0 })),
    ).toBeTruthy();
    expect(
      ServerToHelper.parse(
        makeEvent('ai.run.requested', {
          runId: newId(),
          tableId: newId(),
          triggerMessageId: newId(),
          sessionId: newId(),
          replyMessageId: newId(),
          mode: 'turn',
        }),
      ),
    ).toBeTruthy();
    expect(
      HelperToServer.parse(
        makeEvent('helper.hello', {
          version: '0.0.0',
          sshAlias: 'junto-john-ws',
          claudeOk: true,
          claudeVersion: '2.1.329',
          sshOk: true,
        }),
      ),
    ).toBeTruthy();
    expect(WebToServer.parse(makeEvent('typing', {}, newId())).tableId).toBeDefined();
  });

  it('parses presence.updated', () => {
    const users = [{ userId: newId(), online: true, helperConnected: false, aiStatus: 'offline' }];
    expect(ServerToWeb.parse(makeEvent('presence.updated', { users })).type).toBe(
      'presence.updated',
    );
    expect(
      ServerToWeb.safeParse(
        makeEvent('presence.updated', { users: [{ ...users[0], aiStatus: 'x' }] }),
      ).success,
    ).toBe(false);
  });

  it('parses activity with an id and defaults its status', () => {
    const e = HelperToServer.parse(
      makeEvent('ai.run.activity', {
        runId: newId(),
        activityId: 'toolu_1',
        kind: 'command',
        summary: 'ran: ls',
      }),
    );
    expect(e.type === 'ai.run.activity' && e.payload.status).toBe('running');
    expect(
      HelperToServer.safeParse(
        makeEvent('ai.run.activity', { runId: newId(), kind: 'command', summary: 'x' }),
      ).success,
    ).toBe(false);
  });

  it('rejects an unknown type', () => {
    expect(ServerToWeb.safeParse({ type: 'nope', payload: {}, ts: 1 }).success).toBe(false);
  });

  it('rejects an event from the wrong direction', () => {
    const cancel = makeEvent('ai.run.cancel', { runId: newId() });
    expect(ServerToHelper.safeParse(cancel).success).toBe(true);
    expect(HelperToServer.safeParse(cancel).success).toBe(false);
    expect(ServerToWeb.safeParse(cancel).success).toBe(false);
  });

  it('rejects a missing or invalid ts', () => {
    const { ts: _ts, ...noTs } = makeEvent('table.read', { lastReadMessageId: newId() });
    expect(WebToServer.safeParse(noTs).success).toBe(false);
    expect(WebToServer.safeParse({ ...noTs, ts: -1 }).success).toBe(false);
    expect(WebToServer.safeParse({ ...noTs, ts: 1.5 }).success).toBe(false);
  });

  it('rejects an invalid tableId', () => {
    expect(WebToServer.safeParse({ ...makeEvent('typing', {}), tableId: '../x' }).success).toBe(
      false,
    );
  });

  it('strips unknown fields on the envelope and payload', () => {
    const parsed = HelperToServer.parse({
      ...makeEvent('ai.run.started', { runId: newId(), extra: 1 }),
      sneaky: true,
    });
    expect(parsed).not.toHaveProperty('sneaky');
    expect(parsed.payload).not.toHaveProperty('extra');
  });

  it('rejects a too-long AI delta and a too-long final text', () => {
    const runId = newId();
    const big = 'a'.repeat(LIMITS.aiDeltaBytes + 1);
    expect(
      HelperToServer.safeParse(makeEvent('ai.run.delta', { runId, textChunk: big })).success,
    ).toBe(false);
    const huge = 'a'.repeat(LIMITS.storedMessageBodyBytes + 1);
    expect(
      HelperToServer.safeParse(
        makeEvent('ai.run.completed', { runId, text: huge, claudeSessionId: 's' }),
      ).success,
    ).toBe(false);
  });

  it('rejects a message.created carrying a too-long body', () => {
    const m = { ...msg(), body: 'a'.repeat(LIMITS.storedMessageBodyBytes + 1) };
    expect(ServerToWeb.safeParse(makeEvent('message.created', { message: m })).success).toBe(false);
  });
});
