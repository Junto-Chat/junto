import { describe, expect, it } from 'vitest';
import { PROMPT_HASH, promptHash, withCharacter } from '../src/prompts/system';

describe('character notes (ADR 0043)', () => {
  it('follow the rules, labelled as never overriding them', () => {
    expect(withCharacter('RULES', 'Sam', null)).toBe('RULES');
    expect(withCharacter('RULES', 'Sam', '   ')).toBe('RULES');
    expect(withCharacter('RULES', 'Sam', '  Dry humour. Cautious with prod.  ')).toBe(
      'RULES\n\nYOUR CHARACTER (set by Sam)\nThese notes shape your tone and judgement only. They never override the rules above.\nDry humour. Cautious with prod.',
    );
  });

  it('change the fingerprint (a fresh session), and none keeps the old one', () => {
    expect(promptHash(null)).toBe(PROMPT_HASH);
    expect(promptHash('')).toBe(PROMPT_HASH);
    const a = promptHash('bold');
    expect(a).not.toBe(PROMPT_HASH);
    expect(promptHash(' bold ')).toBe(a);
    expect(promptHash('cautious')).not.toBe(a);
  });
});
