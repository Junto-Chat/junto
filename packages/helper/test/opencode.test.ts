import { describe, expect, it } from 'vitest';
import {
  createOpencodeParser,
  opencodeConfig,
  opencodeFatal,
  opencodeGuardPlugin,
  opencodeProvider,
} from '../src/providers/opencode';

// ADR 0045 (Phase 1c): opencode 1.19. Event shapes from its `run --format json` (the 1.19.6 binary).
const S = 'ses_abc';
const ev = (type: string, part?: object, extra?: object) =>
  JSON.stringify({ type, timestamp: 1, sessionID: S, ...(part ? { part } : {}), ...extra });

describe('opencode adapter', () => {
  it('parses finished text blocks, finished tools and steps; the end of output is the result', () => {
    const p = createOpencodeParser();
    const out = [
      ev('step_start', { type: 'step-start' }),
      ev('text', { type: 'text', text: 'Looking first.', time: { end: 1 } }),
      ev('tool_use', {
        type: 'tool',
        tool: 'bash',
        callID: 'c1',
        state: { status: 'completed', input: { command: "ssh a 'ls'" }, output: 'f.txt' },
      }),
      ev('tool_use', {
        type: 'tool',
        tool: 'bash',
        callID: 'c2',
        state: { status: 'error', input: { command: 'cat x' }, error: 'Only "ssh a…"' },
      }),
      ev('step_finish', { type: 'step-finish', tokens: { input: 100, output: 20 }, cost: 0.01 }),
      ev('step_finish', {
        type: 'step-finish',
        tokens: { input: 200, output: 40, cache: { read: 1_000, write: 50 } },
      }),
      ev('text', { type: 'text', text: 'Done.', time: { end: 2 } }),
    ].flatMap((l) => p.line(l));
    expect(out).toEqual([
      { type: 'init', sessionId: S },
      { type: 'delta', text: 'Looking first.' },
      { type: 'text', text: 'Looking first.' },
      { type: 'tool_start', id: 'c1', name: 'Bash', input: { command: "ssh a 'ls'" } },
      { type: 'tool_result', id: 'c1', output: 'f.txt', isError: false },
      { type: 'tool_start', id: 'c2', name: 'Bash', input: { command: 'cat x' } },
      { type: 'tool_result', id: 'c2', output: 'Only "ssh a…"', isError: true },
      { type: 'delta', text: 'Done.' },
      { type: 'text', text: 'Done.' },
    ]);
    expect(p.end()).toEqual([
      {
        type: 'result',
        isError: false,
        subtype: 'success',
        result: null,
        sessionId: S,
        numTurns: 2,
        inputTokens: 300,
        outputTokens: 60,
        contextTokens: 1_290,
        costUsd: 0.01,
      },
    ]);
  });

  it('an error event is the result at once (the helper stops opencode retrying)', () => {
    const p = createOpencodeParser();
    const out = p.line(
      ev('error', undefined, {
        error: { name: 'APIError', data: { message: 'Free usage limit reached.' } },
      }),
    );
    expect(out.at(-1)).toMatchObject({
      type: 'result',
      isError: true,
      result: 'Free usage limit reached.',
    });
    expect(p.end()).toEqual([]);
    expect(opencodeProvider.stopAfterResult).toBe(true);
  });

  it('spots the fatal errors it would retry forever, from a real 1.19.6 log line', () => {
    const line =
      'timestamp=2026-11-26T18:12:57.430Z level=ERROR run=964139ea message="stream error" providerID=opencode modelID=x session.id=ses_1 small=false agent=junto mode=primary error.error="AI_APICallError: Free usage limit reached. Free models work in OpenCode"';
    expect(opencodeFatal(line)).toBe('Free usage limit reached. Free models work in OpenCode');
    expect(opencodeFatal(line.replace('Free usage limit reached', 'socket hang up'))).toBeNull();
    expect(opencodeFatal('level=INFO message=loop')).toBeNull();
  });

  it('denies everything but ssh <alias> / junto, and guards the exact shape with a plugin', () => {
    const c = JSON.parse(opencodeConfig('junto-x-ws')) as {
      instructions: string[];
      agent: { junto: { permission: Record<string, unknown> } };
    };
    expect(c.instructions).toEqual(['JUNTO.md']);
    expect(c.agent.junto.permission).toEqual({
      '*': 'deny',
      bash: {
        '*': 'deny',
        'ssh junto-x-ws *': 'allow',
        'junto git *': 'allow',
        'junto deploy': 'allow',
      },
    });
    const plugin = opencodeGuardPlugin(['junto'], 'junto-x-ws');
    expect(plugin).toContain('"pretooluse","--alias","junto-x-ws","--format","gemini"');
    expect(plugin).toContain("'tool.execute.before'");
    const l = opencodeProvider.launch({
      sessionId: 'ses_1',
      resume: true,
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'do it',
    });
    expect(l.args).toEqual(
      expect.arrayContaining(['run', '--format', 'json', '--agent', 'junto', '--session', 'ses_1']),
    );
    expect(l.args.at(-1)).toBe('do it');
    expect(l.stdin).toBe('');
    expect(Object.keys(l.files ?? {})).toEqual([
      'opencode.json',
      'JUNTO.md',
      '.opencode/plugin/junto-guard.js',
    ]);
  });
});
