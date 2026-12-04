import { z } from 'zod';
import { Timestamp } from '../schema-helpers';

const Limits = z.object({
  memoryMax: z.string().nullable(),
  cpuMax: z.string().nullable(),
  pidsMax: z.string().nullable(),
});

/** GET /api/setup/status: the setup checklist for the current user (SPEC F10.4). */
export const SetupChecklist = z.object({
  tailscale: z.object({ ok: z.literal(true), login: z.string() }),
  helper: z.object({
    ok: z.boolean(),
    version: z.string().nullable(),
    lastHeartbeat: Timestamp.nullable(),
    /** The server has a different `junto` binary for this helper: run `junto update`. */
    updateAvailable: z.boolean(),
  }),
  claude: z.object({ ok: z.boolean(), version: z.string().nullable() }),
  ssh: z.object({ ok: z.boolean(), checkedAt: Timestamp.nullable() }),
  github: z.object({ ok: z.boolean(), login: z.string().nullable(), configured: z.boolean() }),
  serverUrl: z.string(),
  serverVersion: z.string(),
  host: z
    .object({
      appNode: z.object({ online: z.boolean().nullable(), dnsName: z.string().nullable() }),
      workspace: z.object({
        running: z.boolean(),
        heartbeatAgeSec: z.number().nullable(),
        tailscaleState: z.string().nullable(),
        dnsName: z.string().nullable(),
      }),
      limits: z.object({ app: Limits, workspace: Limits.nullable() }),
      snapshots: z.object({ lastAt: Timestamp.nullable() }),
      setupByTable: z.array(
        z.object({ table: z.string(), state: z.string(), endedAt: Timestamp.nullable() }),
      ),
    })
    .optional(),
});
export type SetupChecklist = z.infer<typeof SetupChecklist>;

/** What the workspace writes to /workspace/.junto-runtime/heartbeat.json. UNTRUSTED (ADR 0019). */
export const WorkspaceHeartbeat = z.object({
  ts: Timestamp,
  uptimeSec: z.number().nonnegative(),
  limits: Limits,
  tailscale: z.object({
    backendState: z.string().max(40),
    dnsName: z.string().max(255).nullable(),
  }),
});

/** GET /api/invite (SPEC F10.5). */
export const Invite = z.object({
  text: z.string(),
  tailnetLinkSet: z.boolean(),
  installCommand: z.string(),
});
export type Invite = z.infer<typeof Invite>;
export const InviteLinkBody = z.object({
  url: z
    .string()
    .trim()
    .max(500)
    .refine((u) => u.startsWith('https://login.tailscale.com/'), {
      message: 'must be a https://login.tailscale.com/ invite link',
    }),
});
