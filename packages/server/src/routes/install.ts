import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { firstHeader } from '../auth/identity';
import type { Services } from '../services';

/** The only names /download/:file serves (SPEC F10.0). Anything else is 404. */
export const DOWNLOADS = new Set([
  'junto-linux-x64',
  'junto-linux-arm64',
  'junto-darwin-x64',
  'junto-darwin-arm64',
  'checksums.txt',
]);

/**
 * The ONLY public routes (no tailnet identity needed): the installer and the binaries. They hold
 * nothing secret and are still reachable only inside the tailnet (SPEC F10.0, ADR 0017).
 */
export function registerInstallRoutes(app: FastifyInstance, svc: Services): void {
  app.get('/install.sh', { config: { public: true } }, async (req, reply) => {
    const template = await fs.readFile(svc.config.installScriptPath, 'utf8').catch(() => null);
    if (template === null)
      return reply
        .code(404)
        .type('text/plain')
        .send('install.sh is not available on this server\n');
    const host = (
      firstHeader(req, 'x-forwarded-host') ??
      firstHeader(req, 'host') ??
      'localhost'
    ).toLowerCase();
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host))
      return reply.code(400).type('text/plain').send('bad host\n');
    const scheme = /\.ts\.net(:443)?$/.test(host) ? 'https' : 'http';
    const server = `${scheme}://${host.replace(/:443$/, '')}`;
    return reply
      .type('text/plain; charset=utf-8')
      .send(template.split('__JUNTO_SERVER__').join(server));
  });

  app.get<{ Params: { file: string } }>(
    '/download/:file',
    { config: { public: true } },
    async (req, reply) => {
      const { file } = req.params;
      if (!DOWNLOADS.has(file)) return reply.code(404).send({ error: 'not found' });
      const full = path.join(svc.config.downloadsDir, file);
      const st = await fs.stat(full).catch(() => null);
      if (!st?.isFile()) return reply.code(404).send({ error: 'not built on this server' });
      return reply
        .type(file === 'checksums.txt' ? 'text/plain; charset=utf-8' : 'application/octet-stream')
        .header('content-length', st.size)
        .send(createReadStream(full));
    },
  );
}
