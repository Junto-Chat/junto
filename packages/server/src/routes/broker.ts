import {
  AiBrokerResult,
  AiDeployRequest,
  AiGitRequest,
  AiPullRequest,
  AiPullRequestEdit,
  ApprovalDecision,
  ApprovalIdParams,
  DeployConfig,
  DeployModeConfig,
  DeployStatus,
  GitNetworkResult,
  OkResponse,
  TableIdParams,
} from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { badRequest, HttpError, notFound } from '../http-errors';
import type { Services } from '../services';

/** AI git broker, approval cards and deploy hooks (ADR 0028). */
export function registerBrokerRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const isHost = (req: FastifyRequest) =>
    !!svc.config.hostLogin && req.user!.tailnet_login === svc.config.hostLogin;
  const table = (id: string) => {
    const t = svc.tables.get(id);
    if (!t) throw notFound('table not found');
    return t;
  };

  // From the `junto` CLI on the owner's laptop, while their AI is answering.
  r.post(
    '/api/ai/git',
    { schema: { body: AiGitRequest, response: { 200: AiBrokerResult } } },
    (req) => svc.broker.aiGit(req.user!.id, req.body),
  );
  r.post(
    '/api/ai/pull-request',
    { schema: { body: AiPullRequest, response: { 200: AiBrokerResult } } },
    (req) => svc.broker.aiPullRequest(req.user!.id, req.body),
  );
  r.post(
    '/api/ai/pull-request/edit',
    { schema: { body: AiPullRequestEdit, response: { 200: AiBrokerResult } } },
    (req) => svc.broker.aiPullRequestEdit(req.user!.id, req.body),
  );
  // Older helpers send no body; newer ones send the turn asking (JUNTO_RUN_ID).
  r.post('/api/ai/deploy', { schema: { response: { 200: AiBrokerResult } } }, (req) => {
    const body = AiDeployRequest.safeParse(req.body ?? {});
    if (!body.success) throw badRequest('invalid request');
    return svc.broker.aiDeploy(req.user!.id, body.data.runId);
  });

  r.post(
    '/api/approvals/:id',
    { schema: { params: ApprovalIdParams, body: ApprovalDecision, response: { 200: OkResponse } } },
    async (req) => {
      await svc.broker.decide(req.user!.id, req.params.id, req.body.approve);
      return { ok: true as const };
    },
  );

  r.get(
    '/api/tables/:id/deploy',
    { schema: { params: TableIdParams, response: { 200: DeployStatus } } },
    (req) => svc.broker.deployStatus(table(req.params.id).id, isHost(req)),
  );
  r.put(
    '/api/tables/:id/deploy',
    { schema: { params: TableIdParams, body: DeployConfig, response: { 200: DeployStatus } } },
    async (req) => {
      if (!isHost(req)) throw new HttpError(403, 'Only the host can set a deploy hook.');
      const t = table(req.params.id);
      await svc.broker.setDeployHook(t.id, req.body.url, req.body.insecure, req.user!.id);
      return svc.broker.deployStatus(t.id, true);
    },
  );
  // ADR 0040: webhook or script.
  r.put(
    '/api/tables/:id/deploy/mode',
    {
      schema: { params: TableIdParams, body: DeployModeConfig, response: { 200: DeployStatus } },
    },
    async (req) => {
      if (!isHost(req))
        throw new HttpError(403, 'Only the host can change how this table deploys.');
      const t = table(req.params.id);
      svc.broker.setDeployMode(t.id, req.body.mode, req.body.script);
      return svc.broker.deployStatus(t.id, true);
    },
  );
  r.delete(
    '/api/tables/:id/deploy',
    { schema: { params: TableIdParams, response: { 200: DeployStatus } } },
    (req) => {
      if (!isHost(req)) throw new HttpError(403, 'Only the host can remove a deploy hook.');
      const t = table(req.params.id);
      svc.broker.removeDeployHook(t.id);
      return svc.broker.deployStatus(t.id, true);
    },
  );
  r.post(
    '/api/tables/:id/deploy/run',
    { schema: { params: TableIdParams, response: { 200: GitNetworkResult } } },
    async (req) => ({
      ok: true as const,
      message: await svc.broker.humanDeploy(req.user!.id, table(req.params.id).id),
    }),
  );
}
