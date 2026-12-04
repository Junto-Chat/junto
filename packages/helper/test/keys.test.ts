import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentEnv, keySet, keysFor, loadKeys, maskKey, saveKey } from '../src/keys';

describe('API keys on the laptop (ADR 0050)', () => {
  const before = process.env.JUNTO_HOME;
  beforeEach(async () => {
    process.env.JUNTO_HOME = await mkdtemp(path.join(tmpdir(), 'junto-keys-'));
  });
  afterEach(() => {
    if (before === undefined) delete process.env.JUNTO_HOME;
    else process.env.JUNTO_HOME = before;
  });

  it('saves keys owner-only and removes them', async () => {
    await saveKey('openrouter', ' sk-or-v1-abcdef123456 ');
    expect(loadKeys()).toEqual({ openrouter: 'sk-or-v1-abcdef123456' });
    const file = path.join(process.env.JUNTO_HOME!, 'keys.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await saveKey('openrouter', null);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({});
  });

  it('masks keys', () => {
    expect(maskKey('sk-or-v1-abcdef123456')).toBe('sk-or-…3456');
    expect(maskKey('short')).toBe('…');
  });

  it('subscription drops the keys an AI could bill instead of its sign-in', () => {
    const base = { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', PATH: '/bin' };
    const { env } = agentEnv(base, 'claude', 'subscription', {});
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBe('o');
    expect(env.PATH).toBe('/bin');
    expect(agentEnv(base, 'opencode', 'subscription', {}).env.OPENAI_API_KEY).toBeUndefined();
  });

  it('apiKey sets the saved key in every variable the CLI reads', () => {
    const { env, problem } = agentEnv({}, 'codex', 'apiKey', { openai: 'sk-1' });
    expect(problem).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBe('sk-1');
    expect(env.CODEX_API_KEY).toBe('sk-1');
    expect(agentEnv({}, 'hermes', 'apiKey', { deepseek: 'd' }).env.DEEPSEEK_API_KEY).toBe('d');
  });

  it('says how to fix a missing key; an existing environment key counts', () => {
    expect(agentEnv({}, 'openrouter', 'apiKey', {}).problem).toMatch(/junto key set openrouter/);
    expect(
      agentEnv({ OPENROUTER_API_KEY: 'x' }, 'openrouter', 'apiKey', {}).problem,
    ).toBeUndefined();
  });

  it('unset auth leaves the environment alone (how AIs ran before keys)', () => {
    const { env } = agentEnv({ ANTHROPIC_API_KEY: 'a' }, 'claude', undefined, {});
    expect(env.ANTHROPIC_API_KEY).toBe('a');
  });

  it('knows which key each AI uses', () => {
    expect(keysFor('claude')).toEqual(['anthropic']);
    expect(keysFor('ollama')).toEqual([]);
    expect(keysFor('opencode').length).toBe(5);
    expect(keySet('ollama', {}, {})).toBeUndefined();
    expect(keySet('deepseek', { deepseek: 'k' }, {})).toBe(true);
    expect(keySet('deepseek', {}, {})).toBe(false);
  });
});
