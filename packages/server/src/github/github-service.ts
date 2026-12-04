import path from 'node:path';
import type { DevicePoll, DeviceStart, GitHubStatus } from '@junto/shared';
import { z } from 'zod';
import type { GitHubConnections } from '../db/github';
import { HttpError } from '../http-errors';
import { decrypt, encrypt, loadOrCreateKey } from '../secrets/crypto';

export type Fetch = typeof fetch;

const SCOPES = 'repo read:user user:email';
const DeviceCodeResponse = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.url(),
  expires_in: z.number(),
  interval: z.number().default(5),
});
const TokenResponse = z.object({
  access_token: z.string().optional(),
  scope: z.string().optional(),
  error: z.string().optional(),
  interval: z.number().optional(),
});
const UserResponse = z.object({ login: z.string() });

type Pending = { deviceCode: string; interval: number; expiresAt: number; lastPolledAt: number };

/**
 * "Connect GitHub" with device flow (SPEC F10.3, ADR 0010) and per-user encrypted tokens.
 * Device codes live in memory only and never reach the browser.
 */
export function createGitHubService(opts: {
  clientId: string;
  dataDir: string;
  connections: GitHubConnections;
  fetch: Fetch;
  now: () => number;
}) {
  const pending = new Map<string, Pending>();
  const needsReconnect = new Set<string>();
  let keyPromise: Promise<Buffer> | undefined;
  const key = () =>
    (keyPromise ??= loadOrCreateKey(path.join(opts.dataDir, 'secrets', 'token.key')));

  const requireConfigured = () => {
    if (!opts.clientId) {
      throw new HttpError(503, "GitHub isn't set up on this server yet (JUNTO_GITHUB_CLIENT_ID).");
    }
  };

  async function postForm(url: string, body: Record<string, string>): Promise<unknown> {
    const res = await opts.fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'junto',
      },
      body: new URLSearchParams(body).toString(),
    });
    if (!res.ok) throw new HttpError(502, `GitHub answered ${res.status}`);
    return res.json();
  }

  return {
    status(userId: string): GitHubStatus {
      const row = opts.connections.get(userId);
      return {
        configured: !!opts.clientId,
        connected: !!row,
        githubLogin: row?.github_login ?? null,
        needsReconnect: needsReconnect.has(userId),
      };
    },

    async start(userId: string): Promise<DeviceStart> {
      requireConfigured();
      const r = DeviceCodeResponse.parse(
        await postForm('https://github.com/login/device/code', {
          client_id: opts.clientId,
          scope: SCOPES,
        }),
      );
      pending.set(userId, {
        deviceCode: r.device_code,
        interval: r.interval,
        expiresAt: opts.now() + r.expires_in * 1000,
        lastPolledAt: 0,
      });
      return { userCode: r.user_code, verificationUri: r.verification_uri, interval: r.interval };
    },

    async poll(userId: string): Promise<DevicePoll> {
      requireConfigured();
      const p = pending.get(userId);
      if (!p || opts.now() > p.expiresAt) {
        pending.delete(userId);
        return { status: 'expired' };
      }
      // Never poll GitHub faster than it asked.
      if (opts.now() - p.lastPolledAt < p.interval * 1000) return { status: 'pending' };
      p.lastPolledAt = opts.now();
      const r = TokenResponse.parse(
        await postForm('https://github.com/login/oauth/access_token', {
          client_id: opts.clientId,
          device_code: p.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      );
      if (r.access_token) {
        const res = await opts.fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${r.access_token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'junto',
          },
        });
        if (!res.ok) throw new HttpError(502, `GitHub answered ${res.status} for the user lookup`);
        const { login } = UserResponse.parse(await res.json());
        opts.connections.upsert(
          userId,
          login,
          encrypt(await key(), r.access_token),
          r.scope ?? null,
        );
        pending.delete(userId);
        needsReconnect.delete(userId);
        return { status: 'connected', githubLogin: login };
      }
      switch (r.error) {
        case 'authorization_pending':
          return { status: 'pending' };
        case 'slow_down':
          p.interval = (r.interval ?? p.interval) + 5;
          return { status: 'pending' };
        default: // expired_token, access_denied, anything unexpected
          pending.delete(userId);
          return { status: 'expired' };
      }
    },

    disconnect(userId: string): void {
      opts.connections.remove(userId);
      pending.delete(userId);
      needsReconnect.delete(userId);
    },

    /** The user's decrypted token, for one git child process. Never logged or returned. */
    async token(userId: string): Promise<string | null> {
      const row = opts.connections.get(userId);
      if (!row) return null;
      return decrypt(await key(), row.access_token_enc);
    },

    markNeedsReconnect(userId: string): void {
      needsReconnect.add(userId);
    },
  };
}
export type GitHubService = ReturnType<typeof createGitHubService>;
