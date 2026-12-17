import { describe, expect, it } from 'vitest';
import { cardBlocks, cardMessages, expandCardTemplate } from '../src/cards';
import { brokenCards, drawCard } from '../src/cards/check';

const fence = (lang: string, json: unknown) => `\`\`\`${lang}\n${JSON.stringify(json)}\n\`\`\``;

describe('card templates (ADR 0061)', () => {
  it('expands to a card that draws without errors', () => {
    const src = JSON.stringify({
      text: 'Deploy?',
      buttons: [{ label: 'Deploy', context: { env: 'qa' } }, 'Not now'],
    });
    const { errors, messages, processor } = drawCard('card', src);
    expect(errors).toEqual([]);
    expect([...processor.model.surfacesMap.keys()]).toEqual(['deploy']);
    const comps = (messages[1] as { updateComponents: { components: Record<string, unknown>[] } })
      .updateComponents.components;
    const buttons = comps.filter((c) => c.component === 'Button');
    expect(buttons.map((b) => [b.variant, (b.action as { event: unknown }).event])).toEqual([
      ['primary', { name: 'deploy', context: { env: 'qa' } }],
      [undefined, { name: 'not_now', context: {} }],
    ]);
  });

  it('takes question/options, an explicit id and primary', () => {
    const msgs = expandCardTemplate({
      id: 'pick',
      question: 'Which?',
      options: ['A', { label: 'B', primary: true }],
    }) as { updateComponents?: { surfaceId: string; components: { variant?: string }[] } }[];
    expect(msgs[1]!.updateComponents!.surfaceId).toBe('pick');
    expect(msgs[1]!.updateComponents!.components.filter((c) => c.variant).length).toBe(1);
  });

  it('says what is wrong', () => {
    expect(cardMessages('card', '{"buttons":["x"]}').error).toBe('the card has no "text"');
    expect(cardMessages('card', '{"text":"x"}').error).toBe('the card has no "buttons"');
    expect(cardMessages('card', '{"text":"x","buttons":[{}]}').error).toBe(
      'button 1 has no "label"',
    );
    expect(cardMessages('card', '{').error).toBe('not valid JSON');
  });
});

describe('brokenCards', () => {
  it('finds only the cards that will not draw', () => {
    const good = fence('card', { text: 'Ok?', buttons: ['Yes'] });
    const bad = fence('a2ui', [
      { version: '1.0', createSurface: { surfaceId: 's', catalogId: 'x' } },
      {
        version: '1.0',
        updateComponents: { surfaceId: 's', components: [{ id: 'root', component: 'Button' }] },
      },
    ]);
    const body = `Hi\n\n${good}\n\nand\n\n${bad}\n`;
    expect(cardBlocks(body).map((b) => b.lang)).toEqual(['card', 'a2ui']);
    const broken = brokenCards(body);
    expect(broken).toHaveLength(1);
    expect(broken[0]!.block.lang).toBe('a2ui');
    expect(broken[0]!.errors.length).toBeGreaterThan(0);
  });

  it('passes a reply without cards', () => {
    expect(brokenCards('just text with the word card in it')).toEqual([]);
  });
});
