import { AI_CHARACTER_MAX, type Me, type PublicUser } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp, STEF } from './helpers';

// ADR 0043: each person's notes on their own AI's character.
let app: FastifyInstance;
const j = as(JOHN);
const s = as(STEF);
beforeEach(async () => {
  app = await makeApp();
});
afterEach(async () => app.close());

describe("an AI's character", () => {
  it('is set by its owner, private to them, and can be cleared', async () => {
    expect((await app.inject(j('GET', '/api/me'))).json<Me>().aiCharacter).toBe('');
    const set = await app.inject(j('PATCH', '/api/me', { aiCharacter: '  Bold, and funny.  ' }));
    expect(set.json<Me>().aiCharacter).toBe('Bold, and funny.');
    const users = (await app.inject(s('GET', '/api/users'))).json<{ users: PublicUser[] }>();
    expect(JSON.stringify(users)).not.toContain('Bold, and funny.'); // others never see it
    const tooLong = 'x'.repeat(AI_CHARACTER_MAX + 1);
    expect((await app.inject(j('PATCH', '/api/me', { aiCharacter: tooLong }))).statusCode).toBe(
      400,
    );
    const cleared = await app.inject(j('PATCH', '/api/me', { aiCharacter: '' }));
    expect(cleared.json<Me>().aiCharacter).toBe('');
  });
});
