import type { Table } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import { JOHN, STEF, as, makeApp } from './helpers';

describe('default table (ADR 0054)', () => {
  it('seeds an empty round-table once, for the first sign-in', async () => {
    const app = await makeApp({ defaultTable: true });
    const list = async (u: typeof JOHN) =>
      (await app.inject(as(u)('GET', '/api/tables?includeArchived=true'))).json<{
        tables: Table[];
      }>().tables;
    const first = await list(JOHN);
    expect(first.map((t) => t.slug)).toEqual(['round-table']);
    expect(first[0]!.remoteUrl).toBeNull();
    expect(first[0]!.repoStatus).toBe('ready');
    const id = first[0]!.id;
    await app.inject(as(JOHN)('PATCH', `/api/tables/${id}`, { archived: true }));
    expect(await list(STEF)).toHaveLength(1); // still just the archived one
    await app.close();
  });

  it('is off by default', async () => {
    const app = await makeApp();
    const res = await app.inject(as(JOHN)('GET', '/api/tables'));
    expect(res.json<{ tables: Table[] }>().tables).toEqual([]);
    await app.close();
  });
});
