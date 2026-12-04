import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blockedReason } from '../src/claude/stream-parser';
import {
  codexBlocked,
  codexHooks,
  codexMadeFiles,
  codexProvider,
  createCodexParser,
  unwrapShell,
} from '../src/providers/codex';

// ADR 0045 (Phase 1d): Codex 0.172. Its hook input (tool_name "Bash", tool_input.command) was checked on
// a signed-in laptop; the event shapes come from `codex exec --json`.
describe('Codex adapter', () => {
  it('parses a turn: session, commands (unwrapped), the reply and the usage', () => {
    const p = createCodexParser();
    const out = [
      { type: 'thread.started', thread_id: 't-1' },
      { type: 'turn.started' },
      {
        type: 'item.started',
        item: {
          id: 'i1',
          type: 'command_execution',
          command: "/bin/bash -lc 'ssh a '\\''ls'\\'''",
          status: 'in_progress',
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'i1',
          type: 'command_execution',
          aggregated_output: 'f.txt',
          exit_code: 0,
          status: 'completed',
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'i2',
          type: 'command_execution',
          aggregated_output: 'Command blocked by PreToolUse hook: Only "ssh a…"',
          exit_code: null,
          status: 'failed',
        },
      },
      { type: 'error', message: 'Reconnecting... 1/5' },
      { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Done.' } },
      {
        type: 'turn.completed',
        usage: {
          input_tokens: 50,
          cached_input_tokens: 30,
          cache_write_input_tokens: 5,
          output_tokens: 7,
        },
      },
    ].flatMap((e) => p.line(JSON.stringify(e)));
    expect(out).toEqual([
      { type: 'init', sessionId: 't-1' },
      { type: 'tool_start', id: 'i1', name: 'Bash', input: { command: "ssh a 'ls'" } },
      { type: 'tool_result', id: 'i1', output: 'f.txt', isError: false },
      {
        type: 'tool_result',
        id: 'i2',
        output: 'Command blocked by PreToolUse hook: Only "ssh a…"',
        isError: true,
      },
      { type: 'delta', text: 'Done.' },
      { type: 'text', text: 'Done.' },
      {
        type: 'result',
        isError: false,
        subtype: 'success',
        result: null,
        sessionId: 't-1',
        numTurns: 1,
        inputTokens: 15,
        cacheReadTokens: 30,
        cacheWriteTokens: 5,
        outputTokens: 7,
      },
    ]);
    expect(blockedReason('Command blocked by PreToolUse hook: Only "ssh a…"')).toBe(
      'Only "ssh a…"',
    );
  });

  it('real output from a signed-in run: the allowed command ran, the blocked one only in the log', () => {
    const p = createCodexParser();
    const out = [
      '{"type":"item.started","item":{"id":"item_3","type":"command_execution","command":"/usr/bin/bash -lc \'echo JUNTO_ALLOW\'","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
      '{"type":"item.completed","item":{"id":"item_3","type":"command_execution","command":"/usr/bin/bash -lc \'echo JUNTO_ALLOW\'","aggregated_output":"JUNTO_ALLOW\\n","exit_code":0,"status":"completed"}}',
    ].flatMap((l) => p.line(l));
    expect(out).toEqual([
      { type: 'tool_start', id: 'item_3', name: 'Bash', input: { command: 'echo JUNTO_ALLOW' } },
      { type: 'tool_result', id: 'item_3', output: 'JUNTO_ALLOW\n', isError: false },
    ]);
    const log =
      '2026-11-26T20:04:14.158309Z ERROR codex_core::tools::router: error=Command blocked by PreToolUse hook: Blocked by the junto test hook.. Command: echo JUNTO_BLOCK';
    expect(codexBlocked(log, 1)).toEqual([
      { type: 'tool_start', id: 'blocked-1', name: 'Bash', input: { command: 'echo JUNTO_BLOCK' } },
      {
        type: 'tool_result',
        id: 'blocked-1',
        output: 'Command blocked by PreToolUse hook: Blocked by the junto test hook.',
        isError: true,
      },
    ]);
    expect(codexBlocked('Reading additional input from stdin...', 2)).toEqual([]);
  });

  it('reads the last request size from the right Codex thread', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'junto-codex-usage-'));
    try {
      const folder = join(scratch, '.codex-home', 'sessions', '2026', '11', '26');
      await mkdir(folder, { recursive: true });
      const usage = (total: number) =>
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { total_tokens: 900_000 },
              last_token_usage: { total_tokens: total },
            },
          },
        });
      await writeFile(join(folder, 'rollout-other.jsonl'), usage(300_000));
      await writeFile(
        join(folder, 'rollout-t-1.jsonl'),
        [usage(109_000), usage(70_000), '{truncated'].join('\n'),
      );
      expect(await codexProvider.readContextTokens!(scratch, 't-1')).toBe(70_000);
      expect(await codexProvider.readContextTokens!(scratch, 't-2')).toBeUndefined();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('a failed turn is an error result', () => {
    const p = createCodexParser();
    p.line(JSON.stringify({ type: 'thread.started', thread_id: 't-2' }));
    expect(
      p.line(JSON.stringify({ type: 'turn.failed', error: { message: '401 Unauthorized' } })),
    ).toEqual([
      {
        type: 'result',
        isError: true,
        subtype: 'error',
        result: '401 Unauthorized',
        sessionId: 't-2',
      },
    ]);
  });

  it('unwraps bash -lc', () => {
    expect(unwrapShell("bash -lc 'echo hi'")).toBe('echo hi');
    expect(unwrapShell('/bin/zsh -lc "echo \\"hi\\""')).toBe('echo "hi"');
    expect(unwrapShell("ssh a 'ls'")).toBe("ssh a 'ls'");
  });

  it('runs with our guard as its PreToolUse hook, in a Codex home of its own', () => {
    expect(codexHooks(['junto'], 'junto-x-ws')).toContain("'pretooluse' '--alias' 'junto-x-ws'");
    const o = {
      sessionId: 't-1',
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'go',
    };
    const fresh = codexProvider.launch({ ...o, resume: false });
    expect(fresh.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(fresh.args).toEqual(
      expect.arrayContaining(['--dangerously-bypass-hook-trust', 'approval_policy="never"']),
    );
    expect(fresh.args.at(-1)).toBe('-'); // the turn on stdin
    expect(fresh.env).toEqual({ CODEX_HOME: '/tmp/x/.codex-home' });
    expect(Object.keys(fresh.files ?? {})).toEqual(['AGENTS.md', '.codex-home/hooks.json']);
    expect(Object.keys(fresh.links ?? {})).toEqual([
      '.codex-home/auth.json',
      '.codex-home/config.toml',
    ]);
    expect(codexProvider.launch({ ...o, resume: true }).args.slice(0, 3)).toEqual([
      'exec',
      'resume',
      't-1',
    ]);
  });
});

// ADR 0050: Codex's built-in image tool (ChatGPT sign-in) saves into $CODEX_HOME/generated_images.
describe('Codex images', () => {
  it('turns the image tool on and tells the agent where its images go', () => {
    const l = codexProvider.launch({
      sessionId: 's',
      resume: false,
      systemPrompt: 'RULES',
      alias: 'junto-x',
      hookCommand: ['junto'],
      cwd: '/tmp/scratch',
      prompt: 'p',
    });
    expect(l.args.join(' ')).toContain('features.image_generation=true');
    expect(l.files!['AGENTS.md']).toMatch(/^RULES[\s\S]*generated\//);
  });

  it("collects this turn's images, oldest first, and skips older and non-image files", async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'codex-img-'));
    try {
      const dir = join(cwd, '.codex-home', 'generated_images', 'thread-1');
      await mkdir(dir, { recursive: true });
      const since = Date.now() - 10_000;
      for (const [name, age] of [
        ['old.png', 60],
        ['b.png', 2],
        ['a.webp', 5],
        ['notes.txt', 1],
      ] as const) {
        const f = join(dir, name);
        await writeFile(f, 'x');
        const t = (Date.now() - age * 1000) / 1000;
        await utimes(f, t, t);
      }
      const files = await codexMadeFiles(cwd, since);
      expect(files.map((f) => f.slice(dir.length + 1))).toEqual(['a.webp', 'b.png']);
      expect(await codexMadeFiles(join(cwd, 'missing'), since)).toEqual([]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('leaves the ChatGPT sign-in out in API-key mode (ADR 0050)', () => {
    const o = {
      sessionId: 's',
      resume: false,
      systemPrompt: 'SYS',
      alias: 'junto-ws',
      hookCommand: ['/usr/bin/junto'],
      cwd: '/tmp/s',
      prompt: 'TURN',
    };
    expect(codexProvider.launch(o).links?.['.codex-home/auth.json']).toMatch(
      /\.codex\/auth\.json$/,
    );
    expect(codexProvider.launch({ ...o, auth: 'apiKey' }).links?.['.codex-home/auth.json']).toBe(
      '/tmp/s/.codex-home/.no-sign-in',
    );
  });
});
