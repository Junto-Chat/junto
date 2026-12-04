import { newId, type Message } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import { cardSurfaceIds, replacedCards } from '../src/lib/a2ui-blocks';

const cat = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const block = (sid: string, fence = '```') =>
  `${fence}a2ui\n${JSON.stringify([{ version: '1.0', createSurface: { surfaceId: sid, catalogId: cat } }])}\n${fence}`;
const ai = (owner: string, body: string): Message => ({
  id: newId(),
  tableId: newId(),
  kind: 'ai',
  authorUserId: null,
  aiOwnerId: owner,
  body,
  meta: null,
  replyTo: null,
  runId: null,
  createdAt: Date.now(),
  editedAt: null,
});

describe('a2ui blocks (ADR 0029)', () => {
  it('finds surface ids in ``` and ~~~ blocks, skipping broken JSON', () => {
    expect(
      cardSurfaceIds(
        `hi\n\n${block('a')}\n\ntext\n\n${block('b', '~~~')}\n\n\`\`\`a2ui\n{nope\n\`\`\``,
      ),
    ).toEqual(['a', 'b']);
    expect(cardSurfaceIds('```json\n[]\n```')).toEqual([]);
  });

  it('a newer card with the same surface id from the same AI replaces the older one', () => {
    const sid = newId();
    const other = newId();
    const m1 = ai(sid, block('ask'));
    const m2 = ai(other, block('ask')); // another AI's card with the same id: independent
    const m3 = ai(sid, `again\n\n${block('ask')}`);
    const m4 = ai(sid, block('different'));
    expect([...replacedCards([m1, m2, m3, m4])]).toEqual([`${m1.id}:ask`]);
  });
});
