// Enforces the container-split rules (CLAUDE.md, SPEC F1/§9.2, ADR 0005) on docker/compose.yaml,
// and on any other compose file in docker/ (e.g. future dev overrides).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Service = {
  user?: string;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  read_only?: boolean;
  privileged?: boolean;
  devices?: unknown[];
  network_mode?: string;
  pid?: string;
  ipc?: string;
  userns_mode?: string;
  init?: boolean;
  networks?: string[] | Record<string, unknown>;
  volumes?: (string | { type?: string; source?: string; target?: string })[];
  pids_limit?: number;
  mem_limit?: string | number;
};
type Compose = { services: Record<string, Service>; volumes?: Record<string, unknown> };

const dir = join(import.meta.dirname, '..');
const files = readdirSync(dir).filter((f) => /^(compose|docker-compose).*\.ya?ml$/.test(f));
const FORBIDDEN_CAPS = [
  'ALL',
  'NET_ADMIN',
  'SYS_ADMIN',
  'SYS_PTRACE',
  'SYS_MODULE',
  'SYS_RAWIO',
  'NET_RAW',
  'DAC_READ_SEARCH',
  'BPF',
  'PERFMON',
];

const networksOf = (s: Service) =>
  Array.isArray(s.networks) ? s.networks : Object.keys(s.networks ?? {});

const mounts = (s: Service) =>
  (s.volumes ?? []).map((v) => {
    if (typeof v !== 'string')
      return { source: v.source ?? '', target: v.target ?? '', type: v.type };
    const [source = '', target = ''] = v.split(':');
    return { source, target, type: undefined };
  });

it('finds docker/compose.yaml', () => {
  expect(files).toContain('compose.yaml');
});

describe.each(files)('%s', (file) => {
  const compose = parse(readFileSync(join(dir, file), 'utf8')) as Compose;
  const services = Object.entries(compose.services ?? {});
  const app = compose.services.app;
  const ws = compose.services.workspace;

  it('has exactly the app and workspace services', () => {
    expect(Object.keys(compose.services).sort()).toEqual(['app', 'workspace']);
  });

  it.each(services)('%s: no privileged, devices, host namespaces or docker socket', (_name, s) => {
    expect(s.privileged ?? false).toBe(false);
    expect(s.devices ?? []).toEqual([]);
    expect(s.network_mode).toBeUndefined();
    expect(s.pid).toBeUndefined();
    expect(s.ipc).toBeUndefined();
    expect(s.userns_mode).toBeUndefined();
    for (const m of mounts(s)) {
      expect(m.source, 'docker socket').not.toMatch(/docker\.sock/);
      // Named volumes only: a bind mount source starts with / . or ~, or has type: bind.
      expect(m.type ?? 'volume', 'bind mount').not.toBe('bind');
      expect(m.source, 'bind mount').not.toMatch(/^[/.~$]/);
    }
  });

  it.each(services)('%s: has its own network and init', (_name, s) => {
    expect(networksOf(s)).toHaveLength(1);
    expect(s.init).toBe(true);
    expect(s.pids_limit).toBeGreaterThan(0);
    expect(s.mem_limit).toBeDefined();
  });

  it('services share no network', () => {
    expect(app && ws).toBeTruthy();
    const shared = networksOf(app!).filter((n) => networksOf(ws!).includes(n));
    expect(shared).toEqual([]);
    expect(networksOf(app!)).not.toContain('default');
    expect(networksOf(ws!)).not.toContain('default');
  });

  it('junto-data is mounted only into app; workspace volume is the only shared mount', () => {
    expect(mounts(ws!).map((m) => m.source)).not.toContain('junto-data');
    expect(mounts(ws!).some((m) => m.target === '/data')).toBe(false);
    expect(mounts(app!).map((m) => m.source)).toContain('junto-data');
    const shared = mounts(app!)
      .map((m) => m.source)
      .filter((src) => mounts(ws!).some((m) => m.source === src));
    expect(shared).toEqual(['junto-workspace']);
  });

  it('app is fully locked down', () => {
    expect(app!.user).toBe('1000:1000');
    expect(app!.cap_drop).toEqual(['ALL']);
    expect(app!.cap_add ?? []).toEqual([]);
    expect(app!.security_opt).toContain('no-new-privileges:true');
    expect(app!.read_only).toBe(true);
  });

  it('workspace keeps Docker defaults minus NET_RAW and adds nothing dangerous', () => {
    expect(ws!.cap_drop).toContain('NET_RAW');
    for (const cap of ws!.cap_add ?? []) {
      expect(FORBIDDEN_CAPS).not.toContain(cap.replace(/^CAP_/, ''));
    }
    expect((ws!.security_opt ?? []).join(' ')).not.toMatch(/unconfined/);
  });
});
