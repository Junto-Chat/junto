import { describe, expect, it } from 'vitest';
import { PROVIDERS, providerFor } from '../src/providers';

// ADR 0045 (Phase 1b): coding agents behind one interface.
describe('providers', () => {
  it('Claude Code is the default; the others are in (ADR 0045, 0050)', () => {
    expect(providerFor(undefined)?.id).toBe('claude');
    expect(providerFor('claude')?.label).toBe('Claude Code');
    expect(Object.keys(PROVIDERS)).toEqual([
      'claude',
      'gemini',
      'opencode',
      'codex',
      'deepseek',
      'openrouter',
      'ollama',
      'hermes',
    ]);
    expect(providerFor('codex')?.label).toBe('Codex');
  });

  it('caps Claude Code command output unless you set your own limit (ADR 0047)', () => {
    const options = {
      sessionId: 's-1',
      resume: false,
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'hello',
    };
    const saved = process.env.BASH_MAX_OUTPUT_LENGTH;
    try {
      delete process.env.BASH_MAX_OUTPUT_LENGTH;
      expect(providerFor('claude')!.launch(options).env).toEqual({
        BASH_MAX_OUTPUT_LENGTH: '15000',
      });
      process.env.BASH_MAX_OUTPUT_LENGTH = '50000';
      expect(providerFor('claude')!.launch(options).env).toEqual({
        BASH_MAX_OUTPUT_LENGTH: '50000',
      });
    } finally {
      if (saved === undefined) delete process.env.BASH_MAX_OUTPUT_LENGTH;
      else process.env.BASH_MAX_OUTPUT_LENGTH = saved;
    }
  });

  it('passes custom models and effort through each provider’s documented option', () => {
    const options = {
      sessionId: 's-1',
      resume: true,
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'hello',
      effort: 'high' as const,
    };
    expect(providerFor('codex')!.launch({ ...options, model: 'gpt-6.2-sol' }).args).toEqual(
      expect.arrayContaining(['--model', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="high"']),
    );
    expect(
      providerFor('opencode')!.launch({ ...options, model: 'anthropic/claude-sonnet-5-5' }).args,
    ).toEqual(
      expect.arrayContaining(['--model', 'anthropic/claude-sonnet-5-5', '--variant', 'high']),
    );
    const gemini = providerFor('gemini')!.launch({ ...options, model: 'gemini-3-pro-preview' });
    expect(gemini.args).toEqual(expect.arrayContaining(['--model', 'gemini-3-pro-preview']));
    expect(JSON.parse(gemini.files!['.gemini/settings.json']!)).toMatchObject({
      modelConfigs: {
        customOverrides: [
          {
            match: { model: 'gemini-3-pro-preview' },
            modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } },
          },
        ],
      },
    });
  });

  it("Claude's launch keeps it to ssh <alias> and resumes by session id", () => {
    const p = providerFor('claude')!;
    const o = {
      sessionId: 's-1',
      systemPrompt: 'RULES',
      alias: 'junto-x-ws',
      hookCommand: ['junto'],
      cwd: '/tmp/x',
      prompt: 'hello',
    };
    const fresh = p.launch({ ...o, resume: false }).args;
    expect(fresh).toEqual(
      expect.arrayContaining(['--session-id', 's-1', '--append-system-prompt', 'RULES']),
    );
    expect(fresh).toContain('Bash(ssh junto-x-ws *)');
    expect(fresh.join(' ')).toContain("'pretooluse' '--alias' 'junto-x-ws'");
    expect(p.launch({ ...o, resume: true }).args).toEqual(
      expect.arrayContaining(['--resume', 's-1']),
    );
    expect(
      p.sessionMissing('No conversation found with session ID', {
        type: 'result',
        isError: true,
        subtype: 'error_during_execution',
        result: null,
        sessionId: null,
      }),
    ).toBe(true);
  });
});
