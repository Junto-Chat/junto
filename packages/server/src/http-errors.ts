import type { FastifyError, FastifyInstance } from 'fastify';

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg);
export const notFound = (msg: string) => new HttpError(404, msg);
export const conflict = (msg: string) => new HttpError(409, msg);

/** Every error response is `{ error }`. 5xx details stay in the log, never in the response. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    const status = err.statusCode ?? 500;
    if ('validation' in err && err.validation) {
      return reply.code(400).send({ error: `invalid request: ${err.message}` });
    }
    // Deliberate errors (HttpError, e.g. 503 "GitHub isn't set up") keep their message.
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    if (status >= 500) {
      req.log.error(err);
      return reply.code(500).send({ error: 'internal error' });
    }
    return reply.code(status).send({ error: err.message });
  });
}
