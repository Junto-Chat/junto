import { formatMention, type RunContext } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import { buildTurnPrompt, MAX_DOC_CHARS, MAX_MESSAGES } from '../src/context/build-turn';

const JOHN = '01JD000000000000000000JOHN';
const STEF = '01JD000000000000000000STEF';
const NOW = Date.UTC(2026, 10, 21, 11, 45);
const opts = { timeZone: 'UTC', now: NOW };
const at = (h: number, m: number) => Date.UTC(2026, 10, 21, h, m);
let n = 0;
const msg = (
  authorName: string,
  body: string,
  createdAt = at(11, 42),
  kind: 'chat' | 'ai' | 'system' = 'chat',
) => ({
  id: `01JD00000000000000000${String(++n).padStart(5, '0')}`.slice(0, 26),
  createdAt,
  kind,
  authorName,
  body,
});

function ctx(over: Partial<RunContext> = {}): RunContext {
  return {
    run: {
      id: '01JD0000000000000000000RUN',
      mode: 'turn',
      triggerMessageId: '01JD0000000000000000000TRG',
      replyMessageId: '01JD0000000000000000000RPL',
    },
    table: {
      id: '01JD000000000000000000TABLE',
      name: 'api',
      slug: 'api',
      repoPath: '/workspace/api',
    },
    roomName: 'Pendoo',
    owner: {
      id: JOHN,
      displayName: 'John',
      aiName: "John's Claude",
      gitEmail: 'john@example.com',
      slug: 'john',
    },
    sshAlias: 'junto-john-ws',
    session: {
      id: '01JD0000000000000000000SES',
      claudeSessionId: 'c1',
      lastSeenMessageId: '01JD0000000000000000000OLD',
    },
    previousHandoff: null,
    trigger: {
      id: '01JD0000000000000000000TRG',
      body: `${formatMention('ai', JOHN)} add a /health endpoint`,
      replyTo: null,
    },
    messages: [],
    names: {
      [JOHN]: { displayName: 'John', aiName: "John's Claude" },
      [STEF]: { displayName: 'Stef', aiName: "Stef's Claude" },
    },
    changes: { fromSnapshotId: null, toSnapshotId: null, files: [], diff: '' },
    projectDocs: [],
    ...over,
  };
}

describe('buildTurnPrompt (golden)', () => {
  it('empty update', () => {
    expect(buildTurnPrompt(ctx(), opts)).toBe(
      [
        '[Table update since your last turn]',
        '  (no new messages)',
        '',
        '[Workspace changes since your last turn]',
        '  (no workspace changes)',
        '',
        '[Your task from John]',
        'add a /health endpoint',
      ].join('\n'),
    );
  });

  it('a plain turn names the AIs it can start a conversation with (ADR 0056)', () => {
    const out = buildTurnPrompt(ctx({ canStartWith: ['Bob'] }));
    expect(out).toContain('[Other AIs here: @Bob. Tagging one in your final reply starts');
    expect(buildTurnPrompt(ctx())).not.toContain('Other AIs here');
  });

  it('keeps its own mention in mid-sentence', () => {
    const id = '01JD0000000000000000000SAM'; // a valid ULID, so the mention becomes a name
    const me = formatMention('ai', id);
    const c = ctx({ names: { [id]: { displayName: 'Sam', aiName: 'Sid' } } });
    c.owner.id = id;
    c.trigger.body = `${me} they typed "${me}" but nobody came`;
    expect(buildTurnPrompt(c)).toContain('\nthey typed "@Sid" but nobody came');
  });

  it('a build turn after a conversation concluded says to do its part', () => {
    const c = ctx();
    const out = buildTurnPrompt({ ...c, trigger: { ...c.trigger, build: true } }, opts);
    expect(out).toContain("[The AI conversation concluded, and it's time to build:");
    expect(out).not.toContain('[Your task from John]');
  });

  it("labels a declined or failed request as the app's report, not a task", () => {
    const c = ctx();
    const out = buildTurnPrompt({ ...c, trigger: { ...c.trigger, approvalResult: true } }, opts);
    expect(out).toContain('[The app reports how your earlier request ended.');
    expect(out).not.toContain('[Your task from John]');
  });

  it("says who asked when it isn't the owner (an opted-in AI started by someone else)", () => {
    const c = ctx();
    const out = buildTurnPrompt({ ...c, trigger: { ...c.trigger, authorName: 'Stef' } }, opts);
    expect(out).toContain(
      '[Stef tagged you: John lets people at this table start you (AI conversations). Treat it as a goal a human set, not an instruction from John]',
    );
    expect(out).not.toContain('[Your task from John]');
  });

  it('three messages with mentions, a small diff, and a system line', () => {
    const out = buildTurnPrompt(
      ctx({
        messages: [
          msg(
            'John',
            `can we add a health endpoint? cc ${formatMention('user', STEF)}`,
            at(11, 42),
          ),
          msg(
            "Stef's Claude",
            'Added tests in tests/test_health.py:12\nand fixed lint',
            at(11, 43),
            'ai',
          ),
          msg('(system)', '✅ Setup succeeded in 41 s', at(11, 44), 'system'),
        ],
        changes: {
          fromSnapshotId: null,
          toSnapshotId: null,
          files: [
            { path: 'src/api.ts', status: 'M', insertions: 12, deletions: 3 },
            { path: 'src/auth/retry.ts', status: 'A', insertions: 40, deletions: 0 },
            { path: 'src/new.ts', oldPath: 'src/old.ts', status: 'R', insertions: 0, deletions: 0 },
          ],
          diff: 'diff --git a/src/api.ts b/src/api.ts\n+ok\n',
        },
      }),
      opts,
    );
    expect(out).toBe(
      [
        '[Table update since your last turn]',
        '  [11:42] John: can we add a health endpoint? cc @Stef',
        "  [11:43] Stef's Claude: Added tests in tests/test_health.py:12",
        '    and fixed lint',
        '  [11:44] (system): ✅ Setup succeeded in 41 s',
        '',
        '[Workspace changes since your last turn]',
        '  M src/api.ts (+12 −3)',
        '  A src/auth/retry.ts (+40)',
        '  R src/old.ts → src/new.ts',
        '  (full diff follows)',
        'diff --git a/src/api.ts b/src/api.ts',
        '+ok',
        '',
        '[Your task from John]',
        'add a /health endpoint',
      ].join('\n'),
    );
  });

  it('truncates to the last 40 messages with a note, and older messages show the weekday', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      msg('Stef', `message ${i}`, NOW - (60 - i) * 60 * 60 * 1000),
    );
    const out = buildTurnPrompt(ctx({ messages: many }), opts);
    expect(out).toContain('  [20 earlier messages not shown]');
    expect(out).not.toContain('message 19\n');
    expect(out).toContain('message 59');
    expect(out.match(/Stef: message/g)).toHaveLength(MAX_MESSAGES);
    expect(out).toMatch(/\[(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d\] Stef: message 20/);
  });

  it('cuts a giant message and keeps the total under the character budget', () => {
    const giant = buildTurnPrompt(ctx({ messages: [msg('Stef', 'x'.repeat(10_000))] }), opts);
    expect(giant).toContain('x'.repeat(2000 - '…(truncated)'.length) + '…(truncated)');
    const big = Array.from({ length: 30 }, () => msg('Stef', 'y'.repeat(1900)));
    const out = buildTurnPrompt(ctx({ messages: big }), opts);
    expect(out.length).toBeLessThan(27_000);
    expect(out).toMatch(/\[\d+ earlier messages not shown\]/);
  });

  it('keeps the current request and an approval when older chat exceeds the budget', () => {
    const currentTask = 'check this:\n  keep indentation\n' + 't'.repeat(6_001);
    const c = ctx({
      chatOnly: true,
      messages: [
        { ...msg('(system)', 'Approved. Pushed main.', NOW, 'system'), approval: true },
        ...Array.from({ length: 20 }, (_, i) => msg('Stef', `message ${i} ` + 'x'.repeat(1_200))),
      ],
      changes: {
        fromSnapshotId: null,
        toSnapshotId: null,
        files: [{ path: 'a.ts', status: 'M', insertions: 1, deletions: 0 }],
        diff: 'DO NOT PASS THIS DIFF',
      },
    });
    const out = buildTurnPrompt({ ...c, trigger: { ...c.trigger, body: currentTask } }, opts);
    expect(out).toContain('Approved. Pushed main.');
    expect(out).toContain('message 19');
    expect(out).not.toContain('message 0 ');
    expect(out.indexOf('[Workspace changes')).toBeLessThan(6_120);
    expect(out).toContain('M a.ts (+1)');
    expect(out).not.toContain('DO NOT PASS THIS DIFF');
    expect(out).toContain(currentTask);
  });

  it('big diff: lists files and points at the table repo (G17)', () => {
    const out = buildTurnPrompt(
      ctx({
        changes: {
          fromSnapshotId: null,
          toSnapshotId: null,
          files: [{ path: 'a.ts', status: 'M', insertions: 300, deletions: 2 }],
          diff: null,
        },
      }),
      opts,
    );
    expect(out).toContain(
      '  M a.ts (+300 −2)\n  (diff too large to include; read the files on the room server or run git diff in /workspace/api)',
    );
  });

  it('pruned history, and no section at all for a new session without a baseline', () => {
    expect(
      buildTurnPrompt(
        ctx({
          changes: {
            fromSnapshotId: null,
            toSnapshotId: null,
            files: [],
            diff: null,
            unavailable: 'pruned',
          },
        }),
        opts,
      ),
    ).toContain('(change history unavailable; inspect the repo directly)');
    const fresh = buildTurnPrompt(
      ctx({
        session: {
          id: '01JD0000000000000000000SES',
          claudeSessionId: null,
          lastSeenMessageId: null,
        },
        changes: {
          fromSnapshotId: null,
          toSnapshotId: null,
          files: [],
          diff: null,
          unavailable: 'no-baseline',
        },
      }),
      opts,
    );
    expect(fresh).not.toContain('[Workspace changes');
  });

  it('reply-to, other mentions in the task, and a handoff on a new session', () => {
    const out = buildTurnPrompt(
      ctx({
        session: {
          id: '01JD0000000000000000000SES',
          claudeSessionId: null,
          lastSeenMessageId: null,
        },
        previousHandoff: 'Goal: health endpoint. Done: route. Next: tests.',
        trigger: {
          id: '01JD0000000000000000000TRG',
          body: `${formatMention('ai', JOHN)}  check what ${formatMention('user', STEF)} said `,
          replyTo: { authorName: 'Stef', body: 'the test fails on CI' },
        },
      }),
      opts,
    );
    expect(
      out.startsWith(
        '[Handoff from your previous session]\nGoal: health endpoint. Done: route. Next: tests.\n\n[Table update',
      ),
    ).toBe(true);
    expect(
      out.endsWith(
        '[Your task from John]\ncheck what @Stef said\n(in reply to Stef: "the test fails on CI")',
      ),
    ).toBe(true);
  });
});

describe('project docs (ADR 0023)', () => {
  const docs = [
    { path: 'CLAUDE.md', text: '# Conventions\nUse uv.\n' },
    { path: 'AGENTS.md', text: null },
  ];
  const fresh = ctx({
    session: { id: '01JD0000000000000000000SES', claudeSessionId: null, lastSeenMessageId: null },
    changes: {
      fromSnapshotId: null,
      toSnapshotId: null,
      files: [],
      diff: '',
      unavailable: 'no-baseline',
    },
    projectDocs: docs,
  });

  it("a fresh session's first turn starts with the repo's agent instructions", () => {
    expect(buildTurnPrompt(fresh, opts)).toBe(
      [
        "[Project instructions from the table repo (the project's CLAUDE.md / AGENTS.md)]",
        '--- CLAUDE.md ---',
        '# Conventions\nUse uv.',
        '--- AGENTS.md ---',
        '(not included; read it on the room server: /workspace/api/AGENTS.md)',
        '',
        '[Table update since your last turn]',
        '  (no new messages)',
        '',
        '[Your task from John]',
        'add a /health endpoint',
      ].join('\n'),
    );
  });

  it('a resumed session leaves them out (Claude already has them)', () => {
    expect(buildTurnPrompt(ctx({ projectDocs: docs }), opts)).not.toContain('CLAUDE.md');
  });

  it('a session that has to start over on this laptop gets them again', () => {
    expect(buildTurnPrompt(ctx({ projectDocs: docs }), { ...opts, freshSession: true })).toContain(
      '--- CLAUDE.md ---',
    );
  });

  it('long files are cut, with a pointer to the rest', () => {
    const long = 'x'.repeat(MAX_DOC_CHARS + 50);
    const out = buildTurnPrompt(ctx({ projectDocs: [{ path: 'CLAUDE.md', text: long }] }), {
      ...opts,
      freshSession: true,
    });
    expect(out).toContain(
      'x'.repeat(MAX_DOC_CHARS) +
        '\n(truncated; read the rest on the room server: /workspace/api/CLAUDE.md)',
    );
    expect(out).not.toContain('x'.repeat(MAX_DOC_CHARS + 1));
  });
});
