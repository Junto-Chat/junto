import { execFile } from 'node:child_process';

export type NodeStatus = { online: boolean; dnsName: string | null; tailnet: string | null };

let cached: { at: number; value: NodeStatus | null } | undefined;

/**
 * The app node's own Tailscale status (`tailscale status --json` over the app's socket). Null when
 * there's no tailscaled (dev). Cached for 30 s.
 */
export function appNodeStatus(socket = '/tmp/tailscaled.sock'): Promise<NodeStatus | null> {
  if (cached && Date.now() - cached.at < 30_000) return Promise.resolve(cached.value);
  return new Promise((resolve) => {
    execFile(
      'tailscale',
      [`--socket=${socket}`, 'status', '--json'],
      { timeout: 2000, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp' } },
      (err, stdout) => {
        let value: NodeStatus | null = null;
        if (!err) {
          try {
            const s = JSON.parse(stdout) as {
              BackendState?: string;
              MagicDNSSuffix?: string;
              Self?: { DNSName?: string };
            };
            value = {
              online: s.BackendState === 'Running',
              dnsName: s.Self?.DNSName?.replace(/\.$/, '') ?? null,
              tailnet: s.MagicDNSSuffix ?? null,
            };
          } catch {
            value = null;
          }
        }
        cached = { at: Date.now(), value };
        resolve(value);
      },
    );
  });
}

/**
 * A tailnet peer's IPv4 from the app's own tailscaled (`tailscale ip -4 <name>`), for MagicDNS names
 * that Docker's DNS can't resolve (deploy hooks, ADR 0028). Null if unknown or no tailscaled.
 */
export function tailnetIPv4(host: string, socket = '/tmp/tailscaled.sock'): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'tailscale',
      [`--socket=${socket}`, 'ip', '-4', '--', host],
      { timeout: 3000, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp' } },
      (err, stdout) => {
        const ip = err ? null : (stdout.trim().split('\n')[0] ?? null);
        resolve(ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : null);
      },
    );
  });
}
