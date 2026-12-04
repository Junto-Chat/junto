import { describe, expect, it } from 'vitest';
import type { Exec, ExecResult } from '../src/os/exec';
import {
  checkDocker,
  checkTailscale,
  defaultHostname,
  findLoginUrl,
  parseTailscaleStatus,
  validHostname,
} from '../src/up/checks';
import { hostCompose } from '../src/up/compose';
import { launchdPlist, parseShellProbe, systemdUnit } from '../src/service/service';

/** A fake exec answering by "cmd args…" prefix. */
const fakeExec =
  (answers: Record<string, Partial<ExecResult>>): Exec =>
  (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    const hit = Object.entries(answers).find(([k]) => key.startsWith(k));
    return Promise.resolve({
      code: 0,
      stdout: '',
      stderr: '',
      ...(hit ? hit[1] : { code: 127, stderr: 'not found' }),
    });
  };

const TS_STATUS = JSON.stringify({
  BackendState: 'Running',
  MagicDNSSuffix: 'tail1234.ts.net',
  Self: { DNSName: 'johns-laptop.tail1234.ts.net.', UserID: 42 },
  User: { '42': { LoginName: 'john@example.com' } },
});

describe('junto up checks (fake exec)', () => {
  it('docker: missing, permission denied, daemon down, rootless, not rootless', async () => {
    expect((await checkDocker(fakeExec({}), 'linux')).detail).toBe('Docker is not installed');
    expect(
      (
        await checkDocker(
          fakeExec({
            'docker version': { code: 1, stderr: 'permission denied while trying to connect' },
          }),
          'linux',
        )
      ).fix,
    ).toContain('rootless');
    expect(
      (
        await checkDocker(
          fakeExec({
            'docker version': { code: 1, stderr: 'Cannot connect to the Docker daemon' },
          }),
          'darwin',
        )
      ).fix,
    ).toContain('Docker Desktop');
    const rootless = await checkDocker(
      fakeExec({
        'docker version': { stdout: '29.9.2\n' },
        'docker info': { stdout: '["name=seccomp","name=rootless"]' },
      }),
      'linux',
    );
    expect(rootless).toMatchObject({ status: 'pass', rootless: true });
    const rootful = await checkDocker(
      fakeExec({
        'docker version': { stdout: '29.9.2\n' },
        'docker info': { stdout: '["name=seccomp"]' },
      }),
      'linux',
    );
    expect(rootful.status).toBe('warn');
  });

  it('tailscale: parses the tailnet and the host login; fails when stopped', async () => {
    expect(parseTailscaleStatus(TS_STATUS)).toEqual({
      backendState: 'Running',
      tailnet: 'tail1234.ts.net',
      login: 'john@example.com',
      dnsName: 'johns-laptop.tail1234.ts.net',
    });
    const ok = await checkTailscale(
      fakeExec({ 'tailscale version': {}, 'tailscale status --json': { stdout: TS_STATUS } }),
      'linux',
    );
    expect(ok.info).toEqual({
      tailnet: 'tail1234.ts.net',
      login: 'john@example.com',
      dnsName: 'johns-laptop.tail1234.ts.net',
    });
    const stopped = await checkTailscale(
      fakeExec({
        'tailscale version': {},
        'tailscale status --json': { stdout: JSON.stringify({ BackendState: 'Stopped' }) },
      }),
      'linux',
    );
    expect(stopped).toMatchObject({ status: 'fail', detail: 'Tailscale is Stopped' });
    const mac = await checkTailscale(
      fakeExec({ '/Applications/Tailscale.app/Contents/MacOS/Tailscale': { stdout: TS_STATUS } }),
      'darwin',
    );
    expect(mac.status).toBe('pass');
  });

  it('finds the sign-in URL in container logs', () => {
    expect(
      findLoginUrl(
        'starting\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123XYZ\n',
      ),
    ).toBe('https://login.tailscale.com/a/abc123XYZ');
    expect(findLoginUrl('nothing yet')).toBeNull();
  });

  it('hostnames', () => {
    expect(defaultHostname('John.Smith')).toBe('junto-john-smith');
    expect(validHostname('junto-john')).toBe(true);
    for (const bad of ['Junto', '-x', 'x-', 'a b', '']) expect(validHostname(bad)).toBe(false);
  });

  it('host compose: versioned images, no build, hardening untouched', () => {
    const y = hostCompose('0.1.0');
    expect(y).toContain('image: junto/app:0.1.0');
    expect(y).toContain('image: junto/workspace:0.1.0');
    expect(y).not.toContain('build:');
    expect(y).not.toContain('pull_policy');
    for (const line of [
      'cap_drop: [ALL]',
      'read_only: true',
      'networks: [app_net]',
      'networks: [ws_net]',
      "user: '1000:1000'",
      'cap_drop: [NET_RAW]',
    ]) {
      expect(y).toContain(line);
    }
  });
});

describe('helper service files', () => {
  it('systemd and launchd', () => {
    const unit = systemdUnit({
      binary: '/home/j/.local/bin/junto',
      path: '/home/j/.nvm/bin:/usr/bin',
    });
    expect(unit).toContain('ExecStart=/home/j/.local/bin/junto helper run');
    expect(unit).toContain('Environment=PATH=/home/j/.nvm/bin:/usr/bin');
    expect(unit).toContain('Restart=always');
    const plist = launchdPlist({
      binary: '/Users/s/.local/bin/junto',
      path: '/opt/homebrew/bin:/usr/bin',
      logFile: '/Users/s/.junto/logs/helper.log',
    });
    expect(plist).toContain('<string>dev.junto.helper</string>');
    expect(plist).toContain(
      '<string>/Users/s/.local/bin/junto</string><string>helper</string><string>run</string>',
    );
    expect(plist).toContain('<key>KeepAlive</key><true/>');
  });

  it('finds claude and node despite noisy shell start-up output', () => {
    const out =
      'Welcome to fish!\n__JUNTO_BEGIN__\n/home/j/.local/share/mise/installs/claude/latest/claude\n/home/j/.nvm/versions/node/v22/bin/node\n__JUNTO_END__\nbye';
    expect(parseShellProbe(out)).toEqual({
      claude: '/home/j/.local/share/mise/installs/claude/latest/claude',
      node: '/home/j/.nvm/versions/node/v22/bin/node',
    });
    expect(parseShellProbe('__JUNTO_BEGIN__\n__JUNTO_END__')).toEqual({ claude: null, node: null });
  });
});
