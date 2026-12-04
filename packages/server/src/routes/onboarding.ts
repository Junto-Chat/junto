import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  helperUpdateAvailable,
  Invite,
  InviteLinkBody,
  OkResponse,
  parseChecksums,
  SetupChecklist,
  WorkspaceHeartbeat,
  type SetupChecklist as Checklist,
} from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { firstHeader } from '../auth/identity';
import { assertRuntimeDir } from '../fs/safe-path';
import { readUntrusted } from '../fs/untrusted';
import { HttpError } from '../http-errors';
import type { Services } from '../services';
import { ownLimits } from '../system/cgroups';
import pkg from '../../package.json' with { type: 'json' };

const HEARTBEAT_FRESH_SEC = 30;
const INVITE_KEY = 'tailnet_invite_link';

function appUrl(req: FastifyRequest): string {
  const host = (firstHeader(req, 'x-forwarded-host') ?? firstHeader(req, 'host') ?? 'localhost')
    .toLowerCase()
    .replace(/:443$/, '');
  return `${/\.ts\.net$/.test(host) ? 'https' : 'http'}://${host}`;
}

export function registerOnboardingRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // The binaries this server serves (built into the app image, so trusted). Re-read when it changes.
  let sums: { mtimeMs: number; map: Map<string, string> } | null = null;
  async function serverChecksums(): Promise<Map<string, string> | null> {
    const file = path.join(svc.config.downloadsDir, 'checksums.txt');
    try {
      const st = await stat(file);
      if (sums?.mtimeMs !== st.mtimeMs)
        sums = { mtimeMs: st.mtimeMs, map: parseChecksums(await readFile(file, 'utf8')) };
      return sums.map;
    } catch {
      return null; // dev, or an image without binaries: fall back to comparing versions
    }
  }
  const isHost = (req: FastifyRequest) =>
    !!svc.config.hostLogin && req.user!.tailnet_login === svc.config.hostLogin;

  async function workspaceHeartbeat() {
    try {
      const dir = await assertRuntimeDir(svc.config.workspaceDir);
      const raw = await readUntrusted(dir, 'heartbeat.json', 4096);
      if (!raw) return null;
      const parsed = WorkspaceHeartbeat.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  // The setup checklist (SPEC F10.4). Host-only container health from files the app can read (ADR 0019).
  r.get('/api/setup/status', { schema: { response: { 200: SetupChecklist } } }, async (req) => {
    const u = req.user!;
    const hs = svc.helperStatus.get(u.id);
    const gh = svc.github.status(u.id);
    const out: Checklist = {
      tailscale: { ok: true, login: u.tailnet_login },
      helper: {
        ok: svc.hub.hasHelper(u.id),
        version: hs?.version ?? null,
        lastHeartbeat: hs?.last_heartbeat ?? null,
        updateAvailable: helperUpdateAvailable({
          build: svc.helperStatus.build(u.id),
          version: hs?.version ?? null,
          serverVersion: pkg.version,
          checksums: await serverChecksums(),
        }),
      },
      claude: { ok: !!hs?.claude_ok, version: hs?.claude_version ?? null },
      ssh: { ok: !!hs?.ssh_ok, checkedAt: hs?.ssh_checked_at ?? null },
      github: {
        ok: gh.connected && !gh.needsReconnect,
        login: gh.githubLogin,
        configured: gh.configured,
      },
      serverUrl: appUrl(req),
      serverVersion: pkg.version,
    };
    if (isHost(req)) {
      const hb = await workspaceHeartbeat();
      const age = hb ? Math.max(0, Math.round((svc.now() - hb.ts) / 1000)) : null;
      const node = await svc.appNode();
      const tables = svc.tables.active();
      out.host = {
        appNode: { online: node?.online ?? null, dnsName: node?.dnsName ?? null },
        workspace: {
          running: age !== null && age < HEARTBEAT_FRESH_SEC,
          heartbeatAgeSec: age,
          tailscaleState: hb?.tailscale.backendState ?? null,
          dnsName: hb?.tailscale.dnsName ?? null,
        },
        limits: { app: await ownLimits(), workspace: hb?.limits ?? null },
        snapshots: {
          lastAt:
            tables
              .map((table) => svc.snapshots.latest(table.id)?.created_at ?? 0)
              .reduce((a, b) => Math.max(a, b), 0) || null,
        },
        setupByTable: tables.flatMap((table) => {
          const last = svc.setupRuns.lastForTable(table.id);
          return last ? [{ table: table.name, state: last.state, endedAt: last.ended_at }] : [];
        }),
      };
    }
    return out;
  });

  // The ready-to-send invite (SPEC F10.5).
  r.get('/api/invite', { schema: { response: { 200: Invite } } }, (req) => {
    const link = svc.settings.get<string | null>(INVITE_KEY, null);
    const installCommand = `curl -fsSL ${appUrl(req)}/install.sh | sh`;
    const text = [
      "You're invited to our Junto room, a group chat where each of us brings our own AI.",
      '',
      `1. Install Tailscale: https://tailscale.com/download, then accept my tailnet invite: ${link ?? '<ask me for the invite link>'}`,
      "2. Make sure Claude Code is installed and you've signed in once (run `claude`).",
      `3. Run: ${installCommand}`,
    ].join('\n');
    return { text, tailnetLinkSet: !!link, installCommand };
  });

  r.put(
    '/api/invite/tailnet-link',
    { schema: { body: InviteLinkBody, response: { 200: OkResponse } } },
    (req) => {
      if (!isHost(req)) throw new HttpError(403, 'Only the host can set the tailnet invite link.');
      svc.settings.set(INVITE_KEY, req.body.url);
      return { ok: true as const };
    },
  );
}
