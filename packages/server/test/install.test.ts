import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JOHN, makeApp } from './helpers';

// The installer downloads from this same process: run it async, or the server can't answer.
const run = promisify(execFile);
const repoInstall = join(import.meta.dirname, '..', '..', '..', 'install.sh');
let app: FastifyInstance;
let downloads: string;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const binName = `junto-${os}-${arch}`;

beforeEach(async () => {
  downloads = mkdtempSync(join(tmpdir(), 'junto-dl-'));
  // A fake "binary" so the installer can be exercised end to end.
  const fake = '#!/bin/sh\necho "fake junto $*"\n';
  writeFileSync(join(downloads, binName), fake);
  writeFileSync(
    join(downloads, 'checksums.txt'),
    `${createHash('sha256').update(fake).digest('hex')}  ${binName}\n`,
  );
  app = await makeApp({}, undefined, { installScriptPath: repoInstall, downloadsDir: downloads });
});
afterEach(async () => app.close());

describe('public install routes', () => {
  it('serve without identity; everything else still needs it', async () => {
    const sh = await app.inject({
      method: 'GET',
      url: '/install.sh',
      headers: { host: 'junto-john.tail1234.ts.net' },
    });
    expect(sh.statusCode).toBe(200);
    expect(sh.body).toContain('SERVER="https://junto-john.tail1234.ts.net"');
    expect(sh.body).not.toContain('__JUNTO_SERVER__');
    expect((await app.inject({ method: 'GET', url: `/download/${binName}` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/download/checksums.txt' })).body).toContain(
      binName,
    );
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(401);
  });

  it('only serves the exact binary names', async () => {
    for (const url of [
      '/download/../package.json',
      '/download/%2e%2e%2fpackage.json',
      '/download/junto-windows-x64',
      '/download/',
      '/download/.env',
    ]) {
      const res = await app.inject({ method: 'GET', url, headers: JOHN });
      expect(res.statusCode, url).not.toBe(200);
    }
  });

  it('install.sh installs to ~/.local/bin after verifying the checksum (no sudo, no run)', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const home = mkdtempSync(join(tmpdir(), 'junto-home-'));
    const script = join(home, 'install.sh');
    writeFileSync(script, await (await fetch(`http://127.0.0.1:${port}/install.sh`)).text());
    const { stdout: out } = await run('sh', [script, '--no-run'], {
      env: { HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/bash' },
    });
    expect(out).toContain('verifying checksum');
    expect(execFileSync(join(home, '.local', 'bin', 'junto'), ['x'], { encoding: 'utf8' })).toBe(
      'fake junto x\n',
    );
    // ~/.local/bin wasn't on PATH: the profile gets one line, once.
    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toContain('added by junto installer');
    await run('sh', [script, '--no-run'], {
      env: { HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/bash' },
    });
    expect(
      readFileSync(join(home, '.bashrc'), 'utf8').match(/added by junto installer/g),
    ).toHaveLength(1);
  });

  it('install.sh refuses a checksum mismatch and installs nothing', async () => {
    writeFileSync(join(downloads, 'checksums.txt'), `${'0'.repeat(64)}  ${binName}\n`);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const home = mkdtempSync(join(tmpdir(), 'junto-home-'));
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    const script = join(home, 'install.sh');
    writeFileSync(script, await (await fetch(`http://127.0.0.1:${port}/install.sh`)).text());
    let err = '';
    try {
      await run('sh', [script, '--no-run'], {
        env: { HOME: home, PATH: `${home}/.local/bin:/usr/bin:/bin` },
      });
    } catch (e) {
      err = String((e as { stderr: string }).stderr);
    }
    expect(err).toContain('checksum mismatch; nothing was installed');
    expect(existsSync(join(home, '.local', 'bin', 'junto'))).toBe(false);
  });

  it('a truncated install.sh runs nothing (main is on the last line)', () => {
    const text = readFileSync(repoInstall, 'utf8');
    expect(text.trimEnd().split('\n').at(-1)).toBe('main "$@"');
    const half = text.slice(0, text.lastIndexOf('main "$@"'));
    const out = execFileSync('sh', ['-c', half], { encoding: 'utf8' });
    expect(out).toBe('');
  });
});
