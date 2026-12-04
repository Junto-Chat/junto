/* global self */
// Junto's service worker exists only so browsers offer "Install Junto" (ADR 0044). It caches nothing and
// handles no requests: the app, the API and the WebSocket always come straight from the room server, so an
// installed Junto never runs old code after a deploy.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
