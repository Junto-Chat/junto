import { makeEvent, Me, UpdateMe, UserList } from '@junto/shared';
import { toAgent } from '../db/agents';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { toMe, toPublicUser } from '../db/users';
import type { Services } from '../services';
import { presenceEvent } from '../ws/presence';

export function registerMeRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/api/me', { schema: { response: { 200: Me } } }, (req) =>
    toMe(req.user!, svc.config.hostLogin),
  );

  r.patch('/api/me', { schema: { body: UpdateMe, response: { 200: Me } } }, (req) => {
    const row = svc.users.update(req.user!.id, req.body)!;
    // Names changed: clients refetch /api/users when presence arrives.
    svc.hub.broadcast(presenceEvent(svc));
    // The AI name, avatar and character are the first agent's (ADR 0045).
    if (req.body.aiName !== undefined || req.body.aiAvatar !== undefined)
      svc.hub.broadcast(makeEvent('agents.updated', { agents: svc.agents.list().map(toAgent) }));
    return toMe(row, svc.config.hostLogin);
  });

  r.get('/api/users', { schema: { response: { 200: UserList } } }, () => ({
    users: svc.users.list().map(toPublicUser),
  }));
}
