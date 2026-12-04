import { firstHeader } from '../auth/identity';
import { OkResponse, RunContext, RunContextQuery, RunIdParams, ServerInfo } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { runContext, sshAlias } from '../ai/context';
import { HttpError, notFound } from '../http-errors';
import type { Services } from '../services';
import pkg from '../../package.json' with { type: 'json' };

export function registerRunRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/runs/:runId/context',
    {
      schema: { params: RunIdParams, querystring: RunContextQuery, response: { 200: RunContext } },
    },
    async (req) => {
      const run = svc.runs.get(req.params.runId);
      if (!run) throw notFound('run not found');
      return runContext(svc, run, req.user!.id, req.query.chatOnly === '1');
    },
  );

  r.post(
    '/api/runs/:runId/cancel',
    { schema: { params: RunIdParams, response: { 200: OkResponse } } },
    (req) => {
      const run = svc.runs.get(req.params.runId);
      if (!run) throw notFound('run not found');
      if (run.owner_id !== req.user!.id)
        throw new HttpError(
          403,
          `Only ${svc.users.get(run.owner_id)?.display_name ?? 'the owner'} can stop this run.`,
        );
      svc.ai.cancel(run.id, req.user!.id);
      return { ok: true as const };
    },
  );

  // For `junto join` (ADR 0014): where the workspace is and what to call it.
  r.get('/api/server-info', { schema: { response: { 200: ServerInfo } } }, (req) => {
    const host = (
      firstHeader(req, 'x-forwarded-host') ??
      firstHeader(req, 'host') ??
      'localhost'
    ).toLowerCase();
    const isTs = /\.ts\.net(:443)?$/.test(host);
    const bare = host.replace(/:443$/, '');
    const tailnet = isTs ? bare.split('.').slice(1).join('.') : null;
    const alias = sshAlias(svc, bare);
    return {
      appUrl: `${isTs ? 'https' : 'http'}://${bare}`,
      workspaceHost: tailnet ? `${alias}.${tailnet}` : alias,
      sshAlias: alias,
      tailnet,
      version: pkg.version,
    };
  });
}
