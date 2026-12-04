import type { Exec } from '../os/exec';

export type Check = {
  status: 'pass' | 'warn' | 'fail';
  name: string;
  detail: string;
  fix?: string;
};

/** Docker installed, running, and (Linux) rootless (SPEC §9.2). */
export async function checkDocker(
  exec: Exec,
  platform = process.platform,
): Promise<Check & { version?: string; rootless?: boolean }> {
  const v = await exec('docker', ['version', '--format', '{{.Server.Version}}'], {
    timeoutMs: 20_000,
  });
  if (v.code === 127 || /not found|ENOENT/.test(v.stderr)) {
    return {
      status: 'fail',
      name: 'Docker',
      detail: 'Docker is not installed',
      fix:
        platform === 'darwin'
          ? 'Install Docker Desktop: https://docs.docker.com/desktop/setup/install/mac-install/'
          : 'Install Docker (rootless recommended): https://docs.docker.com/engine/security/rootless/',
    };
  }
  if (v.code !== 0) {
    if (/permission denied/i.test(v.stderr)) {
      return {
        status: 'fail',
        name: 'Docker',
        detail: "you don't have permission to use Docker",
        fix: 'Set up rootless Docker (recommended, docs/setup.md) or add yourself to the docker group, then log out and in.',
      };
    }
    return {
      status: 'fail',
      name: 'Docker',
      detail: 'the Docker daemon is not running',
      fix:
        platform === 'darwin'
          ? 'Open Docker Desktop and wait until it says it is running.'
          : 'systemctl --user start docker   (rootless)   or   sudo systemctl start docker',
    };
  }
  const version = v.stdout.trim();
  if (platform !== 'linux')
    return { status: 'pass', name: 'Docker', detail: `Docker ${version}`, version };
  const info = await exec('docker', ['info', '--format', '{{json .SecurityOptions}}'], {
    timeoutMs: 20_000,
  });
  const rootless = /rootless/.test(info.stdout);
  return rootless
    ? { status: 'pass', name: 'Docker', detail: `Docker ${version} (rootless)`, version, rootless }
    : {
        status: 'warn',
        name: 'Docker',
        detail: `Docker ${version} is not rootless: container root is host root`,
        fix: 'Rootless Docker is strongly recommended on Linux hosts (docs/setup.md → Linux host).',
        version,
        rootless,
      };
}

export type TailscaleInfo = { tailnet: string; login: string; dnsName: string };

/** Parse `tailscale status --json` (host laptop, or a container's). */
export function parseTailscaleStatus(json: string): {
  backendState: string;
  tailnet: string | null;
  login: string | null;
  dnsName: string | null;
} {
  const s = JSON.parse(json) as {
    BackendState?: string;
    MagicDNSSuffix?: string;
    CurrentTailnet?: { MagicDNSSuffix?: string };
    Self?: { DNSName?: string; UserID?: number };
    User?: Record<string, { LoginName?: string }>;
  };
  const uid = s.Self?.UserID;
  return {
    backendState: s.BackendState ?? 'Unknown',
    tailnet: s.MagicDNSSuffix ?? s.CurrentTailnet?.MagicDNSSuffix ?? null,
    login: uid !== undefined ? (s.User?.[String(uid)]?.LoginName ?? null) : null,
    dnsName: s.Self?.DNSName?.replace(/\.$/, '') ?? null,
  };
}

export async function tailscaleCli(
  exec: Exec,
  platform = process.platform,
): Promise<string | null> {
  for (const c of [
    'tailscale',
    ...(platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : []),
  ]) {
    if ((await exec(c, ['version'], { timeoutMs: 10_000 })).code === 0) return c;
  }
  return null;
}

export async function checkTailscale(
  exec: Exec,
  platform = process.platform,
): Promise<Check & { info?: TailscaleInfo }> {
  const cli = await tailscaleCli(exec, platform);
  if (!cli)
    return {
      status: 'fail',
      name: 'Tailscale',
      detail: 'Tailscale is not installed',
      fix: 'Install Tailscale: https://tailscale.com/download',
    };
  const r = await exec(cli, ['status', '--json'], { timeoutMs: 15_000 });
  if (r.code !== 0 && !r.stdout)
    return {
      status: 'fail',
      name: 'Tailscale',
      detail: 'Tailscale is not running',
      fix: 'Start Tailscale and sign in.',
    };
  const s = parseTailscaleStatus(r.stdout);
  if (s.backendState !== 'Running' || !s.tailnet || !s.login) {
    return {
      status: 'fail',
      name: 'Tailscale',
      detail: `Tailscale is ${s.backendState}`,
      fix: 'Open Tailscale and sign in to your team tailnet.',
    };
  }
  return {
    status: 'pass',
    name: 'Tailscale',
    detail: `signed in as ${s.login} on ${s.tailnet}`,
    info: { tailnet: s.tailnet, login: s.login, dnsName: s.dnsName ?? '' },
  };
}

/** The first Tailscale sign-in URL in a container's logs. */
export function findLoginUrl(logs: string): string | null {
  return /https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]+/.exec(logs)?.[0] ?? null;
}

/** `junto-<username>`, lowercase [a-z0-9-]. */
export function defaultHostname(username: string): string {
  const u =
    username
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'host';
  return `junto-${u}`.slice(0, 40);
}

export const validHostname = (h: string) => /^[a-z0-9][a-z0-9-]{0,40}$/.test(h) && !h.endsWith('-');
