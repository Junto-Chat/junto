import { newId, type Snapshot, type SnapshotFile } from '@junto/shared';
import { z } from 'zod';
import type { Db } from './index';
import { parseJsonColumn } from './json';

export type SnapshotRow = {
  id: string;
  table_id: string;
  shadow_sha: string;
  files: string;
  insertions: number;
  deletions: number;
  created_at: number;
};

const Files = z.array(
  z.object({
    path: z.string(),
    oldPath: z.string().optional(),
    status: z.enum(['A', 'M', 'D', 'R', 'T']),
    insertions: z.number(),
    deletions: z.number(),
  }),
);

export function toSnapshot(r: SnapshotRow): Snapshot {
  return {
    id: r.id,
    tableId: r.table_id,
    files: parseJsonColumn(Files, r.files) ?? [],
    insertions: r.insertions,
    deletions: r.deletions,
    createdAt: r.created_at,
  };
}

export function createSnapshots(db: Db) {
  const insert = db.prepare(
    'INSERT INTO snapshots (id, table_id, shadow_sha, files, insertions, deletions, created_at) VALUES (@id, @table_id, @shadow_sha, @files, @insertions, @deletions, @created_at)',
  );
  const byId = db.prepare<[string], SnapshotRow>('SELECT * FROM snapshots WHERE id = ?');
  const latest = db.prepare<[string], SnapshotRow>(
    'SELECT * FROM snapshots WHERE table_id = ? ORDER BY id DESC LIMIT 1',
  );
  const page = db.prepare<[{ tableId: string; before: string | null; limit: number }], SnapshotRow>(
    'SELECT * FROM snapshots WHERE table_id = @tableId AND (@before IS NULL OR id < @before) ORDER BY id DESC LIMIT @limit',
  );
  const allAsc = db.prepare<[string], SnapshotRow>(
    'SELECT * FROM snapshots WHERE table_id = ? ORDER BY id ASC',
  );
  const setSha = db.prepare('UPDATE snapshots SET shadow_sha = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM snapshots WHERE id = ?');
  return {
    create(r: {
      tableId: string;
      sha: string;
      files: SnapshotFile[];
      createdAt: number;
    }): SnapshotRow {
      const row: SnapshotRow = {
        id: newId(r.createdAt),
        table_id: r.tableId,
        shadow_sha: r.sha,
        files: JSON.stringify(r.files),
        insertions: r.files.reduce((n, f) => n + f.insertions, 0),
        deletions: r.files.reduce((n, f) => n + f.deletions, 0),
        created_at: r.createdAt,
      };
      insert.run(row);
      return row;
    },
    get: (id: string) => byId.get(id),
    latest: (tableId: string) => latest.get(tableId),
    page(tableId: string, before: string | undefined, limit: number) {
      const rows = page.all({ tableId, before: before ?? null, limit: limit + 1 });
      return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
    },
    allAsc: (tableId: string) => allAsc.all(tableId),
    /** Pruning: new SHAs for kept rows and deletion of old rows, atomically. */
    rewrite: db.transaction((shas: Map<string, string>, deleteIds: string[]) => {
      for (const [id, sha] of shas) setSha.run(sha, id);
      for (const id of deleteIds) del.run(id);
    }),
  };
}
export type Snapshots = ReturnType<typeof createSnapshots>;
