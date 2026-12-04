import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Invite, SetupChecklist } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { as, JOHN, makeApp, STEF } from './helpers';

let app: FastifyInstance;
let t = Date.UTC(2026, 10, 21, 12, 0);
beforeEach(async () => {
  app = await makeApp({ now: () => t });
});
afterEach(async () => app.close());
const j = as(JOHN); // the host (testConfig sets JUNTO_HOST_LOGIN=john@example.com)
const s = as(STEF);

function writeHeartbeat(ts: number) {
  const dir = join(app.services.config.workspaceDir, '.junto-runtime');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'heartbeat.json'),
    JSON.stringify({
      ts,
      uptimeSec: 100,
      limits: { memoryMax: '6442450944', cpuMax: '300000 100000', pidsMax: '2048' },
      tailscale: { backendState: 'Running', dnsName: 'junto-john-ws.tail1234.ts.net' },
    }),
  );
}

describe('setup checklist', () => {
  it('members see their own items; no host section', async () => {
    const c = SetupChecklist.parse((await app.inject(s('GET', '/api/setup/status'))).json());
    expect(c).toMatchObject({
      tailscale: { ok: true, login: 'stef@example.com' },
      helper: { ok: false },
      claude: { ok: false },
      ssh: { ok: false },
      github: { ok: false },
    });
    expect(c.host).toBeUndefined();
  });

  it('reflects the helper hello', async () => {
    const me = app.services.users.upsert({
      login: 'stef@example.com',
      name: 'Stef',
      avatarUrl: null,
    });
    app.services.helperStatus.hello(me.id, {
      version: pkg.version,
      claudeOk: true,
      claudeVersion: '2.1.330',
      sshOk: true,
    });
    const c = SetupChecklist.parse((await app.inject(s('GET', '/api/setup/status'))).json());
    expect(c).toMatchObject({
      claude: { ok: true, version: '2.1.330' },
      ssh: { ok: true },
      helper: { updateAvailable: false },
    });
  });

  it("tells a helper to update when the server's binary for its platform differs", async () => {
    const downloads = join(app.services.config.workspaceDir, '..', 'downloads');
    mkdirSync(downloads, { recursive: true });
    const NEW = 'b'.repeat(64);
    writeFileSync(join(downloads, 'checksums.txt'), `${NEW}  junto-linux-x64\n`);
    await app.close();
    app = await makeApp({ now: () => t }, undefined, { downloadsDir: downloads });
    const me = app.services.users.upsert({
      login: 'stef@example.com',
      name: 'Stef',
      avatarUrl: null,
    });
    const hello = (sha256: string | null) =>
      app.services.helperStatus.hello(me.id, {
        version: pkg.version, // same version: only the binary tells them apart
        claudeOk: true,
        claudeVersion: '2.1.330',
        sshOk: true,
        build: sha256 ? { target: 'linux-x64', sha256 } : null,
      });
    const updateAvailable = async () =>
      SetupChecklist.parse((await app.inject(s('GET', '/api/setup/status'))).json()).helper
        .updateAvailable;

    hello('a'.repeat(64));
    expect(await updateAvailable()).toBe(true);
    hello(NEW);
    expect(await updateAvailable()).toBe(false);
    hello(null); // run from source: falls back to the (equal) version
    expect(await updateAvailable()).toBe(false);
  });

  it('the host sees workspace health from a fresh heartbeat, and stale = not running', async () => {
    writeHeartbeat(t - 5000);
    let c = SetupChecklist.parse((await app.inject(j('GET', '/api/setup/status'))).json());
    expect(c.host?.workspace).toEqual({
      running: true,
      heartbeatAgeSec: 5,
      tailscaleState: 'Running',
      dnsName: 'junto-john-ws.tail1234.ts.net',
    });
    expect(c.host?.limits.workspace?.pidsMax).toBe('2048');
    t += 60_000;
    c = SetupChecklist.parse((await app.inject(j('GET', '/api/setup/status'))).json());
    expect(c.host?.workspace.running).toBe(false);
  });

  it('never follows a symlinked heartbeat (untrusted file)', async () => {
    const dir = join(app.services.config.workspaceDir, '.junto-runtime');
    mkdirSync(dir, { recursive: true });
    const secret = join(app.services.config.dataDir, 'secret.json');
    mkdirSync(app.services.config.dataDir, { recursive: true });
    writeFileSync(
      secret,
      JSON.stringify({
        ts: t,
        uptimeSec: 1,
        limits: { memoryMax: 'ghp_SECRET', cpuMax: null, pidsMax: null },
        tailscale: { backendState: 'Running', dnsName: null },
      }),
    );
    symlinkSync(secret, join(dir, 'heartbeat.json'));
    const res = await app.inject(j('GET', '/api/setup/status'));
    expect(res.body).not.toContain('ghp_SECRET');
    expect(SetupChecklist.parse(res.json()).host?.workspace.running).toBe(false);
  });
});

describe('invite', () => {
  it('builds the message; only the host can set the tailnet link', async () => {
    let inv = Invite.parse(
      (
        await app.inject({
          ...j('GET', '/api/invite'),
          headers: {
            ...JOHN,
            host: 'junto-john.tail1234.ts.net',
            origin: 'https://junto-john.tail1234.ts.net',
          },
        })
      ).json(),
    );
    expect(inv.tailnetLinkSet).toBe(false);
    expect(inv.installCommand).toBe(
      'curl -fsSL https://junto-john.tail1234.ts.net/install.sh | sh',
    );
    expect(inv.text).toContain('<ask me for the invite link>');
    expect(
      (
        await app.inject({
          ...s('PUT', '/api/invite/tailnet-link', {
            url: 'https://login.tailscale.com/admin/invite/abc',
          }),
          method: 'PUT',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          ...j('PUT', '/api/invite/tailnet-link', { url: 'https://evil.example/x' }),
          method: 'PUT',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          ...j('PUT', '/api/invite/tailnet-link', {
            url: 'https://login.tailscale.com/admin/invite/abc',
          }),
          method: 'PUT',
        })
      ).statusCode,
    ).toBe(200);
    inv = Invite.parse((await app.inject(s('GET', '/api/invite'))).json());
    expect(inv).toMatchObject({ tailnetLinkSet: true });
    expect(inv.text).toContain('https://login.tailscale.com/admin/invite/abc');
  });
});
