import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  autoSetupTables,
  envLoader,
  parseEnviron,
  Queue,
  selectProcesses,
  tablesWithSetup,
  ulid,
  validateRequest,
} from '../workspace/bin/setup-runner.mjs';

const id = ulid();

describe('setup runner', () => {
  it('makes valid, sortable ULIDs', () => {
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(ulid(1000) < ulid(2000)).toBe(true);
  });

  it('validates requests', () => {
    expect(validateRequest({ id, table: 'api', reason: 'manual', requestedBy: id })).toEqual({
      id,
      table: 'api',
      reason: 'manual',
      requestedBy: id,
    });
    expect(validateRequest({ id, table: 'api', reason: 'table-created' })?.requestedBy).toBeNull();
    for (const bad of [
      null,
      'x',
      { id: 'nope', table: 'api', reason: 'manual' },
      { id, table: '../etc', reason: 'manual' },
      { id, table: '.junto-runtime', reason: 'manual' },
      { id, table: 'api', reason: 'rm -rf' },
      { id, table: 'api', reason: 'manual', requestedBy: 5 },
    ]) {
      expect(validateRequest(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('queues FIFO and drops a second request for a table already waiting', () => {
    const q = new Queue();
    expect(q.push({ id: ulid(), table: 'a', reason: 'manual', requestedBy: null })).toBe(true);
    expect(q.push({ id: ulid(), table: 'b', reason: 'manual', requestedBy: null })).toBe(true);
    expect(q.push({ id: ulid(), table: 'a', reason: 'manual', requestedBy: null })).toBe(false);
    expect([q.shift()?.table, q.shift()?.table, q.size]).toEqual(['a', 'b', 0]);
  });

  it('finds real table folders with a regular setup.sh only', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'junto-ws-'));
    const mk = (table: string) => {
      mkdirSync(join(ws, table, '.junto'), { recursive: true });
      writeFileSync(join(ws, table, '.junto', 'setup.sh'), 'echo hi');
    };
    mk('api');
    mk('web');
    mkdirSync(join(ws, 'nosetup'));
    mk('.hidden');
    symlinkSync(join(ws, 'api'), join(ws, 'linked')); // symlinked table: skipped
    mkdirSync(join(ws, 'linkscript', '.junto'), { recursive: true });
    symlinkSync('/etc/passwd', join(ws, 'linkscript', '.junto', 'setup.sh')); // symlinked script: skipped
    expect(await tablesWithSetup(ws)).toEqual(['api', 'web']);
  });
});

describe('setup runner: auto setup and down (ADR 0038)', () => {
  it('reads auto.json, ignoring junk; missing means no table', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'junto-auto-'));
    const file = join(dir, 'auto.json');
    expect(await autoSetupTables(file)).toEqual([]);
    writeFileSync(file, JSON.stringify({ tables: ['api', '../etc', 5, 'web'] }));
    expect(await autoSetupTables(file)).toEqual(['api', 'web']);
    writeFileSync(file, 'not json');
    expect(await autoSetupTables(file)).toEqual([]);
  });

  it('a down replaces a setup still waiting for that table', () => {
    const q = new Queue();
    q.push({ id: ulid(), table: 'a', reason: 'manual', requestedBy: null });
    q.push({ id: ulid(), table: 'b', reason: 'manual', requestedBy: null });
    expect(q.push({ id: ulid(), table: 'a', reason: 'down', requestedBy: null })).toBe(true);
    expect(q.push({ id: ulid(), table: 'a', reason: 'down', requestedBy: null })).toBe(false);
    expect(q.jobs.map((j) => `${j.table}:${j.reason}`)).toEqual(['b:manual', 'a:down']);
  });

  it('parses /proc environ', () => {
    expect(parseEnviron('A=1\0JUNTO_TABLE=api\0X=a=b\0')).toEqual({
      A: '1',
      JUNTO_TABLE: 'api',
      X: 'a=b',
    });
  });

  it("stops the table's tagged processes, but not other tmux sessions or tmux itself", () => {
    const p = (pid: number, comm: string, env: Record<string, string>) => ({ pid, comm, env });
    const procs = [
      p(10, 'redis-server', { JUNTO_TABLE: 'api' }), // daemon from setup
      p(11, 'uvicorn', { JUNTO_TABLE: 'api', TMUX_PANE: '%1' }), // in setup's tmux session
      p(12, 'bash', { JUNTO_TABLE: 'api', TMUX_PANE: '%2' }), // an AI's session on that tmux server
      p(13, 'tmux: server', { JUNTO_TABLE: 'api' }),
      p(14, 'postgres', { JUNTO_TABLE: 'web' }), // another table
      p(15, 'node', {}), // untagged
      p(16, 'vite', { JUNTO_TABLE: 'api', TMUX_PANE: '%9' }), // pane gone from the list
    ];
    const panes = new Map([
      ['%1', 'api-dev'],
      ['%2', 'sam-shell'],
    ]);
    expect(selectProcesses('api', procs, panes, new Set(['api-dev'])).map((x) => x.pid)).toEqual([
      10, 11,
    ]);
  });
});

describe('setup runner: deploy scripts (ADR 0040)', () => {
  const sha = 'a'.repeat(40);
  const ok = {
    id,
    table: 'api',
    reason: 'deploy',
    commit: sha,
    branch: 'main',
    script: '.junto/deploy.sh',
  };

  it('validates deploy requests: a commit, a branch and a script inside the repo', () => {
    expect(validateRequest(ok)).toMatchObject({
      reason: 'deploy',
      deploy: { commit: sha, branch: 'main', script: '.junto/deploy.sh' },
    });
    for (const bad of [
      { ...ok, commit: 'HEAD' },
      { ...ok, commit: undefined },
      { ...ok, branch: '-x' },
      { ...ok, branch: 'a..b' },
      { ...ok, script: '/etc/passwd' },
      { ...ok, script: '../x.sh' },
      { ...ok, script: 'ops/../../x.sh' },
      { ...ok, script: 'a b.sh' },
      { ...ok, script: '$(id).sh' },
    ]) {
      expect(validateRequest(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(validateRequest({ ...ok, script: 'ops/deploy-prod.sh' })).not.toBeNull();
  });

  it('never drops a deploy, and a setup or down never replaces one', () => {
    const q = new Queue();
    const job = (reason: string) => ({ id: ulid(), table: 'a', reason, requestedBy: null });
    expect(q.push(job('manual'))).toBe(true);
    expect(
      q.push({ ...job('deploy'), deploy: { commit: sha, branch: 'main', script: 'd.sh' } }),
    ).toBe(true);
    expect(
      q.push({ ...job('deploy'), deploy: { commit: sha, branch: 'main', script: 'd.sh' } }),
    ).toBe(true);
    expect(q.push(job('down'))).toBe(true); // replaces the waiting setup only
    expect(q.jobs.map((j) => j.reason)).toEqual(['deploy', 'deploy', 'down']);
  });

  it('loads env files in order: committed defaults, shared secrets, then the script own', () => {
    expect(envLoader('deploy')).toContain('for f in env .env deploy.env');
    expect(envLoader('setup')).toContain('for f in env .env setup.env');
  });
});
