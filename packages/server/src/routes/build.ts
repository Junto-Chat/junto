import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BuildInfo } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

/**
 * The web build this server serves: a hash of index.html, which names every hashed asset, so it changes with
 * each deploy that changes the UI. Open tabs compare it when they reconnect and offer a reload (ADR 0044).
 */
export function buildId(publicDir: string): string {
  try {
    const html = readFileSync(join(publicDir, 'index.html'));
    return createHash('sha256').update(html).digest('hex').slice(0, 12);
  } catch {
    return 'dev'; // no build: Vite serves the UI
  }
}

export function registerBuildRoute(app: FastifyInstance, publicDir: string): void {
  const id = buildId(publicDir);
  app
    .withTypeProvider<ZodTypeProvider>()
    .get('/api/build', { schema: { response: { 200: BuildInfo } } }, (_req, reply) => {
      void reply.header('cache-control', 'no-store');
      return { id };
    });
}
