// Path-traversal and symlink guard (CLAUDE.md: must be tested; PLAN step 3.1).
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
  existsSync,
  lstatSync,
  readlinkSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createFileSafe,
  deleteSafe,
  listDirSafe,
  mkdirSafe,
  readFileSafe,
  renameSafe,
  writeFileSafe,
} from '../src/fs/safe-fs';
import { assertTableRoot, assertRuntimeDir, PathError, resolveInside } from '../src/fs/safe-path';
import { readTailSafe, readUntrusted } from '../src/fs/untrusted';

let ws: string; // fake /workspace
let root: string; // /workspace/table
let secret: string; // a file outside the workspace, like /data/secrets/token.key

beforeEach(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'junto-fs-')));
  ws = join(base, 'workspace');
  root = join(ws, 'table');
  mkdirSync(root, { recursive: true });
  mkdirSync(join(base, 'data'));
  secret = join(base, 'data', 'token.key');
  writeFileSync(secret, 'ghp_SECRET');
  writeFileSync(join(root, 'a.txt'), 'hello');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'x.ts'), 'export {}');
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'config'), '[core]');
});

const refused = async (p: Promise<unknown>, status?: number) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PathError);
  if (status) expect((err as PathError).statusCode).toBe(status);
};

describe('assertTableRoot', () => {
  it('accepts a real directory', async () => {
    expect(await assertTableRoot(ws, 'table')).toBe(root);
  });
  it('refuses a table folder that is a symlink (e.g. to /data)', async () => {
    symlinkSync(join(secret, '..'), join(ws, 'evil'));
    await refused(assertTableRoot(ws, 'evil'), 409);
  });
  it('refuses bad slugs and missing folders', async () => {
    await refused(assertTableRoot(ws, '../data'));
    await refused(assertTableRoot(ws, '.junto-runtime'));
    await refused(assertTableRoot(ws, 'missing'), 404);
  });
  it('guards the runtime folder the same way', async () => {
    symlinkSync(join(secret, '..'), join(ws, '.junto-runtime'));
    await refused(assertRuntimeDir(ws));
  });
});

describe('resolveInside', () => {
  it.each(['../x', 'a/../../x', 'src/../../table2/x'])('refuses %s', async (p) => {
    await refused(resolveInside(root, p));
  });
  it('refuses absolute paths and NUL bytes', async () => {
    await refused(resolveInside(root, '/etc/passwd'));
    await refused(resolveInside(root, 'x\0y'));
  });
  it('allows normal and not-yet-existing paths', async () => {
    expect(await resolveInside(root, 'src/x.ts')).toBe(join(root, 'src/x.ts'));
    expect(await resolveInside(root, 'new/dir/file.ts')).toBe(join(root, 'new/dir/file.ts'));
    expect(await resolveInside(root, '')).toBe(root);
  });
});

describe('reads', () => {
  it('reads text, flags binary and too-large files', async () => {
    expect(await readFileSafe(root, 'a.txt')).toMatchObject({ kind: 'text', content: 'hello' });
    writeFileSync(join(root, 'bin'), Buffer.from([1, 0, 2]));
    expect(await readFileSafe(root, 'bin')).toMatchObject({ kind: 'binary' });
    writeFileSync(join(root, 'big'), 'x'.repeat(2000));
    expect(await readFileSafe(root, 'big', 1000)).toEqual({ kind: 'tooLarge', size: 2000 });
  });
  it('refuses a symlinked file pointing outside', async () => {
    symlinkSync(secret, join(root, 'link'));
    await refused(readFileSafe(root, 'link'));
  });
  it('refuses reading through a symlinked folder pointing at /', async () => {
    symlinkSync('/', join(root, 'rootlink'));
    await refused(readFileSafe(root, 'rootlink/etc/passwd'));
  });
  it('allows a symlinked file pointing inside the table', async () => {
    symlinkSync(join(root, 'a.txt'), join(root, 'inside-link'));
    expect(await readFileSafe(root, 'inside-link')).toMatchObject({
      kind: 'text',
      content: 'hello',
    });
  });
  it('allows a symlinked folder pointing inside the table', async () => {
    symlinkSync(join(root, 'src'), join(root, 'srclink'));
    expect(await readFileSafe(root, 'srclink/x.ts')).toMatchObject({
      kind: 'text',
      content: 'export {}',
    });
  });
  it('does not hang on a FIFO', async () => {
    execFileSync('mkfifo', [join(root, 'pipe')]);
    await refused(readFileSafe(root, 'pipe'));
  });
  it('refuses .git', async () => {
    await refused(readFileSafe(root, '.git/config'), 403);
  });
});

describe('writes', () => {
  it('writes atomically and keeps the mode', async () => {
    execFileSync('chmod', ['755', join(root, 'a.txt')]);
    await writeFileSafe(root, 'a.txt', 'new');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
    expect(lstatSync(join(root, 'a.txt')).mode & 0o777).toBe(0o755);
  });
  it('replaces a symlink instead of writing through it', async () => {
    symlinkSync(secret, join(root, 'link'));
    // The link itself points outside, so resolveInside refuses before anything is written.
    await refused(writeFileSafe(root, 'link', 'pwned'));
    expect(readFileSync(secret, 'utf8')).toBe('ghp_SECRET');
  });
  it('refuses writing through a symlinked parent folder pointing outside', async () => {
    symlinkSync(join(secret, '..'), join(root, 'datalink'));
    await refused(writeFileSafe(root, 'datalink/token.key', 'pwned'));
    await refused(writeFileSafe(root, 'datalink/new.txt', 'pwned'));
    expect(readFileSync(secret, 'utf8')).toBe('ghp_SECRET');
  });
  it('refuses .git/config and the table folder itself', async () => {
    await refused(writeFileSafe(root, '.git/config', 'x'), 403);
    await refused(writeFileSafe(root, 'sub/.GIT/hooks/pre-commit', 'x'), 403);
    await refused(writeFileSafe(root, '', 'x'));
  });
  it('refuses a missing parent folder', async () => {
    await refused(writeFileSafe(root, 'nope/x.txt', 'x'), 404);
  });
  it('create fails if anything exists, even a dangling symlink', async () => {
    await createFileSafe(root, 'new.txt');
    expect(existsSync(join(root, 'new.txt'))).toBe(true);
    await refused(createFileSafe(root, 'new.txt'), 409);
    symlinkSync(join(root, 'nothing'), join(root, 'dangling'));
    await refused(createFileSafe(root, 'dangling'));
  });
});

describe('rename, delete, mkdir', () => {
  it('renames without overwriting', async () => {
    await renameSafe(root, 'a.txt', 'src/b.txt');
    expect(readFileSync(join(root, 'src/b.txt'), 'utf8')).toBe('hello');
    await refused(renameSafe(root, 'src/b.txt', 'src/x.ts'), 409);
    await refused(renameSafe(root, 'src/b.txt', '../outside.txt'));
    await refused(renameSafe(root, 'src/x.ts', '.git/x'), 403);
  });
  it('renaming a symlink moves the link, not the target', async () => {
    symlinkSync(secret, join(root, 'link'));
    await renameSafe(root, 'link', 'link2');
    expect(readlinkSync(join(root, 'link2'))).toBe(secret);
    expect(readFileSync(secret, 'utf8')).toBe('ghp_SECRET');
  });
  it('deleting a symlink keeps its target, even recursively', async () => {
    symlinkSync(secret, join(root, 'link'));
    symlinkSync(join(secret, '..'), join(root, 'src', 'dirlink'));
    await deleteSafe(root, 'link');
    await deleteSafe(root, 'src');
    expect(readFileSync(secret, 'utf8')).toBe('ghp_SECRET');
    expect(existsSync(join(root, 'src'))).toBe(false);
  });
  it('refuses deleting the table, .git or outside paths', async () => {
    await refused(deleteSafe(root, ''));
    await refused(deleteSafe(root, '.git'), 403);
    await refused(deleteSafe(root, '../table'));
  });
  it('mkdir is not recursive', async () => {
    await mkdirSafe(root, 'newdir');
    await refused(mkdirSafe(root, 'a/b/c'), 404);
    await refused(mkdirSafe(root, 'newdir'), 409);
  });
});

describe('listDirSafe', () => {
  it('lists one level, folders first, hides .git, reports symlinks without following', async () => {
    symlinkSync(join(secret, '..'), join(root, 'datalink'));
    const { entries } = await listDirSafe(root, '');
    expect(entries.map((e) => [e.name, e.type])).toEqual([
      ['src', 'dir'],
      ['a.txt', 'file'],
      ['datalink', 'symlink'],
    ]);
  });
  it('refuses listing through a symlink pointing outside', async () => {
    symlinkSync(join(secret, '..'), join(root, 'datalink'));
    await refused(listDirSafe(root, 'datalink'));
  });
});

describe('untrusted reads', () => {
  it('returns null for symlinks out, and caps size', async () => {
    symlinkSync(secret, join(root, 'output.log'));
    expect(await readUntrusted(root, 'output.log', 1000)).toBeNull();
    expect(await readTailSafe(root, 'output.log', 1000)).toBeNull();
    writeFileSync(join(root, 'big.log'), 'a'.repeat(100) + 'END');
    expect(await readUntrusted(root, 'big.log', 10)).toBeNull();
    expect(await readTailSafe(root, 'big.log', 3)).toEqual({ text: 'END', truncated: true });
    expect(await readUntrusted(root, 'missing', 10)).toBeNull();
  });
});
