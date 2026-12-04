import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatMention, type HelperToServer, type RunContext } from '@junto/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { RunManager } from '../src/runs/run-manager';
import { HANDOFF_PROMPT } from '../src/prompts/handoff';
import { PROMPT_HASH } from '../src/prompts/system';

const FAKE = join(import.meta.dirname, 'fake-claude.mjs');
const fixture = (n: string) => join(import.meta.dirname, 'fixtures', `${n}.jsonl`);
const OWNER = '01JD000000000000000000JOHN';
const ids = {
  runId: '01JD0000000000000000000RUN',
  tableId: '01JD000000000000000000TABLE',
  triggerMessageId: '01JD0000000000000000000TRG',
  sessionId: '01JD0000000000000000000SES',
  replyMessageId: '01JD0000000000000000000RPL',
  mode: 'turn' as const,
};

function ctx(claudeSessionId: string | null): RunContext {
  return {
    run: {
      id: ids.runId,
      mode: 'turn',
      triggerMessageId: ids.triggerMessageId,
      replyMessageId: ids.replyMessageId,
    },
    table: { id: ids.tableId, name: 'api', slug: 'api', repoPath: '/workspace/api' },
    owner: {
      id: OWNER,
      displayName: 'John',
      aiName: "John's Claude",
      gitEmail: 'john@example.com',
      slug: 'john',
    },
    roomName: 'Pendoo',
    sshAlias: 'junto-fixture-ws',
    session: {
      id: ids.sessionId,
      claudeSessionId,
      lastSeenMessageId: claudeSessionId ? '01JD0000000000000000000OLD' : null,
    },
    previousHandoff: null,
    trigger: {
      id: ids.triggerMessageId,
      body: `${formatMention('ai', OWNER)} run echo hi`,
      replyTo: null,
    },
    messages: [],
    names: { [OWNER]: { displayName: 'John', aiName: "John's Claude" } },
    changes: { fromSnapshotId: null, toSnapshotId: null, files: [], diff: '' },
    projectDocs: [{ path: 'CLAUDE.md', text: 'Use uv, never pip.' }],
  };
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

async function run(opts: {
  fixture: string;
  claudeSessionId?: string | null;
  chatOnly?: true;
  resumableThreadKey?: string;
  mode?: RunContext['run']['mode'];
  /** RunContext.session.promptHash (ADR 0035): undefined = an older server that doesn't send it. */
  promptHash?: string | null;
  env?: Record<string, string>;
  cancelAfterMs?: number;
  agentSettings?: Pick<Parameters<RunManager['start']>[0], 'model' | 'effort'>;
  laptopModel?: string;
}) {
  const rec = mkdtempSync(join(tmpdir(), 'junto-fake-'));
  Object.assign(process.env, {
    FAKE_CLAUDE_FIXTURE: fixture(opts.fixture),
    FAKE_CLAUDE_RECORD: rec,
    ...opts.env,
  });
  const events: HelperToServer[] = [];
  const m = new RunManager({
    claudePath: FAKE,
    scratchRoot: join(rec, 'scratch'),
    hookCommand: ['/usr/local/bin/junto'],
    ...(opts.laptopModel ? { model: opts.laptopModel } : {}),
    fetchContext: () => {
      const c = ctx(opts.claudeSessionId ?? null);
      if ('promptHash' in opts) c.session.promptHash = opts.promptHash;
      if (opts.chatOnly) {
        c.chatOnly = true;
        if (opts.resumableThreadKey) c.session.resumableThreadKey = opts.resumableThreadKey;
        c.previousHandoff = 'Old handoff';
        c.messages = [
          {
            id: ids.triggerMessageId,
            body: 'Prior chat reply',
            kind: 'ai',
            authorName: 'John’s Claude',
            createdAt: Date.now(),
          },
          {
            id: ids.replyMessageId,
            body: 'New chat update',
            kind: 'chat',
            authorName: 'John',
            createdAt: Date.now(),
            sinceLastTurn: true,
          },
          {
            id: ids.sessionId,
            body: 'Approved and deployed',
            kind: 'system',
            authorName: 'John',
            createdAt: Date.now(),
            approval: true,
          },
        ];
      }
      return Promise.resolve(c);
    },
    send: (e) => events.push(e),
    killGraceMs: 200,
  });
  const done = m.start({ ...ids, mode: opts.mode ?? ids.mode, ...opts.agentSettings });
  if (opts.cancelAfterMs) setTimeout(() => m.cancel(ids.runId), opts.cancelAfterMs);
  await done;
  // A cancel can land before the fake even recorded its call (busy machine): no calls then.
  const callsFile = join(rec, 'calls.jsonl');
  const calls = existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[]; stdin: string; cwd: string })
    : [];
  return { events, calls, types: events.map((e) => e.type) };
}

describe('RunManager (fake claude)', () => {
  it('a new session: flags, prompts on stdin, streamed events, completion', async () => {
    const { events, calls, types } = await run({ fixture: 'ssh' });
    const { args, stdin, cwd } = calls[0]!;
    expect(args).toContain('--session-id');
    expect(args).not.toContain('--resume');
    expect(args).not.toContain('--bare');
    for (const f of ['-p', '--verbose', '--include-partial-messages', '--strict-mcp-config'])
      expect(args).toContain(f);
    expect(args[args.indexOf('--tools') + 1]).toBe('Bash');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Bash(ssh junto-fixture-ws *)');
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain("You are John's Claude");
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!) as {
      hooks: { PreToolUse: { hooks: { command: string }[] }[] };
    };
    expect(settings.hooks.PreToolUse[0]!.hooks[0]!.command).toBe(
      "'/usr/local/bin/junto' 'hook' 'pretooluse' '--alias' 'junto-fixture-ws'",
    );
    expect(stdin).toContain('[Your task from John]\nrun echo hi');
    expect(stdin).toContain('--- CLAUDE.md ---\nUse uv, never pip.');
    expect(cwd.endsWith('/scratch/api')).toBe(true);

    expect(types[0]).toBe('ai.run.started');
    expect(types).toContain('session.updated');
    expect(types).toContain('ai.run.delta');
    const acts = events.filter((e) => e.type === 'ai.run.activity');
    expect(acts[0]!.payload).toMatchObject({ summary: 'ran: echo hi', status: 'running' });
    expect(acts[1]!.payload).toMatchObject({ status: 'error' });
    const completed = events.at(-1)!;
    expect(completed.type).toBe('ai.run.completed');
    if (completed.type === 'ai.run.completed') {
      expect(completed.payload.text).toContain('could not be resolved');
      expect(completed.payload.usage?.costUsd).toBeGreaterThan(0);
    }
  });

  it('resumes an existing session and reports its cached context tokens', async () => {
    const { calls, events } = await run({
      fixture: 'resumed',
      claudeSessionId: 'abc-123',
      agentSettings: { model: 'opus', effort: 'high' },
      laptopModel: 'sonnet',
    });
    expect(calls[0]!.args.slice(-4)).toEqual(['--model', 'opus', '--effort', 'high']);
    expect(
      calls[0]!.args.slice(
        calls[0]!.args.indexOf('--resume'),
        calls[0]!.args.indexOf('--resume') + 2,
      ),
    ).toEqual(['--resume', 'abc-123']);
    expect(events.at(-1)).toMatchObject({
      type: 'ai.run.completed',
      payload: { usage: { contextTokens: 5870 } },
    });
  });

  it('starts a fresh thread for both a chat-only tag and its compression handoff', async () => {
    for (const mode of ['turn', 'handoff'] as const) {
      const { calls, events } = await run({
        fixture: 'simple',
        claudeSessionId: 'old-provider-thread',
        promptHash: null,
        chatOnly: true,
        mode,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.args).toContain('--session-id');
      expect(calls[0]!.args).not.toContain('--resume');
      expect(calls[0]!.stdin).toContain('Prior chat reply');
      expect(calls[0]!.stdin.includes(HANDOFF_PROMPT)).toBe(mode === 'handoff');
      expect(calls[0]!.stdin.includes('run echo hi')).toBe(mode === 'turn');
      expect(events.at(-1)?.type).toBe('ai.run.completed');
    }
  });

  it('resumes a matching bounded thread with incremental chat and approval outcomes', async () => {
    const first = await run({ fixture: 'resumed', chatOnly: true });
    const completed = first.events.at(-1);
    if (completed?.type !== 'ai.run.completed') throw new Error('First turn did not complete');
    const { claudeSessionId, usage } = completed.payload;
    expect(usage?.threadKey).toHaveLength(64);
    const options = { fixture: 'resumed', chatOnly: true as const, claudeSessionId };
    const metadata = {
      ...options,
      ...(usage?.threadKey && { resumableThreadKey: usage.threadKey }),
    };
    const { calls } = await run(metadata);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['--resume', claudeSessionId]));
    expect(calls[0]!.stdin).toContain('New chat update');
    expect(calls[0]!.stdin).toContain('Approved and deployed');
    expect(calls[0]!.stdin).toContain('run echo hi');
    expect(calls[0]!.stdin).not.toContain('Prior chat reply');
    expect(calls[0]!.stdin).not.toContain('Old handoff');
    expect(calls[0]!.stdin).not.toContain('--- CLAUDE.md ---');

    const changed = await run({ ...metadata, agentSettings: { model: 'opus' } });
    expect(changed.calls[0]!.args).not.toContain('--resume');
    expect(changed.calls[0]!.stdin).toContain('Prior chat reply');
    expect(changed.calls[0]!.stdin).toContain('Old handoff');
    expect(changed.calls[0]!.stdin).toContain('--- CLAUDE.md ---');

    const missing = await run({
      ...metadata,
      fixture: 'bad-resume',
      env: { FAKE_CLAUDE_STDERR: 'No conversation found with session ID: abc' },
    });
    expect(missing.calls).toHaveLength(2);
    expect(missing.calls[0]!.stdin).not.toContain('Prior chat reply');
    expect(missing.calls[1]!.stdin).toContain('Prior chat reply');
  });

  it('a blocked command shows as blocked with the reason', async () => {
    const { events } = await run({ fixture: 'denied' });
    const blocked = events.find(
      (e) => e.type === 'ai.run.activity' && e.payload.status === 'blocked',
    );
    expect(blocked?.type === 'ai.run.activity' && blocked.payload.summary).toContain(
      `Only "ssh junto-fixture-ws '<command>'" is allowed.`,
    );
  });

  it('a session missing on this laptop retries once as a new session', async () => {
    // First call fails like a bad --resume; the retry replays a good fixture.
    const { calls, events } = await run({
      fixture: 'bad-resume',
      claudeSessionId: 'gone',
      env: {
        FAKE_CLAUDE_STDERR: 'No conversation found with session ID: gone',
        FAKE_CLAUDE_EXIT: '1',
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args).toContain('--session-id');
    expect(calls[1]!.stdin).toContain("wasn't found on this laptop");
    // The resumed attempt already had the repo's CLAUDE.md; the fresh retry needs it again (ADR 0023).
    expect(calls[0]!.stdin).not.toContain('--- CLAUDE.md ---');
    expect(calls[1]!.stdin).toContain('--- CLAUDE.md ---');
    expect(
      events.some(
        (e) =>
          e.type === 'ai.run.activity' && e.payload.summary.includes('previous session not found'),
      ),
    ).toBe(true);
  });

  it('exit without a result fails with scrubbed stderr', async () => {
    const { events } = await run({
      fixture: 'denied',
      env: {
        FAKE_CLAUDE_FIXTURE: join(import.meta.dirname, 'fixtures', 'bad-resume.stderr'),
        FAKE_CLAUDE_STDERR: 'boom gho_' + 'a'.repeat(36),
        FAKE_CLAUDE_EXIT: '3',
      },
    });
    const failed = events.at(-1)!;
    expect(failed.type).toBe('ai.run.failed');
    if (failed.type === 'ai.run.failed') {
      expect(failed.payload.error).toContain('exited with code 3');
      expect(failed.payload.error).not.toContain('gho_');
    }
  });

  it('cancel kills the process group and reports cancelled', async () => {
    const { events } = await run({
      fixture: 'simple',
      env: { FAKE_CLAUDE_HANG: '1' },
      cancelAfterMs: 300,
    });
    expect(events.at(-1)).toMatchObject({ type: 'ai.run.failed', payload: { error: 'cancelled' } });
  });
});

describe('RunManager cancel before spawn', () => {
  it('a cancel during the context fetch never starts Claude', async () => {
    const rec = mkdtempSync(join(tmpdir(), 'junto-fake-'));
    Object.assign(process.env, { FAKE_CLAUDE_FIXTURE: fixture('simple'), FAKE_CLAUDE_RECORD: rec });
    const events: HelperToServer[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const m = new RunManager({
      claudePath: FAKE,
      scratchRoot: join(rec, 'scratch'),
      hookCommand: ['junto'],
      fetchContext: async () => {
        await gate;
        return ctx(null);
      },
      send: (e) => events.push(e),
    });
    const done = m.start(ids);
    m.cancel(ids.runId);
    release();
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'ai.run.failed', payload: { error: 'cancelled' } });
    expect(() => readFileSync(join(rec, 'calls.jsonl'))).toThrow(); // never spawned
  });
});

describe('several tables at once (ADR 0032)', () => {
  it('runs up to maxParallel at once, refuses more, and gives each Claude its JUNTO_RUN_ID', async () => {
    const rec = mkdtempSync(join(tmpdir(), 'junto-fake-'));
    Object.assign(process.env, {
      FAKE_CLAUDE_FIXTURE: fixture('simple'),
      FAKE_CLAUDE_RECORD: rec,
      FAKE_CLAUDE_DELAY_MS: '40',
    });
    const events: HelperToServer[] = [];
    const m = new RunManager({
      claudePath: FAKE,
      scratchRoot: join(rec, 'scratch'),
      hookCommand: ['/usr/local/bin/junto'],
      fetchContext: () => Promise.resolve(ctx(null)),
      send: (e) => events.push(e),
      maxParallel: 2,
    });
    const run = (n: string) => ({ ...ids, runId: `01JD000000000000000000RUN${n}` });
    const a = m.start(run('A'));
    const b = m.start(run('B'));
    expect(m.busy).toBe(true);
    await m.start(run('C')); // a third, while two run
    await Promise.all([a, b]);
    const failed = events.filter((e) => e.type === 'ai.run.failed').map((e) => e.payload);
    expect(failed).toEqual([{ runId: run('C').runId, error: 'helper busy' }]);
    const done = events.filter((e) => e.type === 'ai.run.completed').map((e) => e.payload.runId);
    expect(done.sort()).toEqual([run('A').runId, run('B').runId]);
    const calls = readFileSync(join(rec, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { runId: string | null });
    expect(calls.map((c) => c.runId).sort()).toEqual([run('A').runId, run('B').runId]);
    expect(m.busy).toBe(false);
  });
});

describe('refreshing sessions when the instructions change (ADR 0035)', () => {
  it('summarises an old session (no fingerprint yet), then continues in a fresh one with the summary', async () => {
    const { events, calls } = await run({
      fixture: 'simple',
      claudeSessionId: 'old-claude',
      promptHash: null,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['--resume', 'old-claude']));
    expect(calls[0]!.stdin).toBe(HANDOFF_PROMPT);
    expect(calls[1]!.args).toContain('--session-id');
    expect(calls[1]!.args).not.toContain('old-claude');
    expect(calls[1]!.stdin).toContain(
      '[Handoff from your previous session: your instructions were updated',
    );
    const updated = events.find((e) => e.type === 'session.updated');
    expect(updated?.payload).toMatchObject({ promptHash: PROMPT_HASH, refreshed: true });
    const refresh = events.filter(
      (e) => e.type === 'ai.run.activity' && e.payload.activityId.startsWith('refresh-'),
    );
    expect(refresh.at(-1)?.payload).toMatchObject({ status: 'done' });
    expect(events.at(-1)?.type).toBe('ai.run.completed');
  });

  it('resumes as usual when the fingerprint matches', async () => {
    const { calls } = await run({
      fixture: 'simple',
      claudeSessionId: 'cur',
      promptHash: PROMPT_HASH,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['--resume', 'cur']));
  });

  it('never refreshes with an older server that sends no fingerprint', async () => {
    const { calls } = await run({ fixture: 'simple', claudeSessionId: 'cur' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['--resume', 'cur']));
  });
});

describe('cancel and reconnect (ADR 0036)', () => {
  it('answers a cancel for a run it does not have, and lists its active runs', () => {
    const events: HelperToServer[] = [];
    const m = new RunManager({
      claudePath: FAKE,
      scratchRoot: tmpdir(),
      hookCommand: ['/usr/local/bin/junto'],
      fetchContext: () => Promise.resolve(ctx(null)),
      send: (e) => events.push(e),
    });
    expect(m.activeRunIds).toEqual([]);
    m.cancel('01JD0000000000000000GHOST0');
    expect(events).toEqual([
      expect.objectContaining({
        type: 'ai.run.failed',
        payload: { runId: '01JD0000000000000000GHOST0', error: 'cancelled' },
      }),
    ]);
  });
});
