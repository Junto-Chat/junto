import { describe, expect, it } from 'vitest';
import { applyCardFixes, brokenCards, cardFixPrompt } from '../src/runs/card-check';

const fence = (lang: string, json: unknown) => `\`\`\`${lang}\n${JSON.stringify(json)}\n\`\`\``;

describe('card check before posting (ADR 0061)', () => {
  const text = `Before\n\n${fence('card', { text: 'Ship?' })}\n\nAfter`;

  it('asks briefly for only the fixed card', () => {
    const broken = brokenCards(text);
    expect(broken).toHaveLength(1);
    const prompt = cardFixPrompt(broken);
    expect(prompt).toContain('the card has no "buttons"');
    expect(prompt).toContain('only the corrected fenced card block');
    expect(prompt.length).toBeLessThan(400);
  });

  it('swaps in a working card and keeps the rest of the reply', () => {
    const fix = `Here:\n${fence('card', { text: 'Ship?', buttons: ['Ship', 'Not now'] })}`;
    const out = applyCardFixes(text, brokenCards(text), fix)!;
    expect(out.startsWith('Before\n\n```card\n')).toBe(true);
    expect(out.endsWith('\n```\n\nAfter')).toBe(true);
    expect(brokenCards(out)).toEqual([]);
  });

  it('keeps the reply when the fix is broken too', () => {
    expect(applyCardFixes(text, brokenCards(text), fence('card', { text: 'x' }))).toBeNull();
    expect(applyCardFixes(text, brokenCards(text), 'sorry')).toBeNull();
  });
});
