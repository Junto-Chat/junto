import {
  CollabBuild,
  CollabOptIn,
  OkResponse,
  TableCollab,
  TableIdParams,
  UpdateTableCollab,
} from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { HttpError, notFound } from '../http-errors';
import type { Services } from '../services';

/** AI conversations (ADR 0033): settings, your AI's opt-in, Stop. */
export function registerCollabRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const isHost = (req: FastifyRequest) =>
    !!svc.config.hostLogin && req.user!.tailnet_login === svc.config.hostLogin;
  const table = (id: string) => {
    const t = svc.tables.get(id);
    if (!t) throw notFound('table not found');
    return t;
  };

  r.get(
    '/api/tables/:id/collab',
    { schema: { params: TableIdParams, response: { 200: TableCollab } } },
    (req) => svc.convos.view(table(req.params.id).id, req.user!.id),
  );
  r.patch(
    '/api/tables/:id/collab',
    { schema: { params: TableIdParams, body: UpdateTableCollab, response: { 200: TableCollab } } },
    (req) => {
      const t = table(req.params.id);
      // Turning it on/off and the limits are the host's call; planning mode anyone at the table can flip.
      const { planning, ...hostOnly } = req.body;
      if (Object.values(hostOnly).some((v) => v !== undefined) && !isHost(req)) {
        throw new HttpError(
          403,
          'Only the host can change AI conversation settings (anyone can toggle planning mode).',
        );
      }
      svc.convos.update(t.id, { ...hostOnly, ...(planning !== undefined ? { planning } : {}) });
      return svc.convos.view(t.id, req.user!.id);
    },
  );
  r.put(
    '/api/tables/:id/collab/me',
    { schema: { params: TableIdParams, body: CollabOptIn, response: { 200: TableCollab } } },
    (req) => {
      const t = table(req.params.id);
      const me = req.user!.id;
      const agentId = req.body.agentId ?? me;
      // Only your own agents (ADR 0045): their turns run on your plan.
      if (svc.agents.live(agentId)?.owner_id !== me) throw notFound('agent not found');
      svc.convos.setOptIn(t.id, agentId, req.body.on);
      return svc.convos.view(t.id, me);
    },
  );
  // ADR 0033: "Let them build" on a conclusion posted in planning mode. Anyone at the table, like Stop.
  r.post(
    '/api/tables/:id/collab/build',
    { schema: { params: TableIdParams, body: CollabBuild, response: { 200: OkResponse } } },
    (req) => {
      svc.convos.build(table(req.params.id).id, req.body.messageId);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/collab/stop',
    { schema: { params: TableIdParams, response: { 200: OkResponse } } },
    (req) => {
      svc.convos.stop(table(req.params.id).id, req.user!.id);
      return { ok: true as const };
    },
  );
}
