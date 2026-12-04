import type { FastifyInstance } from 'fastify';
import { roomName } from '../room';
import type { Services } from '../services';

/**
 * ADR 0044: the web app manifest that makes Junto installable as an app. Served by the API (not as a static
 * file) so the installed app carries the room's name: "Junto · Pendoo", one app per room.
 */
export function webManifest(room: string) {
  return {
    id: '/',
    name: room.toLowerCase() === 'junto' ? 'Junto' : `Junto · ${room}`,
    short_name: room.length <= 12 ? room : 'Junto',
    description: 'The group chat where everyone brings their own AI.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f7f3ec',
    theme_color: '#f7f3ec',
    icons: [
      { src: '/icons/junto-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/junto-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/junto-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}

export function registerManifestRoute(app: FastifyInstance, svc: Services): void {
  app.get('/api/manifest.webmanifest', (_req, reply) => {
    void reply
      .header('content-type', 'application/manifest+json; charset=utf-8')
      .header('cache-control', 'no-cache');
    return JSON.stringify(webManifest(roomName(svc)));
  });
}
