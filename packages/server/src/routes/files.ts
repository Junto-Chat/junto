import path from 'node:path';
import {
  FileQuery,
  FileResponse,
  FilesResponse,
  FsOp,
  OkResponse,
  PutFile,
  PutFileResponse,
  TableIdParams,
  TreeQuery,
  TreeResponse,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { listFilesRg } from '../fs/quick-open';
import {
  createFileSafe,
  deleteSafe,
  listDirSafe,
  mkdirSafe,
  readFileSafe,
  renameSafe,
  writeFileSafe,
} from '../fs/safe-fs';
import { assertTableRoot, cleanRel } from '../fs/safe-path';
import { tableGit } from '../git/safe-git';
import { conflict, notFound } from '../http-errors';
import type { Services } from '../services';

/** Look up the table and guard its folder. Every file route starts here. */
export async function guardedRoot(svc: Services, tableId: string): Promise<string> {
  const table = svc.tables.get(tableId);
  if (!table) throw notFound('table not found');
  if (table.repo_status !== 'ready') throw conflict(`repo is ${table.repo_status}`);
  return assertTableRoot(svc.config.workspaceDir, table.slug);
}

export function registerFileRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/tables/:id/tree',
    { schema: { params: TableIdParams, querystring: TreeQuery, response: { 200: TreeResponse } } },
    async (req) => {
      const root = await guardedRoot(svc, req.params.id);
      const dir = cleanRel(req.query.path);
      const { entries, truncated } = await listDirSafe(root, dir);
      const rel = (name: string) => (dir ? `${dir}/${name}` : name);
      const ignored = await tableGit(root).ignored(entries.map((e) => rel(e.name)));
      return {
        path: dir,
        truncated,
        entries: entries.map((e) => ({ ...e, ignored: ignored.has(rel(e.name)) })),
      };
    },
  );

  r.get(
    '/api/tables/:id/file',
    { schema: { params: TableIdParams, querystring: FileQuery, response: { 200: FileResponse } } },
    async (req) => {
      const root = await guardedRoot(svc, req.params.id);
      return readFileSafe(root, req.query.path);
    },
  );

  r.put(
    '/api/tables/:id/file',
    { schema: { params: TableIdParams, body: PutFile, response: { 200: PutFileResponse } } },
    async (req) => {
      // No overwrite protection in v1: last write wins (SPEC F5).
      const root = await guardedRoot(svc, req.params.id);
      return writeFileSafe(root, req.body.path, req.body.content);
    },
  );

  r.post(
    '/api/tables/:id/fs',
    { schema: { params: TableIdParams, body: FsOp, response: { 200: OkResponse } } },
    async (req) => {
      const root = await guardedRoot(svc, req.params.id);
      const op = req.body;
      switch (op.op) {
        case 'create':
          await createFileSafe(root, op.path);
          break;
        case 'mkdir':
          await mkdirSafe(root, op.path);
          break;
        case 'delete':
          await deleteSafe(root, op.path);
          break;
        case 'rename':
          await renameSafe(root, op.path, op.to);
          break;
      }
      return { ok: true as const };
    },
  );

  r.get(
    '/api/tables/:id/files',
    { schema: { params: TableIdParams, response: { 200: FilesResponse } } },
    async (req) => {
      const root = await guardedRoot(svc, req.params.id);
      const { files, truncated } = await listFilesRg(root);
      return { files: files.map((f) => f.split(path.sep).join('/')), truncated };
    },
  );
}
