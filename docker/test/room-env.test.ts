// The room env chain (ADR 0021): `junto up` writes ~/.junto/.env → compose.yaml passes it on → the app
// container's env → the server's config. Each station has its own tests; this one runs them end to end, so a key
// that stops at one station fails here instead of on someone's first `junto up`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ROOM_ENV,
  ROOM_ENV_KEYS,
  missingRoomEnv,
  parseRoomEnv,
  renderRoomEnv,
} from '../../packages/shared/src/room-env';
import { hostCompose } from '../../packages/helper/src/up/compose';
import { DEFAULT_GITHUB_CLIENT_ID, loadConfig } from '../../packages/server/src/config';

type Service = { environment?: Record<string, string>; [setting: string]: unknown };
type Compose = { services: { app: Service; workspace: Service } };

const SOURCE = readFileSync(join(import.meta.dirname, '..', 'compose.yaml'), 'utf8');
const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)([^}]*)\}/g;

/** Compose's interpolation for the forms compose.yaml may use: ${X}, ${X:-default}, ${X-default}. */
function interpolate(value: string, env: Map<string, string>): string {
  return value.replace(VAR, (_, name: string, op: string) => {
    const v = env.get(name);
    if (op === '') return v ?? '';
    if (op.startsWith(':-')) return v ? v : op.slice(2);
    if (op.startsWith('-')) return v ?? op.slice(1);
    throw new Error(`compose.yaml uses \${${name}${op}}: teach this test that form first`);
  });
}

/** What `docker compose --env-file ~/.junto/.env up` gives each container, from the host's compose file. */
function containers(envFile: string) {
  const env = parseRoomEnv(envFile);
  const c = parse(hostCompose('0.0.0-test', SOURCE)) as Compose;
  const resolve = (s: Service) =>
    Object.fromEntries(
      Object.entries(s.environment ?? {}).map(([k, v]) => [k, interpolate(String(v), env)]),
    );
  return { app: resolve(c.services.app), workspace: resolve(c.services.workspace), compose: c };
}

/** The server's config, as main.ts loads it inside the app container. */
const serverConfig = (appEnv: Record<string, string>) =>
  loadConfig({ ...appEnv, JUNTO_LOG_LEVEL: 'silent' });

const UP = { hostname: 'junto-john', hostLogin: 'john@example.com' };

describe('compose.yaml matches the room env contract', () => {
  const c = parse(SOURCE) as Compose;

  it('passes every declared key into the container variables it names', () => {
    for (const key of ROOM_ENV_KEYS) {
      for (const svc of ['app', 'workspace'] as const) {
        for (const v of key[svc]) {
          expect(c.services[svc].environment?.[v], `${svc}.${v}`).toMatch(
            new RegExp(`\\$\\{${key.name}[:}-]`),
          );
        }
      }
      for (const s of key.settings) {
        const [svc, setting] = s.split('.') as ['app' | 'workspace', string];
        expect(String(c.services[svc][setting]), s).toMatch(new RegExp(`\\$\\{${key.name}[:}-]`));
      }
    }
  });

  it('uses no variable the contract does not declare', () => {
    const declared = new Set(ROOM_ENV_KEYS.map((k) => k.name));
    const used = [...SOURCE.replace(/#.*$/gm, '').matchAll(VAR)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((n) => !declared.has(n!))).toEqual([]);
  });
});

describe('room env chain: junto up → .env → compose → server config', () => {
  it('a fresh `junto up` gets the host login and hostnames to the server', () => {
    const { app, workspace } = containers(renderRoomEnv(UP));
    expect(missingRoomEnv(app)).toEqual([]);
    const config = serverConfig(app);
    expect(config.hostLogin).toBe('john@example.com');
    expect(config.wsHostname).toBe('junto-john-ws');
    expect(app.TS_HOSTNAME).toBe('junto-john');
    expect(workspace.TS_HOSTNAME).toBe('junto-john-ws');
  });

  it('operator keys survive an update and reach the containers', () => {
    const before = [
      '# my settings',
      `${ROOM_ENV.githubClientId.name}=Iv1.selfhosted`,
      `${ROOM_ENV.watchPoll.name}=1`,
      `${ROOM_ENV.wsMem.name}=4g`,
      'JUNTO_HOSTNAME=old-name',
      'JUNTO_VERSION=0.0.1',
      '',
    ].join('\n');
    const after = renderRoomEnv(UP, before);
    expect(after).toContain('# my settings');
    expect(after).not.toContain('old-name');
    expect(after).not.toContain('JUNTO_VERSION');
    const { app, compose } = containers(after);
    const config = serverConfig(app);
    expect(config.githubClientId).toBe('Iv1.selfhosted');
    expect(config.watchPoll).toBe(true);
    expect(interpolate(String(compose.services.workspace.mem_limit), parseRoomEnv(after))).toBe(
      '4g',
    );
  });

  it('an unset GitHub client ID falls back to the built-in one, not an empty string', () => {
    const { app } = containers(renderRoomEnv(UP));
    expect(app.JUNTO_GITHUB_CLIENT_ID).toBe('');
    expect(serverConfig(app).githubClientId).toBe(DEFAULT_GITHUB_CLIENT_ID);
  });

  it('an .env without the host login is caught before the server starts', () => {
    const { app } = containers('JUNTO_HOSTNAME=junto-john\n');
    expect(missingRoomEnv(app)).toEqual(['JUNTO_HOST_LOGIN']);
  });
});
