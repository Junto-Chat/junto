import { EventEmitter } from 'node:events';
import path from 'node:path';
import { LIMITS } from '@junto/shared';
import { watch, type FSWatcher } from 'chokidar';

// Never report or descend into these (the snapshot repo ignores them too, SPEC F7).
const IGNORED = /(^|[/\\])(\.git|node_modules|\.venv|__pycache__)([/\\]|$)|\.junto-tmp-/;
const BATCH_MS = 200;

export type TableChange = { tableId: string; paths: string[] };

/**
 * One chokidar watcher per table. Events are batched for 200 ms and emitted as `change`
 * (consumed by the WS broadcaster now, by snapshots in M5 and the git panel in M4).
 */
export class TableWatchers extends EventEmitter<{
  change: [TableChange];
  git: [{ tableId: string }];
  error: [unknown];
}> {
  private readonly watchers = new Map<
    string,
    { w: FSWatcher; pending: Set<string>; timer?: NodeJS.Timeout }
  >();
  private readonly gitWatchers = new Map<string, { w: FSWatcher; timer?: NodeJS.Timeout }>();

  constructor(private readonly opts: { poll: boolean }) {
    super();
  }

  has(tableId: string): boolean {
    return this.watchers.has(tableId);
  }

  /** Start watching a (guarded) table root. Idempotent. */
  start(tableId: string, rootReal: string): Promise<void> {
    if (this.watchers.has(tableId)) return Promise.resolve();
    const w = watch(rootReal, {
      ignoreInitial: true,
      followSymlinks: false, // never watch through an AI's symlink into /data
      usePolling: this.opts.poll,
      interval: 1000,
      ignored: (p: string) => IGNORED.test(path.relative(rootReal, p)),
      atomic: false,
    });
    const entry: { w: FSWatcher; pending: Set<string>; timer?: NodeJS.Timeout } = {
      w,
      pending: new Set(),
    };
    this.watchers.set(tableId, entry);
    w.on('all', (_event, p) => {
      const rel = path.relative(rootReal, p).split(path.sep).join('/');
      if (rel.startsWith('..')) return;
      entry.pending.add(rel);
      entry.timer ??= setTimeout(() => {
        entry.timer = undefined;
        const paths = [...entry.pending].slice(0, LIMITS.fsChangedPaths);
        entry.pending.clear();
        this.emit('change', { tableId, paths });
      }, BATCH_MS);
    });
    w.on('error', (e) => this.emit('error', e));
    // The tree watcher ignores .git; a small second watcher notices commits, checkouts and
    // staging, e.g. by an AI over SSH (PLAN step 4.8). Debounced 500 ms.
    const gw = watch(
      [
        path.join(rootReal, '.git', 'HEAD'),
        path.join(rootReal, '.git', 'index'),
        path.join(rootReal, '.git', 'refs'),
      ],
      {
        ignoreInitial: true,
        followSymlinks: false,
        usePolling: this.opts.poll,
        interval: 1000,
        atomic: false,
      },
    );
    const gEntry: { w: FSWatcher; timer?: NodeJS.Timeout } = { w: gw };
    this.gitWatchers.set(tableId, gEntry);
    gw.on('all', () => {
      gEntry.timer ??= setTimeout(() => {
        gEntry.timer = undefined;
        this.emit('git', { tableId });
      }, 500);
    });
    gw.on('error', (e) => this.emit('error', e));
    return Promise.all([
      new Promise<void>((resolve) => w.once('ready', () => resolve())),
      new Promise<void>((resolve) => gw.once('ready', () => resolve())),
    ]).then(() => undefined);
  }

  async stop(tableId: string): Promise<void> {
    const g = this.gitWatchers.get(tableId);
    if (g) {
      clearTimeout(g.timer);
      this.gitWatchers.delete(tableId);
      await g.w.close();
    }
    const entry = this.watchers.get(tableId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.watchers.delete(tableId);
    await entry.w.close();
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.watchers.keys()].map((id) => this.stop(id)));
  }
}
