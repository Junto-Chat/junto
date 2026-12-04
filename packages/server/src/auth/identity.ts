import type { FastifyInstance, FastifyRequest } from 'fastify';
import { decodeMimeWord } from './mime-word';

export type Identity = { login: string; name: string; avatarUrl: string | null };
export type IdentitySource = (req: FastifyRequest) => Identity | null;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the identity hook on every non-public route. */
    identity: Identity | null;
  }
  interface FastifyContextConfig {
    /** Only /install.sh and /download/* may set this (SPEC F10.0, M7). */
    public?: boolean;
  }
}

/**
 * Rejects every request without a tailnet identity (SPEC §3.1 A1, §9.5).
 * "Public" is decided by the matched route's config, never by string-matching the URL,
 * so tricks like `/download/../api/me` can't skip the check.
 */
export function registerIdentity(app: FastifyInstance, source: IdentitySource): void {
  app.decorateRequest('identity', null);
  app.addHook('onRequest', async (req, reply) => {
    if (req.routeOptions.config?.public === true) return;
    const identity = source(req);
    if (!identity) return reply.code(401).send({ error: 'tailnet identity required' });
    req.identity = identity;
  });
}

export function firstHeader(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined || first === '' ? undefined : first;
}

// Node joins repeated unknown headers with ", ". A login never contains commas or
// whitespace, so anything like that is refused rather than guessed at.
const LOGIN = /^[^\s,]{1,320}$/;

/** Identity from the headers `tailscale serve` adds for requests from a person's device. */
export const tailscaleHeaders: IdentitySource = (req) => {
  const login = firstHeader(req, 'tailscale-user-login');
  if (!login || !LOGIN.test(login)) return null;
  const rawName = firstHeader(req, 'tailscale-user-name');
  const name = (rawName ? decodeMimeWord(rawName) : login).slice(0, 200);
  const avatarUrl = firstHeader(req, 'tailscale-user-profile-pic') ?? null;
  return { login, name, avatarUrl: avatarUrl && /^https:\/\//.test(avatarUrl) ? avatarUrl : null };
};
