import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, loadOrCreateKey } from '../src/secrets/crypto';
import { scrubSecrets } from '../src/secrets/scrub';

describe('token encryption', () => {
  it('round-trips, and the key file is created once with mode 0600', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'junto-key-')), 'secrets', 'token.key');
    const key = await loadOrCreateKey(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await loadOrCreateKey(file)).equals(key)).toBe(true);
    const blob = encrypt(key, 'gho_abc');
    expect(blob.toString('utf8')).not.toContain('gho_abc');
    expect(decrypt(key, blob)).toBe('gho_abc');
    expect(encrypt(key, 'x').equals(encrypt(key, 'x'))).toBe(false); // fresh IV each time
  });

  it('throws on a flipped byte, the wrong key, or a bad version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'junto-key-'));
    const key = await loadOrCreateKey(join(dir, 'a.key'));
    const other = await loadOrCreateKey(join(dir, 'b.key'));
    const blob = encrypt(key, 'secret');
    const flipped = Buffer.from(blob);
    flipped[flipped.length - 1]! ^= 1;
    expect(() => decrypt(key, flipped)).toThrow();
    expect(() => decrypt(other, blob)).toThrow();
    const badVersion = Buffer.from(blob);
    badVersion[0] = 9;
    expect(() => decrypt(key, badVersion)).toThrow();
  });

  it('refuses a key file of the wrong size', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'junto-key-')), 'bad.key');
    writeFileSync(file, 'short');
    await expect(loadOrCreateKey(file)).rejects.toThrow('bad key file');
  });
});

describe('scrubSecrets', () => {
  it('redacts GitHub tokens and URL credentials', () => {
    const t = 'gho_' + 'a'.repeat(36);
    const pat = 'github_pat_' + 'B'.repeat(30);
    expect(
      scrubSecrets(`fatal: ${t} and ${pat} and https://x-access-token:${t}@github.com/a/b`),
    ).toBe('fatal: [redacted] and [redacted] and https://[redacted]@github.com/a/b');
    expect(scrubSecrets('nothing secret here')).toBe('nothing secret here');
  });
});
