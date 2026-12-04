# 0006 — Dev identity isolation, and cross-site request checks

**Status:** Accepted (2026-11-20)

## Context
Identity is the `Tailscale-User-*` headers that `tailscale serve` adds (SPEC §3.2). Two risks follow:
1. `pnpm dev` needs a fake identity, and CLAUDE.md requires that it be impossible to enable in the production image.
2. `tailscale serve` adds a member's identity to *every* request from their device, including requests that a
   malicious website open in their browser sends to `https://junto-<host>.<tailnet>.ts.net` (PLAN G6). Without
   checks, such a page could post messages or open a WebSocket and read the chat.

## Decision
**Dev identity, in layers:**
1. The fake identity lives only in `packages/server/src/dev/`. An ESLint `no-restricted-imports` rule forbids
   importing it from anywhere else in the server.
2. tsup builds only `src/main.ts`. The server's `build` script and the app Dockerfile both fail if the string
   `JUNTO_DEV_FAKE_IDENTITY` appears in `dist/`.
3. `main.dev.ts` refuses to start when `NODE_ENV=production` or `/.dockerenv` exists. Addendum (2026-12-04): the
   container check alone can be waived with `JUNTO_DEV_ALLOW_CONTAINER=1`, so the e2e suite can run in the dev
   workspace container (`JUNTO_E2E_IN_CONTAINER=1 pnpm e2e` sets it). Production still always refuses, and the app
   image never sets it.
4. Dev identity: `JUNTO_DEV_FAKE_IDENTITY` (default `john@example.com`), overridable per browser with
   `GET /api/dev/as/:login` (sets a cookie).

**Cross-site checks (SPEC §9.5), an `onRequest` hook after the identity hook:**
- WebSocket upgrades and non-GET/HEAD/OPTIONS requests: if `Origin` is present it must equal the app's own origin,
  `https://<Host>`, where Host must be a `*.ts.net` name (also defeats DNS rebinding). Without `Origin`, a
  `Sec-Fetch-Site` other than `same-origin` is refused. With neither header, the request isn't from a browser (the
  helper, curl) and is allowed.
- Requests with a body must be `application/json` (415 otherwise), and Fastify's `text/plain` parser is removed,
  since a cross-site `<form>` can send text/plain without a CORS preflight.
- GETs are not checked: they never change state, and CORS stops other sites from reading responses.
- Dev uses `http://<Host>` with any host, because the Vite proxy keeps the browser's Host.

## Consequences
- State-changing endpoints must never be GETs.
- Clients must send JSON bodies. File uploads, if ever needed, need their own same-origin check.
