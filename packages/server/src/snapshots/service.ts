import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  LIMITS,
  makeEvent,
  type ChangeFeedMeta,
  type ChangesResponse,
  type GitDiff,
  type SnapshotFile,
} from '@junto/shared';
import type { TableRow } from '../db/tables';
import { toSnapshot, type SnapshotRow } from '../db/snapshots';
import { deleteSafe, mkdirSafe, writeFileSafe } from '../fs/safe-fs';
import { assertTableRoot, cleanRel, PathError, resolveInside } from '../fs/safe-path';
import { safeGit, safeGitOk, type GitOptions, type GitResult } from '../git/safe-git';
import { HttpError } from '../http-errors';
import type { Services } from '../services';
import { SnapshotScheduler } from './scheduler';

// `.junto/.env` and `.junto/*.env` hold the project's secrets for setup and deploy scripts (ADR 0040):
// never snapshotted, so they can't reach the change feed, the chat or an AI's context.
const EXCLUDE = [
  'node_modules/',
  '.venv/',
  '__pycache__/',
  '*.pyc',
  '.junto-tmp-*',
  '/.junto/.env',
  '/.junto/*.env',
  '',
].join('\n');
const MERGE_WINDOW_MS = 10_000;
const MAX_INLINE_DIFF_LINES = 150;
const DAY_MS = 24 * 60 * 60 * 1000;
export const RETENTION_KEY = 'snapshot_retention_days';
const SHA = /^[0-9a-f]{40,64}$/;

/** "3 files changed (+40 −12): api.ts, auth.ts, README.md" (basenames, at most 5). */
export function feedBody(files: SnapshotFile[]): string {
  const ins = files.reduce((n, f) => n + f.insertions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const names = files.slice(0, 5).map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  const more = files.length > 5 ? `, +${files.length - 5} more` : '';
  return `${files.length} file${files.length === 1 ? '' : 's'} changed (+${ins} −${del}): ${names.join(', ')}${more}`;
}

/** Merge two file lists, summing per-file counts (a merged change-feed message). */
export function mergeFiles(a: SnapshotFile[], b: SnapshotFile[]): SnapshotFile[] {
  const byPath = new Map(a.map((f) => [f.path, { ...f }]));
  for (const f of b) {
    const prev = byPath.get(f.path);
    if (!prev) byPath.set(f.path, { ...f });
    else {
      prev.insertions += f.insertions;
      prev.deletions += f.deletions;
      // Created then deleted within the window: it's gone; otherwise keep the first status.
      if (prev.status === 'A' && f.status === 'D') byPath.delete(f.path);
      else if (f.status === 'D') prev.status = 'D';
    }
  }
  return [...byPath.values()];
}

/** Parse `--name-status -z` and `--numstat -z` from the same diff into per-file records. */
export function parseDiffFiles(nameStatus: string, numstat: string): SnapshotFile[] {
  const counts = new Map<string, { ins: number; del: number }>();
  const nf = numstat.split('\0');
  for (let i = 0; i < nf.length; i++) {
    const rec = nf[i]!;
    if (!rec) continue;
    const [ins, del, p] = rec.split('\t');
    let file = p ?? '';
    if (file === '') {
      i += 2; // rename: "ins\tdel\t" then old, new
      file = nf[i] ?? '';
    }
    // Binary files show "-": count them as 0.
    counts.set(file, { ins: ins === '-' ? 0 : Number(ins), del: del === '-' ? 0 : Number(del) });
  }
  const files: SnapshotFile[] = [];
  const sf = nameStatus.split('\0');
  for (let i = 0; i < sf.length; i++) {
    const st = sf[i]!;
    if (!st) continue;
    const kind = st[0]!;
    let p: string;
    let oldPath: string | undefined;
    if (kind === 'R' || kind === 'C') {
      oldPath = sf[++i];
      p = sf[++i] ?? '';
    } else p = sf[++i] ?? '';
    const c = counts.get(p) ?? { ins: 0, del: 0 };
    const status = (
      kind === 'C' ? 'A' : ['A', 'M', 'D', 'R', 'T'].includes(kind) ? kind : 'M'
    ) as SnapshotFile['status'];
    files.push({
      path: p,
      ...(oldPath && kind === 'R' ? { oldPath } : {}),
      status,
      insertions: c.ins,
      deletions: c.del,
    });
  }
  return files;
}

export interface SnapshotService {
  scheduler: SnapshotScheduler;
  /** Take a snapshot now (silently = baseline, no feed message). */
  take(table: TableRow, opts?: { silent?: boolean }): Promise<SnapshotRow | null>;
  snapshotNow(tableId: string): Promise<void>;
  diffFiles(tableId: string, sid: string, from?: string): Promise<SnapshotFile[]>;
  fileDiff(tableId: string, sid: string, path: string, from?: string): Promise<GitDiff>;
  restore(tableId: string, sid: string, path: string, from?: string): Promise<{ deleted: boolean }>;
  changes(tableId: string, sinceSnapshot?: string, includeDiff?: boolean): Promise<ChangesResponse>;
  prune(table: TableRow, cutoff: number): Promise<number>;
  pruneAll(): Promise<void>;
  hasShadow(tableId: string): Promise<boolean>;
}

export function createSnapshotService(svc: Services): SnapshotService {
  const shadowDir = (tableId: string) =>
    path.join(svc.config.dataDir, 'snapshots', `${tableId}.git`);
  const emptyTrees = new Map<string, string>();

  /** Run git against the shadow repo with the guarded table as work tree. The shadow config is ours. */
  function sg(
    tableId: string,
    root: string,
    args: string[],
    extra: Partial<GitOptions> = {},
  ): Promise<GitResult> {
    return safeGit(['-c', 'user.name=junto', '-c', 'user.email=junto@localhost', ...args], {
      cwd: root,
      gitDir: shadowDir(tableId),
      workTree: root,
      timeoutMs: 120_000,
      ...extra,
    });
  }
  async function sgOk(
    tableId: string,
    root: string,
    args: string[],
    extra: Partial<GitOptions> = {},
  ) {
    const r = await sg(tableId, root, args, extra);
    if (r.code !== 0)
      throw new Error(`snapshot git ${args[0]} failed: ${r.stderr.trim().slice(0, 300)}`);
    return r;
  }

  const excludeChecked = new Set<string>();
  async function ensureShadow(tableId: string): Promise<void> {
    const dir = shadowDir(tableId);
    if (await fs.lstat(path.join(dir, 'HEAD')).catch(() => null)) {
      // Shadows made before a pattern was added get the current list (once per table per process).
      if (!excludeChecked.has(tableId)) {
        excludeChecked.add(tableId);
        const file = path.join(dir, 'info', 'exclude');
        if ((await fs.readFile(file, 'utf8').catch(() => '')) !== EXCLUDE) {
          await fs.mkdir(path.join(dir, 'info'), { recursive: true });
          await fs.writeFile(file, EXCLUDE);
        }
      }
      return;
    }
    await fs.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
    await safeGitOk(['init', '--bare', '--initial-branch=snapshots', '--template=', dir], {
      cwd: path.dirname(dir),
    });
    await safeGitOk(['config', 'core.bare', 'false'], { cwd: path.dirname(dir), gitDir: dir });
    await fs.mkdir(path.join(dir, 'info'), { recursive: true });
    await fs.writeFile(path.join(dir, 'info', 'exclude'), EXCLUDE);
  }

  async function emptyTree(tableId: string, root: string): Promise<string> {
    let t = emptyTrees.get(tableId);
    if (!t) {
      t = (await sgOk(tableId, root, ['hash-object', '-t', 'tree', '/dev/null'])).stdout.trim();
      emptyTrees.set(tableId, t);
    }
    return t;
  }

  async function filesBetween(
    tableId: string,
    root: string,
    base: string,
    sha: string,
  ): Promise<SnapshotFile[]> {
    const [ns, num] = await Promise.all([
      sgOk(tableId, root, [
        'diff-tree',
        '-r',
        '-M',
        '--no-ext-diff',
        '--no-textconv',
        '--name-status',
        '-z',
        base,
        sha,
      ]),
      sgOk(tableId, root, [
        'diff-tree',
        '-r',
        '-M',
        '--no-ext-diff',
        '--no-textconv',
        '--numstat',
        '-z',
        base,
        sha,
      ]),
    ]);
    return parseDiffFiles(ns.stdout, num.stdout);
  }

  async function parentOrEmpty(
    tableId: string,
    root: string,
    sha: string,
  ): Promise<{ base: string; isEmpty: boolean }> {
    const r = await sg(tableId, root, ['rev-parse', '--verify', '--quiet', `${sha}^`]);
    if (r.code === 0) return { base: r.stdout.trim(), isEmpty: false };
    return { base: await emptyTree(tableId, root), isEmpty: true };
  }

  function updateFeed(tableId: string, snap: SnapshotRow, files: SnapshotFile[]): void {
    const now = svc.now();
    const [latest] = svc.messages.page(tableId, undefined, 1).messages;
    const prevMeta = latest?.kind === 'change_feed' ? latest.meta?.changeFeed : undefined;
    if (latest && prevMeta && (latest.editedAt ?? latest.createdAt) > now - MERGE_WINDOW_MS) {
      const merged = mergeFiles(prevMeta.files, files);
      const meta: ChangeFeedMeta = {
        snapshotIds: [...prevMeta.snapshotIds, snap.id],
        files: merged,
        insertions: prevMeta.insertions + snap.insertions,
        deletions: prevMeta.deletions + snap.deletions,
      };
      const message = svc.messages.setContent(
        latest.id,
        feedBody(merged),
        { changeFeed: meta },
        now,
      );
      if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, tableId));
      return;
    }
    const meta: ChangeFeedMeta = {
      snapshotIds: [snap.id],
      files,
      insertions: snap.insertions,
      deletions: snap.deletions,
    };
    const message = svc.messages.create({
      tableId,
      kind: 'change_feed',
      body: feedBody(files),
      meta: { changeFeed: meta },
    });
    svc.hub.broadcast(makeEvent('message.created', { message }, tableId));
  }

  async function take(
    table: TableRow,
    opts: { silent?: boolean } = {},
  ): Promise<SnapshotRow | null> {
    // The table-root guard every time: a symlinked table folder must never be snapshotted.
    const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
    await ensureShadow(table.id);
    await sgOk(table.id, root, ['add', '-A']);
    const hasHead =
      (await sg(table.id, root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
    const unchanged =
      (await sg(table.id, root, ['diff', '--cached', '--quiet', '--no-ext-diff'])).code === 0;
    if (unchanged && (hasHead || !opts.silent)) return null;
    const now = svc.now();
    const date = `@${Math.floor(now / 1000)} +0000`;
    await sgOk(
      table.id,
      root,
      [
        'commit',
        '-q',
        '--no-verify',
        '--allow-empty',
        '-m',
        `snapshot ${new Date(now).toISOString()}`,
      ],
      {
        env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      },
    );
    const sha = (await sgOk(table.id, root, ['rev-parse', 'HEAD'])).stdout.trim();
    const { base } = await parentOrEmpty(table.id, root, sha);
    const files = await filesBetween(table.id, root, base, sha);
    const snap = svc.snapshots.create({ tableId: table.id, sha, files, createdAt: now });
    svc.hub.broadcast(
      makeEvent('snapshot.created', { tableId: table.id, snapshot: toSnapshot(snap) }, table.id),
    );
    if (!opts.silent && files.length > 0) updateFeed(table.id, snap, files);
    return snap;
  }

  const scheduler = new SnapshotScheduler(
    async (tableId) => {
      const table = svc.tables.get(tableId);
      if (table && !table.archived && table.repo_status === 'ready') await take(table);
    },
    { onError: (e) => svc.log?.('snapshot failed', e) },
  );

  /** Resolve a snapshot (and optional range start) of this table to SHAs and its base. */
  async function range(tableId: string, sid: string, from?: string) {
    const table = svc.tables.get(tableId);
    if (!table) throw new HttpError(404, 'table not found');
    const snap = svc.snapshots.get(sid);
    const start = from ? svc.snapshots.get(from) : snap;
    if (!snap || !start || snap.table_id !== tableId || start.table_id !== tableId) {
      throw new HttpError(
        404,
        'This change is no longer available (snapshots are kept for a limited time).',
      );
    }
    if (!SHA.test(snap.shadow_sha) || !SHA.test(start.shadow_sha))
      throw new HttpError(500, 'bad snapshot');
    const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
    const { base, isEmpty } = await parentOrEmpty(tableId, root, start.shadow_sha);
    return { table, root, sha: snap.shadow_sha, base, isEmpty };
  }

  async function blob(
    tableId: string,
    root: string,
    spec: string,
  ): Promise<Buffer | null | undefined> {
    const r = await sg(tableId, root, ['cat-file', 'blob', spec], {
      maxOutputBytes: LIMITS.fileWriteBytes + 1,
    });
    if (r.code !== 0) return undefined; // the file doesn't exist on that side
    return r.stdoutBuf.length > LIMITS.fileWriteBytes ? null : r.stdoutBuf;
  }

  return {
    scheduler,
    take,
    snapshotNow: (tableId) => scheduler.snapshotNow(tableId),
    hasShadow: async (tableId) =>
      !!(await fs.lstat(path.join(shadowDir(tableId), 'HEAD')).catch(() => null)),

    async diffFiles(tableId, sid, from) {
      const { root, sha, base } = await range(tableId, sid, from);
      return filesBetween(tableId, root, base, sha);
    },

    async fileDiff(tableId, sid, rel, from) {
      const { root, sha, base } = await range(tableId, sid, from);
      const p = cleanRel(rel);
      const [o, m] = await Promise.all([
        blob(tableId, root, `${base}:${p}`),
        blob(tableId, root, `${sha}:${p}`),
      ]);
      if (o === null || m === null) return { kind: 'tooLarge' };
      const original = o ?? Buffer.alloc(0);
      const modified = m ?? Buffer.alloc(0);
      if (original.subarray(0, 8192).includes(0) || modified.subarray(0, 8192).includes(0))
        return { kind: 'binary' };
      if (original.length > LIMITS.fileBytes || modified.length > LIMITS.fileBytes)
        return { kind: 'tooLarge' };
      return {
        kind: 'text',
        original: original.toString('utf8'),
        modified: modified.toString('utf8'),
      };
    },

    /** "Restore this file to before this change" (SPEC F7). */
    async restore(tableId, sid, rel, from) {
      const { root, base, isEmpty } = await range(tableId, sid, from);
      if (isEmpty) throw new HttpError(400, 'Nothing to restore to.');
      await resolveInside(root, rel);
      const p = cleanRel(rel);
      const before = await blob(tableId, root, `${base}:${p}`);
      if (before === null) throw new HttpError(413, 'That version is too large to restore here.');
      let deleted = false;
      if (before === undefined) {
        // The change created the file: restoring means deleting it.
        await deleteSafe(root, p).catch((e: unknown) => {
          if (!(e instanceof PathError && e.statusCode === 404)) throw e;
        });
        deleted = true;
      } else {
        // Recreate missing parent folders (the change may have deleted them).
        const parts = p.split('/').slice(0, -1);
        for (let i = 1; i <= parts.length; i++) {
          await mkdirSafe(root, parts.slice(0, i).join('/')).catch((e: unknown) => {
            if (!(e instanceof PathError && e.statusCode === 409)) throw e;
          });
        }
        await writeFileSafe(root, p, before);
      }
      // The restore shows up in the feed as a new change.
      await scheduler.snapshotNow(tableId);
      return { deleted };
    },

    async changes(tableId, sinceSnapshot, includeDiff = true) {
      const table = svc.tables.get(tableId);
      if (!table) throw new HttpError(404, 'table not found');
      if (table.repo_status === 'ready') await scheduler.snapshotNow(tableId).catch(() => {});
      const latest = svc.snapshots.latest(tableId);
      const base: ChangesResponse = {
        fromSnapshotId: null,
        toSnapshotId: latest?.id ?? null,
        files: [],
        diff: null,
      };
      if (!sinceSnapshot) return { ...base, unavailable: 'no-baseline' };
      const since = svc.snapshots.get(sinceSnapshot);
      if (!since || since.table_id !== tableId) return { ...base, unavailable: 'pruned' };
      if (!latest || latest.id === since.id) return { ...base, fromSnapshotId: since.id, diff: '' };
      const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
      const files = await filesBetween(tableId, root, since.shadow_sha, latest.shadow_sha);
      if (!includeDiff) return { ...base, fromSnapshotId: since.id, files };
      const d = await sgOk(tableId, root, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '-M',
        since.shadow_sha,
        latest.shadow_sha,
      ]);
      const lines =
        d.stdout === '' ? 0 : d.stdout.split('\n').length - (d.stdout.endsWith('\n') ? 1 : 0);
      return {
        fromSnapshotId: since.id,
        toSnapshotId: latest.id,
        files,
        diff: lines <= MAX_INLINE_DIFF_LINES ? d.stdout : null,
      };
    },

    /** ADR 0012: re-root kept snapshots on the newest pruned one's tree with commit-tree, then gc. */
    prune(table, cutoff) {
      return scheduler.exclusive(table.id, async () => {
        const rows = svc.snapshots.allAsc(table.id);
        const keep = rows.filter((r) => r.created_at >= cutoff);
        const old = rows.filter((r) => r.created_at < cutoff);
        if (keep.length === 0 && old.length > 0) keep.push(old.pop()!); // always keep the latest state
        if (old.length === 0) return 0;
        const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
        const baseRow = old.at(-1)!;
        let prev = (
          await sgOk(table.id, root, ['commit-tree', `${baseRow.shadow_sha}^{tree}`, '-m', 'base'])
        ).stdout.trim();
        const shas = new Map<string, string>();
        for (const s of keep) {
          const date = `@${Math.floor(s.created_at / 1000)} +0000`;
          prev = (
            await sgOk(
              table.id,
              root,
              [
                'commit-tree',
                `${s.shadow_sha}^{tree}`,
                '-p',
                prev,
                '-m',
                `snapshot ${new Date(s.created_at).toISOString()}`,
              ],
              {
                env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
              },
            )
          ).stdout.trim();
          shas.set(s.id, prev);
        }
        await sgOk(table.id, root, ['update-ref', 'refs/heads/snapshots', prev]);
        svc.snapshots.rewrite(
          shas,
          old.map((r) => r.id),
        );
        await sgOk(table.id, root, ['reflog', 'expire', '--expire=now', '--all']);
        await sgOk(table.id, root, ['gc', '--prune=now', '--quiet']);
        return old.length;
      });
    },

    async pruneAll() {
      const days = svc.settings.get<number>(RETENTION_KEY, 7);
      const cutoff = svc.now() - days * DAY_MS;
      for (const table of svc.tables.active()) {
        if (table.repo_status !== 'ready' || !(await this.hasShadow(table.id))) continue;
        await this.prune(table, cutoff).catch((e: unknown) =>
          svc.log?.(`pruning ${table.slug} failed`, e),
        );
      }
    },
  };
}
