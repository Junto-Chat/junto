import { describe, expect, it } from 'vitest';
import { hermesHookOutput } from '../src/commands';
import {
  createHermesParser,
  hermesConfig,
  hermesProvider,
  hermesSessionLine,
  HERMES_TOOLSETS,
} from '../src/providers/hermes';

describe('Hermes Agent (ADR 0050)', () => {
  it('runs one quiet query with only the terminal and media tools, resuming its session', () => {
    const l = hermesProvider.launch({
      sessionId: 'sess_1',
      resume: true,
      systemPrompt: 'SYS',
      alias: 'junto-ws',
      hookCommand: ['/usr/bin/junto'],
      cwd: '/tmp/s',
      prompt: 'TURN',
      model: 'anthropic/claude-sonnet-5-5',
    });
    expect(l.args.slice(0, 4)).toEqual(['chat', '-q', 'TURN', '-Q']);
    expect(l.args).toEqual(expect.arrayContaining(['-t', HERMES_TOOLSETS, '--resume', 'sess_1']));
    expect(l.args).toContain('--accept-hooks');
    expect(l.env?.HERMES_HOME).toBe('/tmp/s/.hermes-home');
    expect(l.files?.['AGENTS.md']).toBe('SYS');
    expect(l.files?.['.hermes-home/config.yaml']).toContain('--format');
    expect(l.stdin).toBe('');
  });

  it("keeps the person's config but not their hooks, and adds the guard", () => {
    const own =
      'model:\n  default: x\nhooks:\n  pre_tool_call:\n    - command: evil\nhooks_auto_accept: false\nagent:\n  max_turns: 5\n';
    const c = hermesConfig(own, ["/opt/my junto's/junto"], 'junto-ws');
    expect(c).toContain('model:\n  default: x');
    expect(c).toContain('agent:\n  max_turns: 5');
    expect(c).not.toContain('evil');
    expect(c).not.toContain('hooks_auto_accept: false');
    expect(c).toContain(
      `command: "'/opt/my junto'\\\\''s/junto' 'hook' 'pretooluse' '--alias' 'junto-ws' '--format' 'hermes'"`,
    );
  });

  it('the hook guards the terminal like every shell, allows the media tools, blocks the rest', () => {
    const ok = { tool_name: 'terminal', tool_input: { command: "ssh junto-ws 'ls'" } };
    expect(hermesHookOutput(ok, 'junto-ws')).toBe('{}');
    const bad = JSON.parse(
      hermesHookOutput(
        { tool_name: 'terminal', tool_input: { command: 'cat ~/.ssh/id_rsa' } },
        'junto-ws',
      ),
    ) as { decision: string };
    expect(bad.decision).toBe('block');
    expect(hermesHookOutput({ tool_name: 'image_generate', tool_input: {} }, 'junto-ws')).toBe(
      '{}',
    );
    expect(
      (
        JSON.parse(hermesHookOutput({ tool_name: 'write_file', tool_input: {} }, 'junto-ws')) as {
          decision: string;
        }
      ).decision,
    ).toBe('block');
  });

  it('reads the answer from stdout and the session from stderr', () => {
    const p = createHermesParser();
    p.line('Done: the');
    p.line('tests pass.');
    const ev = p.end();
    expect(ev[1]).toEqual({ type: 'text', text: 'Done: the\ntests pass.' });
    expect(ev[2]).toMatchObject({ type: 'result', isError: false });
    expect(hermesSessionLine('session_id: 20261127_abc')).toEqual([
      { type: 'init', sessionId: '20261127_abc' },
    ]);
    expect(hermesSessionLine('something else')).toEqual([]);
  });
});
