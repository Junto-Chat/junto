import {
  ChangesQuery,
  ChangesResponse,
  GitDiff,
  RestoreBody,
  RestoreResult,
  TableIdParams,
  SnapshotDiffFiles,
  SnapshotDiffQuery,
  SnapshotPage,
  SnapshotPageQuery,
  SnapshotParams,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { toSnapshot } from '../db/snapshots';
import { notFound } from '../http-errors';
import type { Services } from '../services';

export function registerSnapshotRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/tables/:id/snapshots',
    {
      schema: {
        params: TableIdParams,
        querystring: SnapshotPageQuery,
        response: { 200: SnapshotPage },
      },
    },
    (req) => {
      if (!svc.tables.get(req.params.id)) throw notFound('table not found');
      const { rows, hasMore } = svc.snapshots.page(
        req.params.id,
        req.query.before,
        req.query.limit,
      );
      return { snapshots: rows.map(toSnapshot), hasMore };
    },
  );

  // Without ?path: the files in the change. With ?path: two texts for Monaco (G18: ?from= for ranges).
  r.get(
    '/api/tables/:id/snapshots/:sid/diff',
    {
      schema: {
        params: SnapshotParams,
        querystring: SnapshotDiffQuery,
        response: { 200: z.union([SnapshotDiffFiles, GitDiff]) },
      },
    },
    async (req) => {
      const { id, sid } = req.params;
      if (req.query.path) return svc.snap.fileDiff(id, sid, req.query.path, req.query.from);
      return { files: await svc.snap.diffFiles(id, sid, req.query.from) };
    },
  );

  r.post(
    '/api/tables/:id/snapshots/:sid/restore',
    { schema: { params: SnapshotParams, body: RestoreBody, response: { 200: RestoreResult } } },
    async (req) => {
      const { deleted } = await svc.snap.restore(
        req.params.id,
        req.params.sid,
        req.body.path,
        req.body.from,
      );
      return { ok: true as const, deleted };
    },
  );

  // Used by the helper to build "Workspace changes since your last turn" (SPEC §6.2).
  r.get(
    '/api/tables/:id/changes',
    {
      schema: {
        params: TableIdParams,
        querystring: ChangesQuery,
        response: { 200: ChangesResponse },
      },
    },
    async (req) => svc.snap.changes(req.params.id, req.query.sinceSnapshot),
  );
}
