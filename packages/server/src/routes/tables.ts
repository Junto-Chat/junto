import {
  ApiError,
  CreateTable,
  parseGitHubUrl,
  Table,
  TableIdParams,
  TableList,
  UpdateTable,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { notFound } from '../http-errors';
import { tableReady } from '../tables/lifecycle';
import type { Services } from '../services';

export function registerTableRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // Visibility (SPEC F3): every tailnet user sees every non-archived table.
  r.get(
    '/api/tables',
    {
      schema: {
        querystring: z.object({ includeArchived: z.enum(['true', 'false']).optional() }),
        response: { 200: TableList },
      },
    },
    (req) => ({ tables: svc.tables.listFor(req.user!.id, req.query.includeArchived === 'true') }),
  );

  r.post(
    '/api/tables',
    { schema: { body: CreateTable, response: { 201: Table, 409: ApiError } } },
    async (req, reply) => {
      const gh = req.body.repo.cloneUrl ? parseGitHubUrl(req.body.repo.cloneUrl) : null;
      // M3: public repos only. M4 clones with the creator's GitHub token.
      const row = await svc.repos.createTable(
        req.body.name,
        req.user!.id,
        gh ? { url: gh.url, label: `github.com/${gh.owner}/${gh.repo}` } : null,
      );
      void reply.code(201);
      return svc.tables.getFor(row.id, req.user!.id)!;
    },
  );

  r.patch(
    '/api/tables/:id',
    {
      schema: { params: TableIdParams, body: UpdateTable, response: { 200: Table, 404: ApiError } },
    },
    async (req) => {
      if (!svc.tables.get(req.params.id)) throw notFound('table not found');
      const row = svc.tables.update(req.params.id, req.body)!;
      if (req.body.archived === true) await svc.watchers.stop(row.id);
      if (req.body.autoSetup !== undefined || req.body.archived !== undefined)
        await svc.setup.writeAutoList().catch((e: unknown) => req.log.warn(e, 'auto setup list'));
      if (req.body.archived === false && row.repo_status === 'ready') {
        await tableReady(svc, row, { boot: true }).catch((e: unknown) =>
          req.log.warn(e, 'not watching table'),
        );
      }
      // ADR 0048: a remote saved on a blank table is cloned into it (in the background).
      if (req.body.remoteUrl && row.repo_status === 'ready' && !row.archived) {
        void svc.repos
          .adoptRemote(row.id, req.user!.id)
          .catch((e: unknown) => req.log.warn(e, 'adopt remote'));
      }
      return svc.tables.getFor(req.params.id, req.user!.id)!;
    },
  );
}
