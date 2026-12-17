import { describe, expect, it } from 'vitest';
import { cardButtons, cardSurfaceIds } from '../src/lib/a2ui-blocks';

describe('```card templates in replies (ADR 0061)', () => {
  const body = 'Pick:\n```card\n{"id":"ship","text":"Ship it?","buttons":["Ship","Not now"]}\n```';
  it('are cards like a2ui blocks', () => {
    expect(cardSurfaceIds(body)).toEqual(['ship']);
    expect(cardButtons(body).map((b) => [b.name, b.label])).toEqual([
      ['ship', 'Ship'],
      ['not_now', 'Not now'],
    ]);
  });
});
