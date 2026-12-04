import type { Message } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import { cardButtons, cardDecisions, parsePress } from '../src/lib/a2ui-blocks';

// Pressing a card button posts "I pressed **name** on X's card with `{…}`." That message decides the
// card: everyone sees who chose which button, instead of the buttons, also after a reload.
const AI = '01JD00000000000000000000A1';
const ME = '01JD00000000000000000000B1';
let n = 0;
const msg = (m: Partial<Message>): Message => ({
  id: `01JD0000000000000000000${String(++n).padStart(3, '0')}`,
  tableId: '01JD00000000000000000000T1',
  kind: 'chat',
  authorUserId: ME,
  aiOwnerId: null,
  body: '',
  meta: null,
  replyTo: null,
  runId: null,
  createdAt: 1_000 + n,
  editedAt: null,
  ...m,
});

const card = (sid: string) =>
  [
    'Ship it?',
    '~~~a2ui',
    JSON.stringify([
      { version: '1.0', createSurface: { surfaceId: sid, catalogId: 'x' } },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sid,
          components: [
            { id: 'root', component: 'Row', children: ['a', 'b'] },
            {
              id: 'a',
              component: 'Button',
              child: 'aL',
              action: { event: { name: 'ship', context: { steps: 'all' } } },
            },
            { id: 'aL', component: 'Text', text: 'Commit, push and deploy' },
            {
              id: 'b',
              component: 'Button',
              child: 'bL',
              action: { event: { name: 'ship', context: { steps: 'commit' } } },
            },
            { id: 'bL', component: 'Text', text: 'Commit only' },
          ],
        },
      },
    ]),
    '~~~',
  ].join('\n');

describe('decided cards', () => {
  it('reads buttons with their labels', () => {
    expect(cardButtons(card('s')).map((b) => [b.surfaceId, b.name, b.label])).toEqual([
      ['s', 'ship', 'Commit, push and deploy'],
      ['s', 'ship', 'Commit only'],
    ]);
  });

  it('parses a press, with or without context', () => {
    expect(parsePress('@x I pressed **ship** on Sid\'s card with `{"steps":"commit"}`.')).toEqual({
      name: 'ship',
      context: { steps: 'commit' },
    });
    expect(parsePress('I pressed **not_now** on your card.')).toEqual({
      name: 'not_now',
      context: null,
    });
    expect(parsePress('I pressed the big red button')).toBeNull();
  });

  it('a reply press decides that card, matched to the button by its context', () => {
    const c = msg({ kind: 'ai', aiOwnerId: AI, authorUserId: null, body: card('ship') });
    const p = msg({
      body: 'I pressed **ship** on Sid\'s card with `{"steps":"commit"}`.',
      replyTo: c.id,
    });
    const d = cardDecisions([c, msg({ body: 'unrelated' }), p]);
    expect(d.bySurface.get(`${c.id}:ship`)).toMatchObject({
      label: 'Commit only',
      userId: ME,
      pressId: p.id,
    });
    expect(d.byPress.get(p.id)).toMatchObject({ label: 'Commit only', cardOwnerId: AI });
  });

  it('a whisper press decides the latest card before it; a non-reply public one decides nothing', () => {
    const c = msg({
      kind: 'ai',
      aiOwnerId: AI,
      authorUserId: null,
      body: card('w'),
      privateTo: ME,
    });
    const p = msg({
      body: 'I pressed **ship** on your card with `{"steps":"all"}`.',
      privateTo: ME,
    });
    expect(cardDecisions([c, p]).bySurface.get(`${c.id}:w`)?.label).toBe('Commit, push and deploy');
    const pub = msg({ kind: 'ai', aiOwnerId: AI, authorUserId: null, body: card('p') });
    const loose = msg({ body: 'I pressed **ship** on your card with `{"steps":"all"}`.' });
    expect(cardDecisions([pub, loose]).bySurface.size).toBe(0);
  });
});
