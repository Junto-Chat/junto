import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppDeps } from '../src/app';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db';

export const testConfig = loadConfig({
  JUNTO_LOG_LEVEL: 'silent',
  JUNTO_PUBLIC_DIR: '/nonexistent-junto-public',
  JUNTO_WORKSPACE_DIR: '/workspace',
  JUNTO_HOST_LOGIN: 'john@example.com',
});
export const HOST = 'junto-john.tail1234.ts.net';
export const ORIGIN = `https://${HOST}`;
export const JOHN = { 'tailscale-user-login': 'john@example.com', 'tailscale-user-name': 'John' };
export const STEF = { 'tailscale-user-login': 'stef@example.com', 'tailscale-user-name': 'Stef' };

/** A fresh fake /workspace for each app. */
export function tempWorkspace(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'junto-test-'))), 'workspace');
  mkdirSync(dir);
  return dir;
}

export async function makeApp(
  deps: AppDeps = {},
  extra?: (app: FastifyInstance) => void,
  config: Partial<typeof testConfig> = {},
): Promise<FastifyInstance> {
  const ws = tempWorkspace();
  const app = await buildApp(
    { ...testConfig, workspaceDir: ws, dataDir: join(ws, '..', 'data'), ...config },
    { db: openDb(':memory:'), jobs: false, watch: false, ...deps },
  );
  app.services.appNode = () => Promise.resolve(null); // never ask this machine's real tailscale
  extra?.(app);
  await app.ready();
  return app;
}

/** JSON request as a given user, passing the origin check like a same-origin browser. */
export function as(user: Record<string, string>) {
  return (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => ({
    method,
    url,
    headers: {
      ...user,
      host: HOST,
      origin: ORIGIN,
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
  });
}
