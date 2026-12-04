import { describe, expect, it } from 'vitest';
import { newId, Ulid } from '../src';

describe('ids', () => {
  it('newId() produces valid ULIDs', () => {
    expect(Ulid.safeParse(newId()).success).toBe(true);
  });

  it('IDs created in the same millisecond still sort in creation order', () => {
    const t = Date.now();
    const ids = Array.from({ length: 50 }, () => newId(t));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('rejects malformed IDs', () => {
    for (const bad of ['', 'abc', newId().toLowerCase(), 'I'.repeat(26), `${newId()}X`]) {
      expect(Ulid.safeParse(bad).success).toBe(false);
    }
  });
});
