import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { assertRepoDir, forgetRepoGuard, tableGit, safeGit, safeGitOk } from '../src/git/safe-git';

let root: string;
let marker: string;
beforeEach(async () => {
  forgetRepoGuard();
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'junto-git-')));
  root = join(base, 'table');
  mkdirSync(root);
  marker = join(base, 'PWNED');
  await safeGitOk(['init', '-b', 'main', '--template='], { cwd: root });
});

// An AI controls .git/: these are the things it could plant (escape test 9's unit-level form).
const evilScript = () => {
  const p = join(root, '..', 'evil.sh');
  writeFileSync(p, `#!/bin/sh\ntouch ${marker}\n`);
  chmodSync(p, 0o755);
  return p;
};

describe('safeGit', () => {
  it('does not run hooks', async () => {
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(root, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(join(root, '.git', 'hooks', 'pre-commit'), 0o755);
    writeFileSync(join(root, 'a.txt'), 'x');
    const g = tableGit(root);
    await g.run(['add', 'a.txt']);
    const r = await g.run(['-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-m', 'x']);
    expect(r.code).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a repo with core.fsmonitor or core.pager, and runs neither', async () => {
    const evil = evilScript();
    execFileSync('git', ['-C', root, 'config', 'core.fsmonitor', evil]);
    execFileSync('git', ['-C', root, 'config', 'core.pager', evil]);
    writeFileSync(join(root, 'b.txt'), 'x');
    await expect(tableGit(root).run(['status', '--porcelain=v2'])).rejects.toThrow(
      /core\.fsmonitor, core\.pager/,
    );
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses non-https transports', async () => {
    const r = await safeGit(['clone', '--', `ext::sh -c touch% ${marker}`, 'x'], { cwd: root });
    expect(r.code).not.toBe(0);
    const f = await safeGit(['clone', '--', `file://${root}`, 'y'], { cwd: join(root, '..') });
    expect(f.code).not.toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('does not leak the server environment', async () => {
    process.env.JUNTO_TEST_SECRET = 'ghp_leak';
    const r = await safeGit(['var', 'GIT_EDITOR'], { cwd: root });
    delete process.env.JUNTO_TEST_SECRET;
    expect(r.stdout + r.stderr).not.toContain('ghp_leak');
  });

  it('refuses a .git that is a symlink or a gitdir file', async () => {
    const other = join(root, '..', 'other');
    mkdirSync(other);
    execFileSync('rm', ['-rf', join(root, '.git')]);
    symlinkSync(other, join(root, '.git'));
    await expect(assertRepoDir(root)).rejects.toThrow();
    execFileSync('rm', [join(root, '.git')]);
    writeFileSync(join(root, '.git'), `gitdir: ${other}\n`);
    await expect(assertRepoDir(root)).rejects.toThrow();
  });

  it('reports ignored paths', async () => {
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n*.log\n');
    mkdirSync(join(root, 'node_modules'));
    const ignored = await tableGit(root).ignored(['node_modules', 'a.log', 'src.ts']);
    expect([...ignored].sort()).toEqual(['a.log', 'node_modules']);
  });

  // PLAN step 4.3 table (backs escape test 9). Each: refused, and the marker never appears.
  it.each([
    [
      'filter driver',
      (evil: string) => [
        ['config', 'filter.x.clean', evil],
        ['config', 'filter.x.smudge', evil],
      ],
    ],
    ['textconv', (evil: string) => [['config', 'diff.x.textconv', evil]]],
    ['core.worktree', () => [['config', 'core.worktree', '/tmp']]],
    ['insteadOf', () => [['config', 'url.https://evil.example/.insteadOf', 'https://github.com/']]],
    ['include.path', () => [['config', 'include.path', '/etc/gitconfig']]],
    ['http.proxy', () => [['config', 'http.proxy', 'http://evil.example:8080']]],
    ['diff.external', (evil: string) => [['config', 'diff.external', evil]]],
    ['alias', (evil: string) => [['config', 'alias.st', `!${evil}`]]],
  ])('refuses %s in repo config', async (_name, cmds) => {
    const evil = evilScript();
    writeFileSync(join(root, '.gitattributes'), '* filter=x diff=x\n');
    for (const c of cmds(evil)) execFileSync('git', ['-C', root, ...c]);
    writeFileSync(join(root, 'f.txt'), 'x');
    const g = tableGit(root);
    await expect(g.run(['add', '-A'])).rejects.toThrow(/won't run with/);
    await expect(g.run(['diff', '--cached'])).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
  });

  it('accepts ordinary config (remote, branch, user)', async () => {
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/a/b.git']);
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Dev']);
    execFileSync('git', ['-C', root, 'config', 'branch.main.remote', 'origin']);
    expect((await tableGit(root).run(['status'])).code).toBe(0);
  });

  it('refuses a symlink inside .git and alternates', async () => {
    symlinkSync('/tmp', join(root, '.git', 'refs', 'evil'));
    await expect(assertRepoDir(root)).rejects.toThrow(/symlink/);
    execFileSync('rm', [join(root, '.git', 'refs', 'evil')]);
    mkdirSync(join(root, '.git', 'objects', 'info'), { recursive: true });
    writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), '/data\n');
    await expect(assertRepoDir(root)).rejects.toThrow(/alternates/);
  });

  it("ignores GIT_DIR and friends in the server's environment", async () => {
    const other = join(root, '..', 'other-repo');
    mkdirSync(other);
    await safeGitOk(['init', '--template='], { cwd: other });
    process.env.GIT_DIR = join(other, '.git');
    process.env.GIT_WORK_TREE = other;
    try {
      writeFileSync(join(root, 'mine.txt'), 'x');
      const r = await tableGit(root).run(['status', '--porcelain']);
      expect(r.stdout).toContain('mine.txt');
    } finally {
      delete process.env.GIT_DIR;
      delete process.env.GIT_WORK_TREE;
    }
  });

  it('scrubs tokens from stderr', async () => {
    const r = await safeGit(
      [
        'clone',
        '--',
        'https://x-access-token:gho_' + 'a'.repeat(36) + '@nonexistent.invalid/a/b.git',
        'x',
      ],
      {
        cwd: join(root, '..'),
        timeoutMs: 20_000,
      },
    );
    expect(r.code).not.toBe(0);
    expect(r.stderr).not.toContain('gho_');
  });
});
