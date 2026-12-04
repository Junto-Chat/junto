import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selfBuild } from '../src/os/self-build';

describe('selfBuild', () => {
  it('hashes a junto binary like sha256sum does', async () => {
    const bin = join(mkdtempSync(join(tmpdir(), 'junto-bin-')), 'junto');
    writeFileSync(bin, 'pretend binary');
    expect(await selfBuild(bin, 'linux', 'x64')).toEqual({
      target: 'linux-x64',
      sha256: createHash('sha256').update('pretend binary').digest('hex'),
    });
  });

  it('is null when running from source or on an unsupported platform', async () => {
    expect(await selfBuild('/usr/bin/node', 'linux', 'x64')).toBeNull();
    expect(await selfBuild('/home/x/.local/bin/junto', 'win32', 'x64')).toBeNull();
    expect(await selfBuild('/nonexistent/junto', 'linux', 'x64')).toBeNull();
  });
});
