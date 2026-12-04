import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeminiParser, geminiPolicy, geminiProvider } from '../src/providers/gemini';

// ADR 0045 (Phase 1c): Gemini CLI. Event shapes from 0.71.1's stream-json (source and a real run).
const lines = (events: object[]) => events.map((e) => JSON.stringify(e));

describe('Gemini CLI adapter', () => {
  it('parses a real run that failed at sign-in into a session and an error result', () => {
    const parse = createGeminiParser();
    const raw = readFileSync(join(import.meta.dirname, 'fixtures/gemini-auth-error.jsonl'), 'utf8');
    const out = raw.split('\n').flatMap((l) => parse.line(l));
    expect(out[0]).toEqual({ type: 'init', sessionId: '11111111-2222-3333-4444-555555555555' });
    expect(out.at(-1)).toMatchObject({
      type: 'result',
      isError: true,
      result: '[API Error: API key not valid. Please pass a valid API key.]',
      sessionId: '11111111-2222-3333-4444-555555555555',
    });
    // The user's own prompt isn't the AI's text.
    expect(out.some((e) => e.type === 'delta')).toBe(false);
  });

  it('turns deltas into text blocks that end at each tool call, and maps the shell tool', () => {
    const parse = createGeminiParser();
    const out = lines([
      { type: 'init', session_id: 's1', model: 'x' },
      { type: 'message', role: 'assistant', content: 'Looking ', delta: true },
      { type: 'message', role: 'assistant', content: 'first.', delta: true },
      {
        type: 'tool_use',
        tool_name: 'run_shell_command',
        tool_id: 't1',
        parameters: { command: "ssh a 'ls'" },
      },
      { type: 'tool_result', tool_id: 't1', status: 'success', output: 'file.txt' },
      {
        type: 'tool_use',
        tool_name: 'read_file',
        tool_id: 't2',
        parameters: { absolute_path: '/x' },
      },
      {
        type: 'tool_result',
        tool_id: 't2',
        status: 'error',
        error: { type: 'POLICY', message: 'Junto: only…' },
      },
      { type: 'message', role: 'assistant', content: 'Done.', delta: true },
      {
        type: 'result',
        status: 'success',
        stats: { duration_ms: 1200, input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    ]).flatMap((l) => parse.line(l));
    expect(out).toEqual([
      { type: 'init', sessionId: 's1' },
      { type: 'delta', text: 'Looking ' },
      { type: 'delta', text: 'first.' },
      { type: 'text', text: 'Looking first.' },
      { type: 'tool_start', id: 't1', name: 'Bash', input: { command: "ssh a 'ls'" } },
      { type: 'tool_result', id: 't1', output: 'file.txt', isError: false },
      { type: 'tool_start', id: 't2', name: 'read_file', input: { absolute_path: '/x' } },
      { type: 'tool_result', id: 't2', output: 'Junto: only…', isError: true },
      { type: 'delta', text: 'Done.' },
      { type: 'text', text: 'Done.' },
      {
        type: 'result',
        isError: false,
        subtype: 'success',
        result: null,
        sessionId: 's1',
        durationMs: 1200,
        inputTokens: 10,
        outputTokens: 5,
        contextTokens: 15,
      },
    ]);
  });

  it('locks Gemini to ssh <alias> with an admin policy, no redirection or substitution', () => {
    const p = geminiPolicy('junto-x-ws');
    expect(p).toContain('toolName = "*"\ndecision = "deny"');
    expect(p).toContain('commandPrefix = ["ssh junto-x-ws ", "junto git ", "junto deploy"]');
    expect(p).not.toMatch(/^allowRedirection|^allowCommandSubstitution/m);
    const l = geminiProvider.launch({
      sessionId: 's1',
      resume: true,
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'do it',
    });
    expect(l.args).toEqual(
      expect.arrayContaining([
        '--prompt',
        'do it',
        '--resume',
        's1',
        '--admin-policy',
        '/tmp/x/junto-gemini-policy.toml',
      ]),
    );
    expect(l.stdin).toBe('');
    expect(Object.keys(l.files ?? {})).toEqual([
      'GEMINI.md',
      '.gemini/settings.json',
      'junto-gemini-policy.toml',
    ]);
    expect(l.files?.['GEMINI.md']).toMatch(/^RULES\n\nGEMINI CLI NOTE/);
    expect(l.files?.['.gemini/settings.json']).toContain("'--format' 'gemini'");
  });
});
