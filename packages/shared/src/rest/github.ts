import { z } from 'zod';

/** POST /api/github/device/start (SPEC F10.3). The device code never reaches the browser. */
export const DeviceStart = z.object({
  userCode: z.string(),
  verificationUri: z.url(),
  interval: z.number().int().positive(),
});
export type DeviceStart = z.infer<typeof DeviceStart>;

/** POST /api/github/device/poll */
export const DevicePoll = z.object({
  status: z.enum(['pending', 'connected', 'expired']),
  githubLogin: z.string().optional(),
});
export type DevicePoll = z.infer<typeof DevicePoll>;

/** GET /api/github: this user's connection. */
export const GitHubStatus = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  githubLogin: z.string().nullable(),
  needsReconnect: z.boolean(),
});
export type GitHubStatus = z.infer<typeof GitHubStatus>;
