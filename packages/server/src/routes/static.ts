import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

/** Vite's hashed build files: their names change with their content, so browsers keep them for good. */
const HASHED = /\/assets\/[^/]+-[\w-]{8,}(\.[a-z0-9]+)+$/i;

export function cacheControlFor(path: string): string {
  return HASHED.test(path.replaceAll('\\', '/'))
    ? 'public, max-age=31536000, immutable'
    : // index.html, sw.js, icons: always ask, so a deploy shows up at once (cheap 304 otherwise).
      'no-cache';
}

/**
 * Serve the built web UI with an index.html fallback for deep links (PLAN step 2.12).
 * Returns false when there's no build (dev uses Vite; tests don't need it).
 * Build files are sent pre-compressed (brotli/gzip, written at build time by the web package).
 */
export async function registerStatic(app: FastifyInstance, publicDir: string): Promise<boolean> {
  if (!existsSync(join(publicDir, 'index.html'))) return false;
  await app.register(fastifyStatic, {
    root: publicDir,
    wildcard: false,
    index: ['index.html'],
    preCompressed: true,
    cacheControl: false,
    setHeaders: (reply: FastifyReply, path: string) => {
      void reply.header('cache-control', cacheControlFor(path));
    },
  });
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (req.method === 'GET' && !path.startsWith('/api/') && path !== '/ws') {
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not found' });
  });
  return true;
}
