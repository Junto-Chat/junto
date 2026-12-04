import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { runRetention, startRetention } from '../src/jobs/retention';
import { createServices } from '../src/services';
import { testConfig } from './helpers';

const DAY = 24 * 60 * 60 * 1000;

describe('retention job', () => {
  it('deletes only messages older than each table’s retention, using a fake clock', () => {
    let t = 1_000 * DAY;
    const svc = createServices(testConfig, openDb(':memory:'), () => t);
    const user = svc.users.upsert({ login: 'a@b.c', name: 'A', avatarUrl: null });
    const short = svc.tables.create('short', user.id);
    const forever = svc.tables.create('forever', user.id);
    svc.tables.update(short.id, { retentionDays: 2 });

    for (const table of [short, forever]) {
      svc.messages.create({ tableId: table.id, kind: 'chat', body: 'old', authorUserId: user.id });
    }
    t += 1 * DAY;
    svc.messages.create({ tableId: short.id, kind: 'chat', body: 'newer', authorUserId: user.id });

    t += 1.5 * DAY; // "old" is 2.5 days old, "newer" 1.5 days
    expect(runRetention(svc.tables, svc.messages, t)).toBe(1);
    expect(svc.messages.page(short.id, undefined, 10).messages.map((m) => m.body)).toEqual([
      'newer',
    ]);
    expect(svc.messages.page(forever.id, undefined, 10).messages).toHaveLength(1);

    t += 10 * DAY;
    const stop = startRetention(svc.tables, svc.messages, { now: () => t, intervalMs: 1e9 });
    stop();
    expect(svc.messages.page(short.id, undefined, 10).messages).toHaveLength(0);
  });
});
