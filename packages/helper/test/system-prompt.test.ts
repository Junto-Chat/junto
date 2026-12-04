import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderSystemPrompt, SYSTEM_PROMPT_TEMPLATE } from '../src/prompts/system';

const vars = {
  AI_NAME: "John's Claude",
  OWNER_NAME: 'John',
  TABLE_NAME: 'api',
  ROOM_NAME: 'Pendoo',
  SSH_ALIAS: 'junto-john-ws',
  REPO_PATH: '/workspace/api',
  OWNER_SLUG: 'john',
  OWNER_NOREPLY: 'johnhub@users.noreply.github.com',
};

describe('system prompt', () => {
  it('is SPEC §6.1 word for word (golden)', () => {
    const spec = readFileSync(join(import.meta.dirname, '../../../docs/SPEC.md'), 'utf8');
    const start = spec.indexOf('```\n', spec.indexOf('### 6.1 Appended system prompt')) + 4;
    const text = spec.slice(start, spec.indexOf('\n```', start));
    expect(SYSTEM_PROMPT_TEMPLATE).toBe(text);
    expect(SYSTEM_PROMPT_TEMPLATE.length).toBeLessThan(2_000);
  });

  it('fills every placeholder', () => {
    const out = renderSystemPrompt(vars);
    expect(out).toContain('You are John\'s Claude, John\'s AI at "api" in "Pendoo".');
    expect(out).toContain("ssh junto-john-ws '<command>'");
    expect(out).toContain('--author "John\'s Claude <johnhub@users.noreply.github.com>"');
    expect(out).toContain('"john-<purpose>"');
    expect(out).not.toMatch(/\{[A-Z_]+\}/);
  });

  it('throws when a value is missing', () => {
    const { OWNER_NOREPLY: _e, ...partial } = vars;
    expect(() => renderSystemPrompt(partial as typeof vars)).toThrow('{OWNER_NOREPLY}');
  });
});
