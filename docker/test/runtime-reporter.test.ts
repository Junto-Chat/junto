import { describe, expect, it } from 'vitest';
import {
  mergePorts,
  parseServe,
  parseSs,
  startedInFrom,
  tailscaledPorts,
} from '../workspace/bin/runtime-reporter.mjs';

// Real `ss -ltnpH` output shapes (run as root, so processes are shown).
const SAMPLE = `
LISTEN 0      4096       0.0.0.0:8000       0.0.0.0:*    users:(("python3",pid=812,fd=3))
LISTEN 0      511      127.0.0.1:5173       0.0.0.0:*    users:(("node",pid=901,fd=21))
LISTEN 0      4096          [::]:8000          [::]:*    users:(("python3",pid=812,fd=4))
LISTEN 0      4096   100.64.0.7:22          0.0.0.0:*    users:(("tailscaled",pid=12,fd=9))
LISTEN 0      200      127.0.0.1:5432       0.0.0.0:*    users:(("postgres",pid=77,fd=7))
LISTEN 0      128   [::ffff:127.0.0.1]:6379 [::]:*
LISTEN 0      4096     127.0.0.11:35277      0.0.0.0:*
garbage line
LISTEN 0 0 nope:99999 0.0.0.0:*
`;

describe('parseSs', () => {
  it('lists one entry per port, sorted, without tailscaled or Docker DNS', () => {
    expect(parseSs(SAMPLE)).toEqual([
      { port: 5173, address: '127.0.0.1', process: 'node', pid: 901 },
      { port: 5432, address: '127.0.0.1', process: 'postgres', pid: 77 },
      { port: 6379, address: '[::ffff:127.0.0.1]', process: null, pid: null },
      { port: 8000, address: '0.0.0.0', process: 'python3', pid: 812 },
    ]);
  });

  it('handles empty output', () => {
    expect(parseSs('')).toEqual([]);
  });

  it('caps absurd process names instead of trusting them', () => {
    const long = 'x'.repeat(100);
    const out = parseSs(`LISTEN 0 1 0.0.0.0:9000 0.0.0.0:* users:(("${long}",pid=1,fd=1))`);
    expect(out).toEqual([{ port: 9000, address: '0.0.0.0', process: null, pid: null }]);
  });
});

describe('mergePorts (root sees sockets, dev sees its own processes)', () => {
  // Root without CAP_SYS_PTRACE: other users' processes are invisible.
  const ROOT = `
LISTEN 0 4096 0.0.0.0%lo:45891 0.0.0.0:* users:(("tailscaled",pid=10,fd=15))
LISTEN 0 244 127.0.0.1:5432 0.0.0.0:*
LISTEN 0 10 0.0.0.0:8000 0.0.0.0:*
`;
  const DEV = `
LISTEN 0 4096 0.0.0.0%lo:45891 0.0.0.0:*
LISTEN 0 244 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=28709,fd=7))
LISTEN 0 10 0.0.0.0:8000 0.0.0.0:* users:(("python",pid=12713,fd=3))
`;
  it('fills in processes from the dev view and still drops tailscaled', () => {
    expect(mergePorts(parseSs(ROOT), parseSs(DEV), tailscaledPorts(ROOT))).toEqual([
      { port: 5432, address: '127.0.0.1', process: 'postgres', pid: 28709 },
      { port: 8000, address: '0.0.0.0', process: 'python', pid: 12713 },
    ]);
  });
});

describe('parseServe (tailscale serve status --json)', () => {
  it('maps web handlers and TCP forwards to the local port they point at, with Funnel', () => {
    const status = {
      TCP: { '443': { HTTPS: true }, '5432': { TCPForward: '127.0.0.1:5432' } },
      Web: {
        'ws.tail.ts.net:443': {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:8000' }, '/docs': { Path: '/srv/docs' } },
        },
        'ws.tail.ts.net:8443': { Handlers: { '/': { Proxy: 'http://localhost:5173' } } },
      },
      AllowFunnel: { 'ws.tail.ts.net:8443': true },
    };
    expect(parseServe(status)).toEqual([
      {
        url: 'https://ws.tail.ts.net/',
        target: 'http://127.0.0.1:8000',
        targetPort: 8000,
        kind: 'https',
        funnel: false,
      },
      {
        url: 'https://ws.tail.ts.net/docs',
        target: 'file /srv/docs',
        targetPort: null,
        kind: 'https',
        funnel: false,
      },
      {
        url: 'https://ws.tail.ts.net:8443/',
        target: 'http://localhost:5173',
        targetPort: 5173,
        kind: 'https',
        funnel: true,
      },
      { url: 'tcp :5432', target: '127.0.0.1:5432', targetPort: 5432, kind: 'tcp', funnel: false },
    ]);
  });

  it('ignores junk', () => {
    expect(parseServe(null)).toEqual([]);
    expect(parseServe({ Web: { 'bad host!:443': { Handlers: { '/': { Proxy: 'x' } } } } })).toEqual(
      [],
    );
  });
});

describe('startedInFrom (which table started a daemon)', () => {
  it('prefers the setup runner tag, else the PWD it was started from', () => {
    expect(startedInFrom('PATH=/bin\0PWD=/workspace/pendoo\0JUNTO_TABLE=pendoo\0')).toBe(
      '/workspace/pendoo',
    );
    expect(startedInFrom('PWD=/workspace/pendoo\0OLDPWD=/home/dev\0')).toBe('/workspace/pendoo');
    expect(startedInFrom('JUNTO_TABLE=../etc\0PWD=relative\0')).toBeNull();
    expect(startedInFrom('')).toBeNull();
  });
});
