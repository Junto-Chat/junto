import { DEFAULT_REACTIONS, type Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp } from './helpers';

// ADR 0042: each table chooses the five quick reactions it offers.
let app: FastifyInstance;
const j = as(JOHN);
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => app.close());

describe("a table's quick reactions", () => {
  it('defaults, can be set to five different emoji, and reset', async () => {
    const t = (await app.inject(j('POST', '/api/tables', { name: 'R' }))).json<Table>();
    expect(t.reactions).toEqual([...DEFAULT_REACTIONS]);
    const path = `/api/tables/${t.id}`;
    const mine = ['🚀', '👀', '🐛', '🙏', '👍🏽'];
    const set = await app.inject(j('PATCH', path, { reactions: mine }));
    expect(set.json<Table>().reactions).toEqual(mine);
    for (const bad of [
      ['🚀', '👀', '🐛', '🙏'], // four
      ['🚀', '🚀', '🐛', '🙏', '👍'], // a repeat
      ['🚀', '👀', '🐛', '🙏', 'ok'], // not an emoji
      ['🚀', '👀', '🐛', '🙏', '👍👍'], // two in one slot
    ]) {
      expect((await app.inject(j('PATCH', path, { reactions: bad }))).statusCode).toBe(400);
    }
    const reset = await app.inject(j('PATCH', path, { reactions: null }));
    expect(reset.json<Table>().reactions).toEqual([...DEFAULT_REACTIONS]);
  });
});
