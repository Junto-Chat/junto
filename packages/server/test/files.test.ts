import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileResponse, FilesResponse, TreeResponse, type Table } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, JOHN, makeApp } from './helpers';

let app: FastifyInstance;
let table: Table;
let root: string;
const john = as(JOHN);
const req = async (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject(john(method, url, payload));
const put = (path: string, content: string) =>
  app.inject({ ...john('POST', `/api/tables/${table.id}/file`, { path, content }), method: 'PUT' });

beforeEach(async () => {
  app = await makeApp();
  table = (await req('POST', '/api/tables', { name: 'Files' })).json<Table>();
  root = table.repoPath;
});
afterEach(async () => app.close());

describe('table repos', () => {
  it('creates the folder with an empty git repo', () => {
    expect(existsSync(join(root, '.git', 'HEAD'))).toBe(true);
    expect(readFileSync(join(root, '.git', 'HEAD'), 'utf8')).toContain('refs/heads/main');
    expect(existsSync(join(root, '.git', 'hooks'))).toBe(false); // --template=: no sample hooks
  });

  it('skips a slug whose folder already exists (e.g. an AI planted a symlink)', async () => {
    symlinkSync('/tmp', join(app.services.config.workspaceDir, 'planted'));
    const r = (await req('POST', '/api/tables', { name: 'Planted' })).json<Table>();
    expect(r.slug).toBe('planted-2');
  });

  it('only accepts GitHub https clone URLs', async () => {
    for (const cloneUrl of [
      'https://gitlab.com/a/b',
      'git@github.com:a/b.git',
      'file:///etc',
      'https://github.com/a',
      'https://github.com/a/../b',
    ]) {
      expect(
        (await req('POST', '/api/tables', { name: 'x', repo: { cloneUrl } })).statusCode,
        cloneUrl,
      ).toBe(400);
    }
  });
});

describe('file API', () => {
  it('writes, reads and lists with ignored flags and .git hidden', async () => {
    expect((await put('a.txt', 'hello')).statusCode).toBe(200);
    expect((await put('debug.log', 'x')).statusCode).toBe(200);
    await put('.gitignore', '*.log\n');
    const file = FileResponse.parse(
      (await req('GET', `/api/tables/${table.id}/file?path=a.txt`)).json(),
    );
    expect(file).toMatchObject({ kind: 'text', content: 'hello' });
    const tree = TreeResponse.parse((await req('GET', `/api/tables/${table.id}/tree`)).json());
    expect(tree.entries.map((e) => [e.name, e.ignored])).toEqual([
      ['.gitignore', false],
      ['a.txt', false],
      ['debug.log', true],
    ]);
  });

  it('create, mkdir, rename, delete', async () => {
    const fs = (body: object) => req('POST', `/api/tables/${table.id}/fs`, body);
    expect((await fs({ op: 'mkdir', path: 'src' })).statusCode).toBe(200);
    expect((await fs({ op: 'create', path: 'src/a.ts' })).statusCode).toBe(200);
    expect((await fs({ op: 'create', path: 'src/a.ts' })).statusCode).toBe(409);
    expect((await fs({ op: 'rename', path: 'src/a.ts', to: 'src/b.ts' })).statusCode).toBe(200);
    expect(existsSync(join(root, 'src/b.ts'))).toBe(true);
    expect((await fs({ op: 'delete', path: 'src' })).statusCode).toBe(200);
    expect(existsSync(join(root, 'src'))).toBe(false);
    expect((await fs({ op: 'delete', path: '.git' })).statusCode).toBe(403);
    expect((await fs({ op: 'nope', path: 'x' })).statusCode).toBe(400);
  });

  it('refuses traversal and symlinks out through the API', async () => {
    const secret = join(app.services.config.workspaceDir, '..', 'secret');
    writeFileSync(secret, 'ghp_SECRET');
    symlinkSync(secret, join(root, 'link'));
    for (const path of ['../secret', 'link', '/etc/passwd']) {
      const res = await req('GET', `/api/tables/${table.id}/file?path=${encodeURIComponent(path)}`);
      expect(res.statusCode, path).toBeGreaterThanOrEqual(400);
      expect(res.body).not.toContain('ghp_SECRET');
    }
    expect((await put('link', 'x')).statusCode).toBe(400);
    expect(readFileSync(secret, 'utf8')).toBe('ghp_SECRET');
  });

  it('refuses a table whose folder was replaced by a symlink', async () => {
    const ws = app.services.config.workspaceDir;
    const elsewhere = join(ws, '..', 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'token.key'), 'ghp_SECRET');
    const { renameSync } = await import('node:fs');
    renameSync(root, join(ws, '..', 'moved'));
    symlinkSync(elsewhere, root);
    const res = await req('GET', `/api/tables/${table.id}/file?path=token.key`);
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain('ghp_SECRET');
    expect((await req('GET', `/api/tables/${table.id}/tree`)).statusCode).toBe(409);
  });

  it('caps writes at 2 MB and flags big files', async () => {
    expect((await put('big.txt', 'x'.repeat(2 * 1024 * 1024 + 1))).statusCode).toBe(413);
    writeFileSync(join(root, 'big.bin'), Buffer.alloc(1024 * 1024 + 1));
    const r = FileResponse.parse(
      (await req('GET', `/api/tables/${table.id}/file?path=big.bin`)).json(),
    );
    expect(r.kind).toBe('tooLarge');
  });

  it('quick-open lists files, respecting .gitignore and skipping .git', async () => {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'main.ts'), '');
    writeFileSync(join(root, '.gitignore'), 'dist/\n');
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist', 'out.js'), '');
    const { files } = FilesResponse.parse(
      (await req('GET', `/api/tables/${table.id}/files`)).json(),
    );
    expect(files.sort()).toEqual(['.gitignore', 'src/main.ts']);
  });
});

describe('watcher', () => {
  it('broadcasts fs.changed for workspace writes', async () => {
    const w = await makeApp({ watch: true });
    const r = (await w.inject(john('POST', '/api/tables', { name: 'Watched' }))).json<Table>();
    const seen = new Promise<string[]>((resolve) => {
      w.services.watchers.on('change', (c) => c.tableId === r.id && resolve(c.paths));
    });
    writeFileSync(join(r.repoPath, 'touched.txt'), 'x');
    mkdirSync(join(r.repoPath, 'node_modules'));
    writeFileSync(join(r.repoPath, 'node_modules', 'ignored.js'), 'x');
    const paths = await seen;
    expect(paths).toContain('touched.txt');
    expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
    await w.close();
  });
});
