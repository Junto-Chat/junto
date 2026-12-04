// DEV ONLY. Never imported outside src/dev/ (ESLint rule) and never built into dist/ (tsup
// entry is src/main.ts; the app Dockerfile greps the build output for this env var name).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Identity, IdentitySource } from '../auth/identity';

const COOKIE = 'junto_dev_as';
const LOGIN = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;

export function devIdentityFromLogin(login: string): Identity {
  const local = login.split('@')[0] ?? login;
  return { login, name: local.charAt(0).toUpperCase() + local.slice(1), avatarUrl: null };
}

function cookieValue(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** Cookie override (set via /api/dev/as/:login) first, then JUNTO_DEV_FAKE_IDENTITY. */
export function fakeIdentitySource(defaultLogin: string | undefined): IdentitySource {
  return (req) => {
    const login = cookieValue(req, COOKIE) ?? defaultLogin;
    return login && LOGIN.test(login) ? devIdentityFromLogin(login) : null;
  };
}

/** GET /api/dev/as/:login — be "John" in one browser and "Stef" in another. */
export function registerDevRoutes(app: FastifyInstance): void {
  app.get<{ Params: { login: string } }>('/api/dev/as/:login', (req, reply) => {
    const { login } = req.params;
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'invalid login' });
    void reply.header(
      'set-cookie',
      `${COOKIE}=${encodeURIComponent(login)}; Path=/; HttpOnly; SameSite=Strict`,
    );
    return reply.redirect('/');
  });
}

export function readDevDefaultLogin(env: NodeJS.ProcessEnv): string {
  return env.JUNTO_DEV_FAKE_IDENTITY ?? 'john@example.com';
}
