import { describe, expect, it } from 'vitest';
import { helperTarget, helperUpdateAvailable, parseChecksums } from '../src/helper-build';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const sums = parseChecksums(`${A}  junto-linux-x64\n${B}  junto-darwin-arm64\nnot a line\n`);

describe('helper builds', () => {
  it('parses sha256sum output', () => {
    expect([...sums]).toEqual([
      ['junto-linux-x64', A],
      ['junto-darwin-arm64', B],
    ]);
    expect(parseChecksums(`${A} *junto-linux-x64`).get('junto-linux-x64')).toBe(A); // binary mode
  });

  it('maps platform and arch to a target', () => {
    expect(helperTarget('linux', 'x64')).toBe('linux-x64');
    expect(helperTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(helperTarget('win32', 'x64')).toBeNull();
    expect(helperTarget('linux', 'ia32')).toBeNull();
  });

  const base = { version: '0.1.0', serverVersion: '0.1.0', checksums: sums };
  it('a rebuilt server (same version, different binary) needs an update', () => {
    expect(helperUpdateAvailable({ ...base, build: { target: 'linux-x64', sha256: B } })).toBe(
      true,
    );
    expect(helperUpdateAvailable({ ...base, build: { target: 'linux-x64', sha256: A } })).toBe(
      false,
    );
  });

  it('falls back to versions when the binary is unknown on either side', () => {
    // run from source (no build), the server's checksums missing, or no binary for that target
    expect(helperUpdateAvailable({ ...base, build: null })).toBe(false);
    expect(helperUpdateAvailable({ ...base, build: null, version: '0.0.9' })).toBe(true);
    expect(
      helperUpdateAvailable({
        ...base,
        checksums: null,
        build: { target: 'linux-x64', sha256: B },
      }),
    ).toBe(false);
    expect(helperUpdateAvailable({ ...base, build: { target: 'darwin-x64', sha256: B } })).toBe(
      false,
    );
    expect(helperUpdateAvailable({ ...base, build: null, version: null })).toBe(false);
  });
});

describe('helper.hello compatibility', () => {
  it("accepts an older helper's hello without a build", async () => {
    const { HelperToServer } = await import('../src/ws/events');
    const payload = {
      version: '0.1.0',
      sshAlias: 'junto-x-ws',
      claudeOk: true,
      claudeVersion: null,
      sshOk: true,
    };
    expect(HelperToServer.safeParse({ type: 'helper.hello', payload, ts: 1 }).success).toBe(true);
  });
});
