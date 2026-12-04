import { ApiError, TableIdParams, SetupRun, SetupStatus } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { toSetupRun } from '../db/setup-runs';
import { notFound } from '../http-errors';
import type { Services } from '../services';

export function registerSetupRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/tables/:id/setup',
    { schema: { params: TableIdParams, response: { 200: SetupStatus } } },
    async (req) => {
      const table = svc.tables.get(req.params.id);
      if (!table) throw notFound('table not found');
      return svc.setup.status(table);
    },
  );

  // "Run setup" button and /setup in chat (ADR 0008).
  r.post(
    '/api/tables/:id/setup',
    { schema: { params: TableIdParams, response: { 202: SetupRun, 409: ApiError } } },
    async (req, reply) => {
      const table = svc.tables.get(req.params.id);
      if (!table) throw notFound('table not found');
      const run = await svc.setup.request(table, 'manual', req.user!.id);
      void reply.code(202);
      return toSetupRun(run);
    },
  );

  // `/down` in chat (ADR 0038): stop the services this table's setup started.
  r.post(
    '/api/tables/:id/setup/down',
    { schema: { params: TableIdParams, response: { 202: SetupRun, 409: ApiError } } },
    async (req, reply) => {
      const table = svc.tables.get(req.params.id);
      if (!table) throw notFound('table not found');
      const run = await svc.setup.request(table, 'down', req.user!.id);
      void reply.code(202);
      return toSetupRun(run);
    },
  );
}
