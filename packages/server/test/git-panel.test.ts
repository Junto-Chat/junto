import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitPanel } from '../src/git/panel';
import { forgetRepoGuard, safeGitOk } from '../src/git/safe-git';
import { as, JOHN, makeApp } from './helpers';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Other', '-c', 'user.email=o@x', ...args], {
    cwd,
    encoding: 'utf8',
  });
const creds = { token: 'unused', askpass: '/bin/false' };
const john = { name: 'John', email: 'john@example.com' };

let root: string;
beforeEach(async () => {
  forgetRepoGuard();
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'junto-panel-'))), 'table');
  mkdirSync(root);
  await safeGitOk(['init', '-b', 'main', '--template='], { cwd: root });
});

describe('git panel (real repos)', () => {
  it('status on a fresh repo, then staged/modified/untracked/renamed/deleted', async () => {
    const p = gitPanel(root);
    writeFileSync(join(root, 'a.txt'), 'a');
    let s = await p.status();
    expect(s).toMatchObject({
      branch: 'main',
      initial: true,
      detached: false,
      ahead: 0,
      behind: 0,
    });
    expect(s.files).toEqual([{ path: 'a.txt', index: '?', worktree: '?', kind: 'untracked' }]);

    writeFileSync(join(root, 'b c.txt'), 'b'); // a space in the name
    writeFileSync(
      join(root, 'old.txt'),
      'old content that is long enough to detect a rename\n'.repeat(5),
    );
    await p.stage(['a.txt', 'b c.txt', 'old.txt']);
    await p.commit('first', john);
    writeFileSync(join(root, 'a.txt'), 'a2');
    rmSync(join(root, 'b c.txt'));
    git(root, 'mv', 'old.txt', 'new.txt');
    writeFileSync(join(root, 'u.txt'), 'u');
    s = await p.status();
    expect(s.initial).toBe(false);
    const byPath = Object.fromEntries(s.files.map((f) => [f.path, f]));
    expect(byPath['a.txt']).toMatchObject({ index: '.', worktree: 'M', kind: 'changed' });
    expect(byPath['b c.txt']).toMatchObject({ index: '.', worktree: 'D' });
    expect(byPath['new.txt']).toMatchObject({ kind: 'renamed', origPath: 'old.txt', index: 'R' });
    expect(byPath['u.txt']).toMatchObject({ kind: 'untracked' });
  });

  it('diffs as two texts (HEAD vs working, HEAD vs index), and flags binary', async () => {
    const p = gitPanel(root);
    writeFileSync(join(root, 'f.txt'), 'one\n');
    await p.stage(['f.txt']);
    expect(await p.diff('f.txt', true)).toEqual({ kind: 'text', original: '', modified: 'one\n' });
    await p.commit('c', john);
    writeFileSync(join(root, 'f.txt'), 'two\n');
    expect(await p.diff('f.txt', false)).toEqual({
      kind: 'text',
      original: 'one\n',
      modified: 'two\n',
    });
    expect(await p.diff('f.txt', true)).toEqual({
      kind: 'text',
      original: 'one\n',
      modified: 'one\n',
    });
    writeFileSync(join(root, 'bin'), Buffer.from([0, 1, 2]));
    expect(await p.diff('bin', false)).toEqual({ kind: 'binary' });
    await expect(p.diff('../escape', false)).rejects.toThrow();
  });

  it('unstage works before and after the first commit; discard restores or deletes', async () => {
    const p = gitPanel(root);
    writeFileSync(join(root, 'x.txt'), 'x');
    await p.stage(['x.txt']);
    await p.unstage(['x.txt']); // no HEAD yet
    expect((await p.status()).files[0]).toMatchObject({ kind: 'untracked' });
    await p.stage(['x.txt']);
    await p.commit('c', john);
    writeFileSync(join(root, 'x.txt'), 'changed');
    await p.stage(['x.txt']);
    await p.unstage(['x.txt']);
    expect((await p.status()).files[0]).toMatchObject({ index: '.', worktree: 'M' });
    await p.discard('x.txt');
    expect((await p.status()).files).toEqual([]);
    writeFileSync(join(root, 'junk.txt'), 'j');
    await p.discard('junk.txt');
    expect(existsSync(join(root, 'junk.txt'))).toBe(false);
  });

  it('commits as the human (author AND committer); refuses an empty commit', async () => {
    const p = gitPanel(root);
    await expect(p.commit('nothing', john)).rejects.toThrow('Nothing is staged');
    writeFileSync(join(root, 'a'), 'a');
    await p.stage(['a']);
    const sha = await p.commit('Add a\n\nbody', john);
    expect(git(root, 'log', '-1', '--format=%H|%an|%ae|%cn|%ce|%s')).toBe(
      `${sha}|John|john@example.com|John|john@example.com|Add a\n`,
    );
    const log = await p.log(10);
    expect(log[0]).toMatchObject({ sha, authorName: 'John', subject: 'Add a' });
    expect(await p.commitFiles(sha)).toEqual([{ status: 'A', path: 'a' }]);
    expect(await p.commitDiff(sha, 'a')).toEqual({ kind: 'text', original: '', modified: 'a' });
  });

  it('branches: create, switch, refuse bad names, and track remote-only branches', async () => {
    const p = gitPanel(root);
    writeFileSync(join(root, 'a'), 'a');
    await p.stage(['a']);
    await p.commit('c', john);
    await p.createBranch('feature/x');
    for (const bad of ['-rf', 'a..b', 'with space', 'x~1'])
      await expect(p.createBranch(bad)).rejects.toThrow(/valid branch/);
    await p.checkout('feature/x');
    expect((await p.status()).branch).toBe('feature/x');
    git(root, 'update-ref', 'refs/remotes/origin/remote-only', 'HEAD');
    const b = await p.branches();
    expect(b.current).toBe('feature/x');
    expect(b.branches.map((x) => [x.name, x.remoteOnly])).toEqual([
      ['feature/x', false],
      ['main', false],
      ['remote-only', true],
    ]);
    await p.checkout('remote-only');
    expect((await p.status()).branch).toBe('remote-only');
  });
});

describe('network ops (local bare remote over file://, test-only)', () => {
  it('push, ahead/behind, pull fast-forward, and refuses a diverged pull', async () => {
    const bare = join(root, '..', 'remote.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    const url = `file://${bare}`;
    const p = gitPanel(root, { protocols: 'https:file' });
    writeFileSync(join(root, 'a'), '1');
    await p.stage(['a']);
    await p.commit('one', john);
    expect(await p.push(url, creds)).toBe('Pushed main.');
    expect(git(bare, 'log', '-1', '--format=%s', 'main')).toBe('one\n');
    expect(await p.status()).toMatchObject({ remoteBranch: 'origin/main', ahead: 0, behind: 0 });

    // Someone else pushes.
    const other = join(root, '..', 'other');
    execFileSync('git', ['clone', '-q', bare, other]);
    writeFileSync(join(other, 'b'), '2');
    git(other, 'add', 'b');
    git(other, 'commit', '-qm', 'two');
    git(other, 'push', '-q', 'origin', 'main');
    await p.fetch(url, creds);
    expect(await p.status()).toMatchObject({ ahead: 0, behind: 1 });
    expect(await p.pull(url, creds)).toBe('Pulled origin/main.');
    expect(existsSync(join(root, 'b'))).toBe(true);

    // Diverge: local and remote both have new commits.
    writeFileSync(join(root, 'c'), 'local');
    await p.stage(['c']);
    await p.commit('local', john);
    writeFileSync(join(other, 'd'), 'remote');
    git(other, 'add', 'd');
    git(other, 'commit', '-qm', 'remote');
    git(other, 'push', '-q', 'origin', 'main');
    await expect(p.push(url, creds)).rejects.toThrow('Remote has new commits: Pull first.');
    await expect(p.pull(url, creds)).rejects.toThrow(
      'Ask your AI to merge origin/main (already fetched), then Push',
    );
  });

  it('adopt brings a remote into a blank repo, keeps untracked files, and leaves a repo with commits alone', async () => {
    const bare = join(root, '..', 'adopt.git');
    execFileSync('git', ['init', '--bare', '-b', 'trunk', bare]);
    const url = `file://${bare}`;
    const p = gitPanel(root, { protocols: 'https:file' });
    expect(await p.blank()).toBe(true);
    expect(await p.adopt(url, null)).toEqual({ branch: null }); // empty remote

    const seed = join(root, '..', 'seed');
    execFileSync('git', ['clone', '-q', bare, seed]);
    writeFileSync(join(seed, 'README.md'), 'hello');
    git(seed, 'add', 'README.md');
    git(seed, 'commit', '-qm', 'first');
    git(seed, 'push', '-q', 'origin', 'trunk');
    writeFileSync(join(root, 'notes.txt'), 'mine'); // written before the remote was saved

    expect(await p.adopt(url, null)).toEqual({ branch: 'trunk' }); // the remote's default branch
    expect(await p.blank()).toBe(false);
    expect((await p.status()).branch).toBe('trunk');
    expect(existsSync(join(root, 'README.md'))).toBe(true);
    expect(existsSync(join(root, 'notes.txt'))).toBe(true);
    expect(await p.adopt(url, null)).toBeNull();
  });

  it('adopt refuses to overwrite an untracked file the remote also has', async () => {
    const bare = join(root, '..', 'clash.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    const seed = join(root, '..', 'seed2');
    execFileSync('git', ['clone', '-q', bare, seed]);
    writeFileSync(join(seed, 'README.md'), 'theirs');
    git(seed, 'add', 'README.md');
    git(seed, 'commit', '-qm', 'first');
    git(seed, 'push', '-q', 'origin', 'main');
    writeFileSync(join(root, 'README.md'), 'mine');
    const p = gitPanel(root, { protocols: 'https:file' });
    await expect(p.adopt(`file://${bare}`, null)).rejects.toThrow(/untracked|overwritten/i);
    expect(await p.blank()).toBe(true);
  });

  it('pushBranch pushes a branch that is not checked out (worktrees), and only real branches', async () => {
    const bare = join(root, '..', 'remote3.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    const url = `file://${bare}`;
    const p = gitPanel(root, { protocols: 'https:file' });
    writeFileSync(join(root, 'a'), '1');
    await p.stage(['a']);
    await p.commit('one', john);
    git(root, 'branch', 'sid/feature');
    expect((await p.status()).branch).toBe('main');
    expect(await p.pushBranch(url, creds, 'sid/feature')).toBe('Pushed sid/feature.');
    expect(git(bare, 'log', '-1', '--format=%s', 'sid/feature')).toBe('one\n');
    expect(git(bare, 'branch', '--list', 'main')).toBe(''); // main itself wasn't pushed
    await expect(p.pushBranch(url, creds, 'nope')).rejects.toThrow('No local branch "nope".');
  });

  it('the app itself only speaks https', async () => {
    const bare = join(root, '..', 'remote2.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    const p = gitPanel(root); // no test seam
    writeFileSync(join(root, 'a'), '1');
    await p.stage(['a']);
    await p.commit('one', john);
    await expect(p.push(`file://${bare}`, creds)).rejects.toThrow();
  });
});

describe('git routes', () => {
  let app: FastifyInstance;
  let table: Table;
  const j = as(JOHN);
  beforeEach(async () => {
    app = await makeApp();
    table = (await app.inject(j('POST', '/api/tables', { name: 'Git' }))).json<Table>();
  });
  afterEach(async () => app.close());

  it('stage + commit over HTTP, as the clicking user, and broadcasts git.changed', async () => {
    const seen: string[] = [];
    const orig = app.services.hub.broadcast.bind(app.services.hub);
    app.services.hub.broadcast = (e, o) => {
      seen.push(e.type);
      orig(e, o);
    };
    writeFileSync(join(table.repoPath, 'hello.txt'), 'hi');
    expect(
      (await app.inject(j('POST', `/api/tables/${table.id}/git/stage`, { paths: ['hello.txt'] })))
        .statusCode,
    ).toBe(200);
    const c = await app.inject(
      j('POST', `/api/tables/${table.id}/git/commit`, { message: 'hello' }),
    );
    expect(c.statusCode).toBe(200);
    expect(git(table.repoPath, 'log', '-1', '--format=%an <%ae>')).toBe(
      'John <john@example.com>\n',
    );
    expect(seen.filter((t) => t === 'git.changed').length).toBe(2);
    const st = (await app.inject(j('GET', `/api/tables/${table.id}/git/status`))).json<unknown>();
    expect(st).toMatchObject({ branch: 'main', files: [] });
  });

  it('refuses traversal in stage paths', async () => {
    const res = await app.inject(
      j('POST', `/api/tables/${table.id}/git/stage`, { paths: ['../../etc/passwd'] }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('network ops need a GitHub remote and a GitHub connection', async () => {
    let res = await app.inject(j('POST', `/api/tables/${table.id}/git/push`));
    expect(res.json<{ error: string }>().error).toContain('no GitHub remote');
    // ADR 0048: saving a remote on a blank table clones it (stubbed here: no network in tests).
    const adopted: string[] = [];
    app.services.repos.adoptRemote = (id) => {
      adopted.push(id);
      return Promise.resolve();
    };
    await app.inject({
      ...j('PATCH', `/api/tables/${table.id}`, { remoteUrl: 'https://github.com/acme/app' }),
    });
    expect(adopted).toEqual([table.id]);
    expect(app.services.tables.get(table.id)!.remote_url).toBe('https://github.com/acme/app.git');
    res = await app.inject(j('POST', `/api/tables/${table.id}/git/push`));
    expect(res.json<{ error: string }>().error).toContain('Connect GitHub first');
    expect(
      (
        await app.inject(
          j('PATCH', `/api/tables/${table.id}`, { remoteUrl: 'https://evil.example/x' }),
        )
      ).statusCode,
    ).toBe(400);
  });

  it('refuses with the offending keys when an AI planted dangerous config', async () => {
    git(table.repoPath, 'config', 'core.fsmonitor', 'touch /tmp/pwned');
    forgetRepoGuard();
    const res = await app.inject(j('GET', `/api/tables/${table.id}/git/status`));
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: string }>().error).toContain('core.fsmonitor');
    expect(res.json<{ error: string }>().error).toContain('git config --unset-all core.fsmonitor');
  });

  it('refuses when .git was swapped for a symlink', async () => {
    const elsewhere = join(table.repoPath, '..', 'elsewhere');
    renameSync(join(table.repoPath, '.git'), elsewhere);
    execFileSync('ln', ['-s', elsewhere, join(table.repoPath, '.git')]);
    forgetRepoGuard();
    expect((await app.inject(j('GET', `/api/tables/${table.id}/git/status`))).statusCode).toBe(409);
  });
});
