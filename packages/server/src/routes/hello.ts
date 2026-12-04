import type { FastifyInstance } from 'fastify';
import { escapeHtml } from '../html';

/** M1 "Hello, <tailnet name>" page. The React UI replaces it in M2. */
export function registerHello(app: FastifyInstance): void {
  app.get('/', (req, reply) => {
    const name = escapeHtml(req.identity?.name ?? 'stranger');
    return reply
      .type('text/html; charset=utf-8')
      .send(`<!doctype html><meta charset="utf-8"><title>Junto</title><h1>Hello, ${name}</h1>`);
  });
}
