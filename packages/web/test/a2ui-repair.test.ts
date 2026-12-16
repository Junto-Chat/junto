import { MessageProcessor } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { describe, expect, it } from 'vitest';
import { describeCardError, repairCard } from '../src/lib/a2ui-repair';

type Comp = Record<string, unknown>;
const comps = (text: Comp = {}, button: Comp = {}, root: Comp = {}): Comp[] => [
  { id: 'root', component: 'Column', children: ['q', 'go'], ...root },
  { id: 'q', component: 'Text', text: 'Push?', ...text },
  {
    id: 'go',
    component: 'Button',
    child: 'l',
    action: { event: { name: 'push', context: { to: 'main' } } },
    ...button,
  },
  { id: 'l', component: 'Text', text: 'Push' },
];
const card = (components: Comp[], create: Comp = { catalogId: basicCatalog.id }): Comp[] => [
  { version: '1.0', createSurface: { surfaceId: 's', ...create } },
  { version: '1.0', updateComponents: { surfaceId: 's', components } },
];
function draw(messages: unknown[]) {
  const p = new MessageProcessor([basicCatalog]);
  const errors = messages.flatMap((m) => p.processMessagesWithErrors([m] as never));
  return { errors, root: p.model.surfacesMap.get('s')?.componentsModel.get('root')?.type };
}

// ADR 0060: one small slip must not blank the whole card.
describe('repairCard', () => {
  it('leaves a correct card as it is', () => {
    expect(repairCard(card(comps()))).toEqual(card(comps()));
  });

  const [create, update] = card(comps()) as [Comp, Comp];
  it.each<[string, unknown[]]>([
    ['an unknown text style', card(comps({ variant: 'h3' }))],
    ['an unknown button style', card(comps({}, { variant: 'danger' }))],
    ['a CSS justify value', card(comps({}, {}, { justify: 'space-between' }))],
    ['an unknown property', card(comps({ color: 'red' }, { label: 'Push' }))],
    ['no catalog id', card(comps(), {})],
    ['another catalog id and a root', card(comps(), { catalogId: 'basic', root: 'root' })],
    ['both steps in one message', [{ ...create, ...update }]],
  ])('draws a card with %s', (_name, messages) => {
    expect(draw(messages).root).toBeUndefined(); // the renderer alone blanks it
    expect(draw(repairCard(messages))).toEqual({ errors: [], root: 'Column' });
  });

  it('keeps what the button does when it drops a style', () => {
    const [, fixed] = repairCard(card(comps({}, { variant: 'danger' })));
    expect(fixed).toEqual(card(comps())[1]);
  });

  it('does not hide a missing required property, and says what is wrong', () => {
    const messages = card(comps({}, { child: undefined }));
    const { errors, root } = draw(repairCard(messages));
    expect(root).toBeUndefined();
    expect(errors.map(describeCardError).join()).toContain("'Button' (go)");
  });
});
