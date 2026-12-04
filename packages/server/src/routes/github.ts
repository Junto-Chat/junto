import { DevicePoll, DeviceStart, GitHubStatus, OkResponse } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Services } from '../services';

export function registerGitHubRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get('/api/github', { schema: { response: { 200: GitHubStatus } } }, (req) =>
    svc.github.status(req.user!.id),
  );
  r.post('/api/github/device/start', { schema: { response: { 200: DeviceStart } } }, (req) =>
    svc.github.start(req.user!.id),
  );
  r.post('/api/github/device/poll', { schema: { response: { 200: DevicePoll } } }, (req) =>
    svc.github.poll(req.user!.id),
  );
  r.delete('/api/github', { schema: { response: { 200: OkResponse } } }, (req) => {
    svc.github.disconnect(req.user!.id);
    return { ok: true as const };
  });
}
