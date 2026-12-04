import { z } from 'zod';
import { Ulid } from '../ids';
import { Timestamp } from '../schema-helpers';

export const SnapshotFile = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  status: z.enum(['A', 'M', 'D', 'R', 'T']),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type SnapshotFile = z.infer<typeof SnapshotFile>;

export const Snapshot = z.object({
  id: Ulid,
  tableId: Ulid,
  files: z.array(SnapshotFile),
  insertions: z.number().int(),
  deletions: z.number().int(),
  createdAt: Timestamp,
});
export type Snapshot = z.infer<typeof Snapshot>;

export const SnapshotPageQuery = z.object({
  before: Ulid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const SnapshotPage = z.object({ snapshots: z.array(Snapshot), hasMore: z.boolean() });

export const SnapshotParams = z.object({ id: Ulid, sid: Ulid });
/** G18: `from` = the first snapshot of a merged feed message; the base is its parent. */
export const SnapshotDiffQuery = z.object({
  from: Ulid.optional(),
  path: z.string().min(1).max(4096).optional(),
});
export const SnapshotDiffFiles = z.object({ files: z.array(SnapshotFile) });
export const RestoreBody = z.object({ path: z.string().min(1).max(4096), from: Ulid.optional() });
export const RestoreResult = z.object({ ok: z.literal(true), deleted: z.boolean() });

/** GET /api/tables/:id/changes?sinceSnapshot= (used by the helper, SPEC §6.2). */
export const ChangesQuery = z.object({ sinceSnapshot: Ulid.optional() });
export const ChangesResponse = z.object({
  fromSnapshotId: Ulid.nullable(),
  toSnapshotId: Ulid.nullable(),
  files: z.array(SnapshotFile),
  /** Full unified diff only when it's ≤ 150 lines. */
  diff: z.string().nullable(),
  unavailable: z.enum(['no-baseline', 'pruned']).optional(),
});
export type ChangesResponse = z.infer<typeof ChangesResponse>;

/** meta on a change_feed message. */
export const ChangeFeedMeta = z.object({
  snapshotIds: z.array(Ulid).min(1),
  files: z.array(SnapshotFile),
  insertions: z.number().int(),
  deletions: z.number().int(),
});
export type ChangeFeedMeta = z.infer<typeof ChangeFeedMeta>;
