import type { FastifyInstance, FastifyRequest } from 'fastify';
import { firstHeader } from './identity';

/**
 * How the app's own origin is derived from a request.
 * - production: `https://<Host>`, and Host must be a MagicDNS name (`*.ts.net`), which is
 *   what `tailscale serve` answers on. That also defeats DNS rebinding.
 * - dev: `http://<Host>` (the Vite proxy keeps the browser's Host).
 */
export type OriginPolicy = { scheme: 'https' | 'http'; requireTsNet: boolean };
export const PRODUCTION_ORIGIN_POLICY: OriginPolicy = { scheme: 'https', requireTsNet: true };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function ownOrigin(req: FastifyRequest, policy: OriginPolicy): string | null {
  // tailscale serve sets X-Forwarded-Host to the name the browser used. Prefer it in case the
  // proxy ever rewrites Host. A cross-site page can't set it: custom headers need a CORS
  // preflight, which this server never approves.
  const host = (firstHeader(req, 'x-forwarded-host') ?? firstHeader(req, 'host'))?.toLowerCase();
  if (!host || !/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  if (policy.requireTsNet && !/\.ts\.net(:443)?$/.test(host)) return null;
  return `${policy.scheme}://${host.replace(/:443$/, '')}`;
}

function isWebSocketUpgrade(req: FastifyRequest): boolean {
  return firstHeader(req, 'upgrade')?.toLowerCase() === 'websocket';
}

/**
 * Cross-site request checks (SPEC §9.5, ADR 0006). `tailscale serve` adds the member's
 * identity to any request from their device, including ones a malicious page triggers.
 * Requests with neither `Origin` nor `Sec-Fetch-Site` (helper, curl) aren't from a browser.
 */
export function registerOriginCheck(app: FastifyInstance, policy: OriginPolicy): void {
  // A cross-site <form> can send text/plain without a CORS preflight. Only JSON is accepted.
  app.removeContentTypeParser('text/plain');

  app.addHook('onRequest', async (req, reply) => {
    const upgrade = isWebSocketUpgrade(req);
    if (!upgrade && SAFE_METHODS.has(req.method)) return;

    const origin = firstHeader(req, 'origin');
    const fetchSite = firstHeader(req, 'sec-fetch-site');
    if (origin !== undefined) {
      if (origin !== ownOrigin(req, policy)) {
        return reply.code(403).send({ error: 'cross-origin request refused' });
      }
    } else if (fetchSite !== undefined && fetchSite !== 'same-origin') {
      return reply.code(403).send({ error: 'cross-origin request refused' });
    }

    if (!upgrade && hasBody(req)) {
      const type = firstHeader(req, 'content-type')?.split(';')[0]?.trim().toLowerCase();
      // Raw file bytes only on the upload route (ADR 0031). Like JSON, application/octet-stream can't be
      // sent cross-site without a CORS preflight, which this server never approves.
      const upload =
        type === 'application/octet-stream' &&
        req.method === 'POST' &&
        /^\/api\/tables\/[0-9A-Z]{26}\/uploads$/.test(req.url.split('?')[0] ?? '');
      if (type !== 'application/json' && !upload) {
        return reply.code(415).send({ error: 'content-type must be application/json' });
      }
    }
  });
}

function hasBody(req: FastifyRequest): boolean {
  const len = firstHeader(req, 'content-length');
  return (len !== undefined && len !== '0') || firstHeader(req, 'transfer-encoding') !== undefined;
}
