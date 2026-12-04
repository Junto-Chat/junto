import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnapshotScheduler } from '../src/snapshots/scheduler';
import { feedBody, mergeFiles } from '../src/snapshots/service';
import { as, JOHN, makeApp } from './helpers';

describe('SnapshotScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('debounces 1.5 s after the last change, with a 10 s max wait', async () => {
    const take = vi.fn(() => Promise.resolve());
    const s = new SnapshotScheduler(take, {
      timers: {
        setTimeout: (f, ms) => setTimeout(f, ms),
        clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
        now: () => Date.now(),
      },
    });
    s.onChange('r');
    await vi.advanceTimersByTimeAsync(1000);
    s.onChange('r');
    await vi.advanceTimersByTimeAsync(1000);
    expect(take).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(take).toHaveBeenCalledTimes(1);
    // A long burst: a change every second still snapshots by the 10 s mark.
    for (let i = 0; i < 12; i++) {
      s.onChange('r');
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(take.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('runs one snapshot at a time per table; snapshotNow cancels the timer', async () => {
    let running = 0;
    let maxRunning = 0;
    const take = vi.fn(async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 100));
      running--;
    });
    const s = new SnapshotScheduler(take);
    s.onChange('r');
    const a = s.snapshotNow('r');
    const b = s.snapshotNow('r');
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([a, b]);
    expect(maxRunning).toBe(1);
    expect(take).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(take).toHaveBeenCalledTimes(2); // the pending timer was cancelled
  });
});

describe('feed text', () => {
  it('summarises files', () => {
    const f = (path: string, i = 1, d = 0) => ({
      path,
      status: 'M' as const,
      insertions: i,
      deletions: d,
    });
    expect(feedBody([f('src/api.ts', 40, 12)])).toBe('1 file changed (+40 −12): api.ts');
    expect(feedBody(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((p) => f(p)))).toBe(
      '7 files changed (+7 −0): a, b, c, d, e, +2 more',
    );
    expect(
      mergeFiles(
        [{ path: 'x', status: 'A', insertions: 3, deletions: 0 }],
        [{ path: 'x', status: 'D', insertions: 0, deletions: 3 }],
      ),
    ).toEqual([]);
  });
});

describe('snapshots in a table', () => {
  let app: FastifyInstance;
  let table: Table;
  let t: number;
  const j = as(JOHN);
  const snapNow = () => app.services.snap.snapshotNow(table.id);
  const feed = () =>
    app.services.messages
      .page(table.id, undefined, 50)
      .messages.filter((m) => m.kind === 'change_feed');
  const get = (url: string) => app.inject(j('GET', url));

  beforeEach(async () => {
    t = Date.UTC(2026, 10, 1);
    app = await makeApp({ now: () => t });
    table = (await app.inject(j('POST', '/api/tables', { name: 'Snap' }))).json<Table>();
  });
  afterEach(async () => app.close());

  it('takes a silent baseline, then snapshots changes into one merged feed message', async () => {
    expect(app.services.snapshots.allAsc(table.id)).toHaveLength(1); // baseline
    expect(feed()).toHaveLength(0);

    writeFileSync(join(table.repoPath, 'a.txt'), 'one\ntwo\n');
    t += 1000;
    await snapNow();
    writeFileSync(join(table.repoPath, 'b.txt'), 'b\n');
    t += 5000; // within 10 s: merge
    await snapNow();
    expect(feed()).toHaveLength(1);
    expect(feed()[0]!.body).toBe('2 files changed (+3 −0): a.txt, b.txt');
    expect(feed()[0]!.meta?.changeFeed?.snapshotIds).toHaveLength(2);

    t += 20_000; // later: a new message
    writeFileSync(join(table.repoPath, 'a.txt'), 'one\n');
    await snapNow();
    expect(feed()).toHaveLength(2);
    expect(feed()[1]!.body).toBe('1 file changed (+0 −1): a.txt');
    // No change: no snapshot.
    const n = app.services.snapshots.allAsc(table.id).length;
    await snapNow();
    expect(app.services.snapshots.allAsc(table.id)).toHaveLength(n);
  });

  it('records statuses, respects .gitignore, skips node_modules, stores symlinks as links', async () => {
    const r = table.repoPath;
    writeFileSync(join(r, 'old.txt'), 'some content that will be renamed\n'.repeat(4));
    writeFileSync(join(r, 'gone.txt'), 'x\n');
    await snapNow();
    writeFileSync(join(r, '.gitignore'), '.env\n');
    writeFileSync(join(r, '.env'), 'SECRET=1\n');
    mkdirSync(join(r, 'node_modules'));
    writeFileSync(join(r, 'node_modules', 'big.js'), 'x');
    renameSync(join(r, 'old.txt'), join(r, 'new.txt'));
    rmSync(join(r, 'gone.txt'));
    writeFileSync(join(r, 'img.bin'), Buffer.from([0, 1, 2, 3]));
    const secret = join(app.services.config.dataDir, 'secret.key');
    writeFileSync(secret, 'ghp_SECRET');
    symlinkSync(secret, join(r, 'link'));
    t += 60_000;
    await snapNow();
    const last = app.services.snapshots.latest(table.id)!;
    const files = JSON.parse(last.files) as {
      path: string;
      status: string;
      oldPath?: string;
      insertions: number;
    }[];
    const by = Object.fromEntries(files.map((f) => [f.path, f]));
    expect(by['new.txt']).toMatchObject({ status: 'R', oldPath: 'old.txt' });
    expect(by['gone.txt']).toMatchObject({ status: 'D' });
    expect(by['img.bin']).toMatchObject({ status: 'A', insertions: 0 });
    expect(by['.env']).toBeUndefined();
    expect(Object.keys(by).some((p) => p.startsWith('node_modules'))).toBe(false);
    // The symlink is stored as a link (its target path), never the secret's content.
    const res = await get(`/api/tables/${table.id}/snapshots/${last.id}/diff?path=link`);
    expect(res.body).not.toContain('ghp_SECRET');
  });

  it('refuses to snapshot a table folder swapped for a symlink', async () => {
    const elsewhere = join(app.services.config.dataDir, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    renameSync(table.repoPath, join(table.repoPath, '..', 'moved'));
    symlinkSync(elsewhere, table.repoPath);
    await expect(app.services.snap.take(app.services.tables.get(table.id)!)).rejects.toThrow(
      /not a real directory/,
    );
  });

  it('serves diffs (single and ranged) and 404s other tables / unknown snapshots', async () => {
    writeFileSync(join(table.repoPath, 'f.txt'), 'v1\n');
    t += 1000;
    await snapNow();
    const s1 = app.services.snapshots.latest(table.id)!;
    writeFileSync(join(table.repoPath, 'f.txt'), 'v2\n');
    t += 1000;
    await snapNow();
    const s2 = app.services.snapshots.latest(table.id)!;
    expect(
      (await get(`/api/tables/${table.id}/snapshots/${s2.id}/diff?path=f.txt`)).json(),
    ).toEqual({
      kind: 'text',
      original: 'v1\n',
      modified: 'v2\n',
    });
    expect(
      (
        await get(`/api/tables/${table.id}/snapshots/${s2.id}/diff?path=f.txt&from=${s1.id}`)
      ).json(),
    ).toEqual({ kind: 'text', original: '', modified: 'v2\n' });
    expect((await get(`/api/tables/${table.id}/snapshots/${s2.id}/diff`)).json()).toEqual({
      files: [{ path: 'f.txt', status: 'M', insertions: 1, deletions: 1 }],
    });
    const other = (await app.inject(j('POST', '/api/tables', { name: 'Other' }))).json<Table>();
    expect((await get(`/api/tables/${other.id}/snapshots/${s2.id}/diff`)).statusCode).toBe(404);
    expect(
      (await get(`/api/tables/${table.id}/snapshots/01JD0000000000000000000000/diff`)).statusCode,
    ).toBe(404);
    const page = (await get(`/api/tables/${table.id}/snapshots?limit=2`)).json<{
      snapshots: { id: string }[];
      hasMore: boolean;
    }>();
    expect(page.snapshots.map((s) => s.id)).toEqual([s2.id, s1.id]);
    expect(page.hasMore).toBe(true);
  });

  it('restores modified, created and deleted files, then snapshots the restore', async () => {
    const r = table.repoPath;
    mkdirSync(join(r, 'dir'));
    writeFileSync(join(r, 'dir', 'keep.txt'), 'original\n');
    t += 1000;
    await snapNow();
    writeFileSync(join(r, 'dir', 'keep.txt'), 'broken by AI\n');
    writeFileSync(join(r, 'new.txt'), 'created\n');
    t += 1000;
    await snapNow();
    const bad = app.services.snapshots.latest(table.id)!;
    const restore = (path: string, sid = bad.id) =>
      app.inject(j('POST', `/api/tables/${table.id}/snapshots/${sid}/restore`, { path }));
    expect((await restore('dir/keep.txt')).json()).toEqual({ ok: true, deleted: false });
    expect(readFileSync(join(r, 'dir', 'keep.txt'), 'utf8')).toBe('original\n');
    expect((await restore('new.txt')).json()).toEqual({ ok: true, deleted: true });
    expect(existsSync(join(r, 'new.txt'))).toBe(false);
    expect(app.services.snapshots.latest(table.id)!.id).not.toBe(bad.id); // the restore was snapshotted

    rmSync(join(r, 'dir'), { recursive: true });
    t += 1000;
    await snapNow();
    const del = app.services.snapshots.latest(table.id)!;
    await restore('dir/keep.txt', del.id);
    expect(readFileSync(join(r, 'dir', 'keep.txt'), 'utf8')).toBe('original\n');

    const baseline = app.services.snapshots.allAsc(table.id)[0]!;
    expect((await restore('x', baseline.id)).json<{ error: string }>().error).toBe(
      'Nothing to restore to.',
    );
    expect((await restore('../../etc/passwd')).statusCode).toBe(400);
  });

  it('/changes: no baseline, pruned, small diff inline, big diff omitted', async () => {
    const changes = async (since?: string) =>
      (await get(`/api/tables/${table.id}/changes${since ? `?sinceSnapshot=${since}` : ''}`)).json<{
        files: { path: string; status: string }[];
        diff: string | null;
        unavailable?: string;
        toSnapshotId: string | null;
      }>();
    expect(await changes()).toMatchObject({ files: [], unavailable: 'no-baseline' });
    expect(await changes('01JD0000000000000000000000')).toMatchObject({ unavailable: 'pruned' });

    const base = app.services.snapshots.latest(table.id)!;
    expect(await changes(base.id)).toMatchObject({ files: [], diff: '' });
    // Unsnapshotted changes are picked up (changes() snapshots first).
    writeFileSync(join(table.repoPath, 'small.ts'), 'export const a = 1;\n');
    const small = await changes(base.id);
    expect(small.files).toEqual([{ path: 'small.ts', status: 'A', insertions: 1, deletions: 0 }]);
    expect(small.diff).toContain('+export const a = 1;');

    writeFileSync(
      join(table.repoPath, 'big.ts'),
      Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'),
    );
    t += 60_000;
    const big = await changes(base.id);
    expect(big.files.map((f) => f.path).sort()).toEqual(['big.ts', 'small.ts']);
    expect(big.diff).toBeNull();
  });

  it('pruning keeps diffs of kept snapshots byte-identical and removes old rows', async () => {
    const DAY = 86_400_000;
    for (let i = 0; i < 10; i++) {
      t = Date.UTC(2026, 10, 1) + i * DAY;
      writeFileSync(join(table.repoPath, `f${i % 3}.txt`), `version ${i}\n`.repeat(i + 1));
      await snapNow();
    }
    const all = app.services.snapshots.allAsc(table.id);
    const kept = all.slice(-5);
    const diffs = async () =>
      Promise.all(
        kept.flatMap((s) =>
          [0, 1, 2].map(
            async (k) =>
              (await get(`/api/tables/${table.id}/snapshots/${s.id}/diff?path=f${k}.txt`)).body,
          ),
        ),
      );
    const before = await diffs();
    const shadow = join(app.services.config.dataDir, 'snapshots', `${table.id}.git`);
    const objectsBefore = execFileSync('git', ['--git-dir', shadow, 'count-objects', '-v'], {
      encoding: 'utf8',
    });
    const removed = await app.services.snap.prune(
      app.services.tables.get(table.id)!,
      kept[0]!.created_at,
    );
    expect(removed).toBe(all.length - 5);
    expect(app.services.snapshots.allAsc(table.id).map((s) => s.id)).toEqual(kept.map((s) => s.id));
    expect(await diffs()).toEqual(before);
    const objectsAfter = execFileSync('git', ['--git-dir', shadow, 'count-objects', '-v'], {
      encoding: 'utf8',
    });
    expect(objectsAfter).not.toEqual(objectsBefore);
    // Pruned snapshots' diffs are gone (feed messages show "no longer available").
    expect((await get(`/api/tables/${table.id}/snapshots/${all[0]!.id}/diff`)).statusCode).toBe(
      404,
    );
    // Snapshotting continues on top of the rebuilt chain.
    writeFileSync(join(table.repoPath, 'after.txt'), 'x');
    t += DAY;
    await snapNow();
    expect(app.services.snapshots.latest(table.id)!.files).toContain('after.txt');
  }, 60_000);
});
