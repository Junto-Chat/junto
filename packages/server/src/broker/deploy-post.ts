import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { tailnetIPv4 } from '../system/tailscale';

/** POST a deploy hook (ADR 0028). Returns the HTTP status; throws with a URL-free message. */
export type DeployPost = (url: string, insecure: boolean) => Promise<number>;

/** A MagicDNS name → its tailnet IPv4, or null. */
export type TailnetResolver = (host: string) => Promise<string | null>;

const TIMEOUT_MS = 20_000;

function post(u: URL, insecure: boolean, ip: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    // Connect to the tailnet IP but keep the name for SNI and certificate checks.
    const lookup: LookupFunction | undefined = ip
      ? (_host, opts, cb) => (opts.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4))
      : undefined;
    const req = mod.request(
      u,
      {
        method: 'POST',
        headers: { 'content-length': '0' },
        timeout: TIMEOUT_MS,
        ...(lookup ? { lookup } : {}),
        ...(u.protocol === 'https:'
          ? { rejectUnauthorized: !insecure, servername: u.hostname }
          : {}),
      },
      (res) => {
        res.resume(); // the body isn't used (and may echo the URL)
        resolve(res.statusCode ?? 0);
      },
    );
    // Never surface err.message: it can contain the hook URL, which is a secret.
    req.on('timeout', () =>
      req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })),
    );
    req.on('error', (e: NodeJS.ErrnoException) => reject(new Error(e.code ?? 'request failed')));
    req.end();
  });
}

/**
 * Containers often can't resolve MagicDNS names (`*.ts.net`): Docker's DNS doesn't know them. Then ask
 * the app's own tailscaled for the IP, and connect to it with the real name for SNI and certificates.
 */
export function createDeployPost(
  resolveTailnet: TailnetResolver = (h) => tailnetIPv4(h),
): DeployPost {
  return async (url, insecure) => {
    const u = new URL(url);
    try {
      return await post(u, insecure, null);
    } catch (e) {
      const notFound = e instanceof Error && /^(ENOTFOUND|EAI_AGAIN)$/.test(e.message);
      if (!notFound || !/\.ts\.net$/i.test(u.hostname)) throw e;
      const ip = await resolveTailnet(u.hostname);
      if (!ip) throw new Error('ENOTFOUND (not on the tailnet either)', { cause: e });
      return post(u, insecure, ip);
    }
  };
}

export const deployPost: DeployPost = createDeployPost();
