import type { FastifyServerOptions } from 'fastify';

/**
 * Pino options with secrets redacted. M4 adds a pattern-based scrubber for GitHub tokens.
 */
export function loggerOptions(level: string): FastifyServerOptions['logger'] {
  return {
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.token',
        '*.accessToken',
        '*.access_token',
        '*.authKey',
        '*.password',
      ],
      censor: '[redacted]',
    },
  };
}
