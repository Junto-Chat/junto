import { describe, expect, it } from 'vitest';
import { removeBlock, sshBlock, upsertBlock } from '../src/ssh/config-block';

const block = sshBlock('junto-john-ws', 'junto-john-ws.tail1234.ts.net');

describe('managed ssh config block', () => {
  it('creates it in an empty file', () => {
    expect(upsertBlock('', block)).toBe(block + '\n');
  });
  it('appends after existing config, keeping it byte-for-byte', () => {
    const existing = 'Host github.com\n  User git\n';
    const out = upsertBlock(existing, block);
    expect(out.startsWith(existing)).toBe(true);
    expect(out).toBe(existing + '\n' + block + '\n');
    expect(removeBlock(out)).toBe(existing);
  });
  it('handles a file without a trailing newline', () => {
    const out = upsertBlock('Host x', block);
    expect(out).toBe('Host x\n\n' + block + '\n');
  });
  it('replaces an old block in place', () => {
    const old = 'A\n' + sshBlock('junto-old-ws', 'old.ts.net') + '\nB\n';
    const out = upsertBlock(old, block);
    expect(out).toBe('A\n' + block + '\nB\n');
    expect(upsertBlock(out, block)).toBe(out); // idempotent
  });
  it('keeps CRLF line endings', () => {
    const out = upsertBlock('Host x\r\n  User y\r\n', block);
    expect(out).toContain('# >>> junto-helper managed >>>\r\nHost junto-john-ws\r\n');
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
  });
  it('points at the workspace node with connection sharing', () => {
    expect(block).toContain('HostName junto-john-ws.tail1234.ts.net');
    expect(block).toContain('User dev');
    expect(block).toContain('ControlPath ~/.junto/ssh/%C');
  });
});
