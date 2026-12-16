import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MessageProcessor } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { describe, expect, it } from 'vitest';
import { withCardVersion } from '../src/lib/a2ui-blocks';

// ADR 0029: the example card the AIs are taught (SPEC §6.1) must be a valid A2UI v1.0 card for the
// basic catalog Junto renders, so the instructions can't drift from the renderer.
describe('A2UI cards', () => {
  const spec = readFileSync(join(import.meta.dirname, '../../../docs/SPEC.md'), 'utf8');
  const start = spec.indexOf('~~~a2ui\n', spec.indexOf('CARDS (A2UI)')) + '~~~a2ui\n'.length;
  const example = spec.slice(start, spec.indexOf('\n~~~', start));

  it('the taught example draws with the basic catalog, without errors', () => {
    const messages = JSON.parse(example) as unknown[];
    const p = new MessageProcessor([basicCatalog]);
    const errors = messages.flatMap((m) => p.processMessagesWithErrors([m]));
    expect(errors).toEqual([]);
    const surface = p.model.surfacesMap.get('deploy');
    expect(surface?.componentsModel.get('root')?.type).toBe('Column');
  });

  it.each([undefined, 'v1.0'])('draws a card whose messages have version %s', (version) => {
    const messages = (JSON.parse(example) as object[]).map((m) => ({ ...m, version }));
    const p = new MessageProcessor([basicCatalog]);
    const errors = messages.flatMap((m) => p.processMessagesWithErrors([withCardVersion(m)]));
    expect(errors).toEqual([]);
    expect(p.model.surfacesMap.get('deploy')?.componentsModel.get('root')?.type).toBe('Column');
    expect(withCardVersion({ version: 'v0.9' })).toEqual({ version: 'v0.9' });
  });

  it('only catalog components can be drawn: nothing exists for anything else', () => {
    // The processor keeps unknown components as data; the renderer has no implementation to draw them
    // with (checked in the browser). This pins the catalog Junto ships.
    expect([...basicCatalog.components.keys()].sort()).toEqual([
      'AudioPlayer',
      'Button',
      'Card',
      'CheckBox',
      'ChoicePicker',
      'Column',
      'DateTimeInput',
      'Divider',
      'Icon',
      'Image',
      'List',
      'Modal',
      'Row',
      'Slider',
      'Tabs',
      'Text',
      'TextField',
      'Video',
    ]);
    expect(basicCatalog.components.has('Script')).toBe(false);
  });
});
